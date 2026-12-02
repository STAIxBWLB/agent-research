import { expect, test } from "bun:test";
import * as ops from "../src/commands.ts";
import { run } from "../src/cli.ts";
import { createAresMcp } from "../src/mcp-tools.ts";
import { readLedger } from "../src/study.ts";
import { fakeHttp, fixture, ok, searchRoutes, tempDir, type Route } from "./helpers.ts";

const s2 = "https://api.semanticscholar.org/";
async function study(routes: [string, Route][], env = {}) {
  const dir = tempDir(), fake = fakeHttp(routes, env), waits: number[] = [];
  let now = Date.UTC(2026, 0, 1);
  const ctx = { actor: { kind: "person" as const }, http: fake.http, now: () => now, sleep: async (ms: number) => { waits.push(ms); now += ms; } };
  ops.init(dir, { question: "Synthetic search", autonomy: "auto" }, ctx);
  return { dir, ctx, fake, waits };
}

test("scope source precedence and unkeyed Semantic Scholar warnings match CLI and MCP", async () => {
  const { dir, ctx, fake } = await study(searchRoutes()), text = "Exact scoped subquestion";
  const scope = { question: "Synthetic search", subquestions: [text], defaultSources: ["openalex"], subquestionSources: { [text]: ["s2"] } };
  const server = createAresMcp({}, fake.http);
  const saved = await server.handlers.ares_scope_set!({ study: dir, scope });
  expect(saved).toMatchObject({ warnings: [{ code: "missing-source-key", source: "s2", nextStep: expect.stringContaining("S2_API_KEY") }] });
  const exact = await run(["lit", "search", dir, text, "--json"], {}, { http: fake.http });
  expect(JSON.parse(exact.text).sources.map((row: { source: string }) => row.source)).toEqual(["s2"]);
  await expect(server.handlers.ares_lit_search!({ study: dir, query: "other" })).resolves.toMatchObject({ sources: [{ source: "openalex" }] });
  await expect(server.handlers.ares_lit_search!({ study: dir, query: text, source: "arxiv" })).resolves.toMatchObject({ sources: [{ source: "arxiv" }] });
  expect(fake.requested).toHaveLength(3);
  const before = readLedger(dir);
  for (const invalid of [{ defaultSources: ["s2", "s2"] }, { subquestionSources: { other: ["s2"] } }, { defaultSources: [] }])
    await expect(ops.scope(dir, { ...scope, ...invalid }, ctx)).rejects.toThrow("scope.");
  expect(readLedger(dir)).toEqual(before);
  const keyed = await study(searchRoutes(), { S2_API_KEY: "synthetic-key" });
  expect((await ops.scope(keyed.dir, scope, keyed.ctx)).warnings).toBeUndefined();
});

test("429 retries honor bounded Retry-After and reports skipped yield with successful siblings", async () => {
  const routes: [string, Route][] = searchRoutes({ status: 429, headers: { "retry-after": "2" } });
  const { dir, ctx, fake, waits } = await study(routes);
  await ops.scope(dir, { question: "Synthetic search", defaultSources: ["s2", "openalex"] }, ctx);
  const result = await ops.search(dir, "query", {}, ctx);
  expect(waits).toEqual([2000, 2000]);
  expect(fake.requested.filter(row => row.url.startsWith(s2))).toHaveLength(3);
  expect(result.sources).toMatchObject([
    { source: "s2", state: "skipped", attempts: 3, warning: "rate-limit", returned: 0, error: "api.semanticscholar.org: rate 429" },
    { source: "openalex", state: "ran", attempts: 1, returned: 2 },
  ]);
  expect(result.warnings).toMatchObject([{ code: "rate-limit", source: "s2" }]);
  expect(readLedger(dir).at(-1)?.data.sources).toEqual(result.sources);
  expect(ops.queries(dir).bySource).toEqual({
    s2: { queries: 1, ran: 0, skipped: 1, returned: 0 },
    openalex: { queries: 1, ran: 1, skipped: 0, returned: 2 },
  });
});

test("HTTP date retries can recover and a delay beyond the cap skips without sleeping", async () => {
  const first: Route = { status: 429, headers: { "retry-after": new Date(Date.UTC(2026, 0, 1) + 2000).toUTCString() } };
  const routes: [string, Route][] = [[s2, first]], { dir, ctx, waits } = await study(routes);
  await ops.scope(dir, { question: "Synthetic search", defaultSources: ["s2"] }, ctx);
  const recovered = await ops.search(dir, "query", {}, { ...ctx, sleep: async ms => {
    await ctx.sleep(ms);
    routes[0] = [s2, ok(fixture("s2.json"))];
  } });
  expect(waits).toEqual([2000]);
  expect(recovered.sources[0]).toMatchObject({ attempts: 2, state: "ran" });
  routes[0] = [s2, { status: 429, headers: { "retry-after": "90" } }];
  const limited = await ops.search(dir, "query", {}, ctx);
  expect(limited.sources[0]).toMatchObject({ attempts: 1, state: "skipped", warning: "rate-limit" });
  expect(waits).toEqual([2000]);
});

test("source-less watch queries inherit scope defaults and malformed arXiv feeds omit HTTP 200", async () => {
  const arxiv = "https://export.arxiv.org/api/query";
  const routes = searchRoutes().map(([url, response]): [string, Route] => url.startsWith(arxiv) ? [url, ok("<feed>")] : [url, response]);
  const { dir, ctx } = await study(routes);
  await ops.scope(dir, { question: "Synthetic search", subquestions: ["Special query"], defaultSources: ["openalex"], subquestionSources: { "Special query": ["arxiv"] } }, ctx);
  await ops.watchSet(dir, { v: 1, queries: [{ id: "generic", query: "Ordinary query" }, { id: "special", query: "Special query" }] }, ctx);
  expect((await ops.watchRun(dir, ctx)).queries.map(row => row.sources.map(source => source.source))).toEqual([["openalex"], ["arxiv"]]);
  expect((await ops.search(dir, "Special query", {}, ctx)).sources[0]).toMatchObject({ error: "export.arxiv.org: format" });
});

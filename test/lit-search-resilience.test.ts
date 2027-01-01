import { expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as ops from "../src/commands.ts";
import { run } from "../src/cli.ts";
import { createAresMcp } from "../src/mcp-tools.ts";
import { readLedger } from "../src/study.ts";
import { watchPath, type WatchPerRun } from "../src/lit/watch.ts";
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

test("an empty --source is refused like any unknown source, and omitting it uses the scope defaults", async () => {
  const { dir, ctx, fake } = await study(searchRoutes());
  await ops.scope(dir, { question: "Synthetic search", defaultSources: ["openalex"] }, ctx);
  const search = (...args: string[]) => run(["lit", "search", dir, "query", ...args, "--json"], {}, { http: fake.http }), before = readLedger(dir);
  for (const source of ["unknown", ""]) await expect(search("--source", source)).rejects.toThrow("--source: openalex, s2, arxiv, kci or all");
  expect(fake.requested).toEqual([]); expect(readLedger(dir)).toEqual(before);
  expect(JSON.parse((await search()).text).sources).toMatchObject([{ source: "openalex" }]);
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

test("watch set and show report the sources and the per-source maximum that the next run uses", async () => {
  const { dir, ctx, fake } = await study(searchRoutes());
  await ops.scope(dir, { question: "Synthetic search", subquestions: ["Special query"], defaultSources: ["openalex", "s2"], subquestionSources: { "Special query": ["arxiv"] } }, ctx);
  const config = { v: 1, queries: [{ id: "every", query: "Every source", source: "all", limit: 12 }, { id: "named", query: "Special query", source: "s2", limit: 5 },
    { id: "generic", query: "Ordinary query" }, { id: "special", query: "  Special query  ", limit: 7 }] };
  const perRun: WatchPerRun = { queries: [
    { id: "every", sources: ["openalex", "s2", "arxiv"], limitPerSource: 12, maxRecords: 36 },
    { id: "named", sources: ["s2"], limitPerSource: 5, maxRecords: 5 },
    { id: "generic", sources: ["openalex", "s2"], limitPerSource: 20, maxRecords: 40 },
    { id: "special", sources: ["arxiv"], limitPerSource: 7, maxRecords: 7 },
  ], maxRecords: 88 };
  expect(await ops.watchSet(dir, config, ctx)).toMatchObject({ changed: true, perRun });
  expect(await ops.watchSet(dir, config, ctx)).toMatchObject({ changed: false, perRun });
  expect(ops.watchShow(dir).perRun).toEqual(perRun);
  // A caller that edits its copy must not change what later searches ask.
  ops.watchShow(dir).perRun!.queries[0]!.sources!.pop();
  expect(ops.watchShow(dir).perRun).toEqual(perRun);
  expect(readFileSync(watchPath(dir), "utf8")).not.toContain("perRun");
  expect(JSON.stringify(readLedger(dir))).not.toContain("perRun");
  expect(fake.requested).toEqual([]);
  const ran = await ops.watchRun(dir, ctx);
  expect<unknown>(ran.queries.map(row => ({ id: row.id, sources: row.sources.map(source => source.source) }))).toEqual(perRun.queries.map(({ id, sources }) => ({ id, sources })));
  // One request per selected source, each asking for the query's own limit.
  const size = (url: string) => Number(new URL(url).searchParams.get("per-page") ?? new URL(url).searchParams.get("limit") ?? new URL(url).searchParams.get("max_results"));
  expect(fake.requested.map(row => size(row.url))).toEqual([12, 12, 12, 5, 20, 20, 7]);
  // The report follows the current scope without another watch set.
  await ops.scope(dir, { question: "Synthetic search", defaultSources: ["arxiv"] }, ctx);
  expect(ops.watchShow(dir).perRun).toMatchObject({ queries: [{ maxRecords: 36 }, { maxRecords: 5 }, { sources: ["arxiv"], maxRecords: 20 }, { sources: ["arxiv"], maxRecords: 7 }], maxRecords: 68 });
});

test("a watch query without a source is undetermined until the scope can be read", async () => {
  const { dir, ctx } = await study(searchRoutes());
  expect(ops.watchShow(dir).perRun).toBeNull();
  const named = { id: "named", query: "Named source", source: "all", limit: 12 }, inherited = { id: "inherited", query: "Ordinary query", limit: 4 };
  const perRun: WatchPerRun = { queries: [{ id: "named", sources: ["openalex", "s2", "arxiv"], limitPerSource: 12, maxRecords: 36 }, { id: "inherited", sources: null, limitPerSource: 4, maxRecords: null }], maxRecords: null };
  expect((await ops.watchSet(dir, { v: 1, queries: [named, inherited] }, ctx)).perRun).toEqual(perRun);
  expect((await ops.watchSet(dir, { v: 1, queries: [named] }, ctx)).perRun).toMatchObject({ maxRecords: 36 });
  writeFileSync(join(dir, "scope.json"), "{broken");
  expect(await ops.watchSet(dir, { v: 1, queries: [named, inherited] }, ctx)).toMatchObject({ changed: true, perRun });
  expect(ops.watchShow(dir).perRun).toEqual(perRun);
  await expect(ops.watchRun(dir, ctx)).rejects.toThrow();
});

test("watch set and watch show text states the maximum per query and per run", async () => {
  const { dir, ctx, fake } = await study(searchRoutes()), file = join(tempDir(), "watch.json");
  const text = async (...args: string[]) => (await run(args, { LANG: "C", COLUMNS: "80" }, { http: fake.http })).text;
  writeFileSync(file, JSON.stringify({ v: 1, queries: [{ id: "every", query: "Every source", source: "all", limit: 12 }, { id: "inherited", query: "Ordinary query", limit: 4 }] }));
  for (const shown of [await text("watch", "set", dir, "--file", file), await text("watch", "show", dir)]) {
    expect(shown).toMatch(/every +12 +36 +openalex, s2, arxiv/);
    expect(shown).toMatch(/inherited +4 +unknown +set by the scope/);
    expect(shown.replace(/\s+/g, " ")).toMatch(/Maximum per run: unknown, scope\.json is missing or unreadable; set it with ares scope <dir> --file PATH or restore the file/);
  }
  await ops.scope(dir, { question: "Synthetic search", defaultSources: ["arxiv"] }, ctx);
  for (const shown of [await text("watch", "set", dir, "--file", file), await text("watch", "show", dir)]) {
    expect(shown).toMatch(/inherited +4 +4 +arxiv/);
    expect(shown).toMatch(/Maximum per run: +40 records/);
  }
});

test("help and MCP descriptions call the search limit per source", async () => {
  expect((await run(["lit", "search", "--help"])).text).toMatch(/--limit .*Request 1 to 50 records per source/);
  const tools = createAresMcp({}, fakeHttp([]).http).tools;
  const schema = (name: string) => JSON.stringify(tools.find(tool => tool.name === name)!.inputSchema);
  for (const name of ["ares_lit_search", "ares_watch_set"]) expect(schema(name)).toContain("per source");
});

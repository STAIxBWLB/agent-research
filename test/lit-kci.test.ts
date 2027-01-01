import { expect, spyOn, test } from "bun:test";
import * as ops from "../src/commands.ts";
import { run } from "../src/cli.ts";
import { createAresMcp, createSessionMcp } from "../src/mcp-tools.ts";
import { loadCandidates, isVerified } from "../src/lit/candidates.ts";
import { parseKci } from "../src/lit/sources.ts";
import { readLedger } from "../src/study.ts";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fakeHttp, tempDir, type Route } from "./helpers.ts";

const KCI = "https://open.kci.go.kr/";
const KEY = "synthetic-kci-key-000";

/** Synthetic records shaped like an articleSearch response. */
function kciXml(records: string[]): string {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<MetaData><inputData><apiCode>articleSearch</apiCode></inputData><outputData><result><total>${records.length}</total></result>${records.join("")}</outputData></MetaData>`;
}
const withDoi = `<record><journalInfo><journal-name>합성 학회지</journal-name><pub-year>2021</pub-year><pub-mon>03</pub-mon></journalInfo><articleInfo article-id="ART000000001"><title-group><article-title lang="original"><![CDATA[합성 데이터 거버넌스 연구]]></article-title><article-title lang="english"><![CDATA[A Synthetic Study of Data Governance]]></article-title></title-group><author-group><author>가나다(합성대학교)</author><author>Synthetic Author</author></author-group><abstract-group><abstract lang="original">SECRET-ABSTRACT</abstract></abstract-group><doi>10.99999/synthetic.2021.1</doi></articleInfo></record>`;
const noDoi = `<record><journalInfo><journal-name>합성 저널</journal-name><pub-year>2019</pub-year></journalInfo><articleInfo article-id="ART000000002"><title-group><article-title lang="original"></article-title><article-title lang="english">English Only &amp; Synthetic</article-title></title-group><author-group><author>라마바</author></author-group></articleInfo></record>`;

async function study(routes: [string, Route][], env: NodeJS.ProcessEnv = { KCI_API_KEY: KEY }) {
  const dir = tempDir(), fake = fakeHttp(routes, env), waits: number[] = [];
  let now = Date.UTC(2026, 0, 1);
  const ctx = { actor: { kind: "person" as const }, http: fake.http, now: () => now, sleep: async (ms: number) => { waits.push(ms); now += ms; } };
  ops.init(dir, { question: "Synthetic search", autonomy: "auto" }, ctx);
  await ops.scope(dir, { question: "Synthetic search" }, ctx);
  return { dir, ctx, fake, waits };
}
function studyText(dir: string): string {
  const out: string[] = [];
  const walk = (d: string) => { for (const e of readdirSync(d, { withFileTypes: true })) e.isDirectory() ? walk(join(d, e.name)) : out.push(readFileSync(join(d, e.name), "utf8")); };
  walk(dir);
  return out.join("\n");
}

test("parseKci reads bibliographic fields, prefers the original title and never reads abstracts", () => {
  const { total, records } = parseKci(kciXml([withDoi, noDoi]));
  expect(total).toBe(2);
  expect(records[0]).toMatchObject({ source: "kci", title: "합성 데이터 거버넌스 연구", authors: ["가나다", "Synthetic Author"], year: 2021, venue: "합성 학회지", doi: "10.99999/synthetic.2021.1" });
  expect(records[0]!.url).toContain("ART000000001");
  expect(records[0]!.abstract).toBeUndefined();
  expect(records[1]).toMatchObject({ title: "English Only & Synthetic", year: 2019 });
  expect(records[1]!.doi).toBeUndefined();
  expect(() => parseKci("<html>nope</html>")).toThrow("kci");
  expect(() => parseKci("<MetaData><outputData><result><resultMsg>error</resultMsg></result></outputData></MetaData>")).toThrow("rejected");
});

test("--source kci stores bibliographic candidates; no key, URL or body reaches the study; KCI-only records stay unverified", async () => {
  const { dir, ctx, fake } = await study([[KCI, { status: 200, body: kciXml([withDoi, noDoi]) }]]);
  const result = await ops.search(dir, "데이터 거버넌스", { source: "kci" }, ctx);
  expect(result.sources).toMatchObject([{ source: "kci", state: "ran", returned: 2 }]);
  expect(fake.requested[0]!.url).toContain("apiCode=articleSearch");
  const list = loadCandidates(dir);
  expect(list.map(c => c.id).sort()[0]).toBe("doi:10.99999/synthetic.2021.1");
  const kciOnly = list.find(c => !c.doi)!;
  expect(kciOnly.id.startsWith("title:")).toBe(true);
  expect(isVerified(kciOnly)).toBe(false);
  const text = studyText(dir);
  for (const leak of [KEY, "SECRET-ABSTRACT", "openApiSearch", "<MetaData"]) expect(text).not.toContain(leak);
});

test("a missing KCI_API_KEY refuses, names the variable, and records nothing; all never includes kci", async () => {
  const { dir, ctx, fake } = await study([[KCI, { status: 200, body: kciXml([]) }]], {});
  const before = readLedger(dir);
  await expect(ops.search(dir, "q", { source: "kci" }, ctx)).rejects.toThrow("KCI_API_KEY");
  await expect(run(["lit", "search", dir, "q", "--source", "kci", "--json"], {}, { http: fake.http })).rejects.toThrow("KCI_API_KEY");
  const server = createAresMcp({}, fake.http);
  await expect(server.handlers.ares_lit_search!({ study: dir, query: "q", source: "kci" })).rejects.toThrow("KCI_API_KEY");
  expect(readLedger(dir)).toEqual(before);
  expect(fake.requested).toHaveLength(0);
  const keyed = await study([["https://", { status: 500 }]]);
  const all = await ops.search(keyed.dir, "q", { source: "all" }, keyed.ctx);
  expect(all.sources.map(row => row.source)).toEqual(["openalex", "s2", "arxiv"]);
  expect(keyed.fake.requested.some(row => row.url.startsWith(KCI))).toBe(false);
});

test("an MCP session passes KCI_API_KEY to the source and refuses before any request without it", async () => {
  const { dir } = await study([], {}), requested: string[] = [];
  // No injected Http: the server must build its client from the filtered session environment.
  const fetched = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: unknown) => { requested.push(String(input)); return new Response(kciXml([withDoi])); }, { preconnect() {} }));
  try {
    const server = createSessionMcp(), search = { study: dir, query: "q", source: "kci" };
    const context = (env: NodeJS.ProcessEnv) => ({ sessionId: "synthetic-session", cwd: dir, env: { HOME: dir, ...env } });
    await expect(server.handlers.ares_lit_search!(search, context({}))).rejects.toThrow("KCI_API_KEY is not set");
    expect(requested).toHaveLength(0);
    const result = JSON.stringify(await server.handlers.ares_lit_search!(search, context({ KCI_API_KEY: KEY })));
    expect(requested).toHaveLength(1);
    expect(requested[0]).toStartWith(KCI);
    expect(new URL(requested[0]!).searchParams.get("key")).toBe(KEY);
    for (const text of [result, studyText(dir)]) expect(text).not.toContain(KEY);
  } finally { fetched.mockRestore(); }
  expect(ops.manifest().mcp.env).toContain("KCI_API_KEY");
});

test("KCI 429 retries then skips with a warning naming host and status only", async () => {
  const { dir, ctx, waits } = await study([[KCI, { status: 429, headers: { "retry-after": "1" } }]]);
  const result = await ops.search(dir, "q", { source: "kci" }, ctx);
  expect(waits).toEqual([1000, 2000]);
  expect(result.sources).toMatchObject([{ source: "kci", state: "skipped", attempts: 3, warning: "rate-limit", error: "open.kci.go.kr: rate 429" }]);
  expect(JSON.stringify(readLedger(dir))).not.toContain(KEY);
  const bad = await study([[KCI, { status: 200, body: "<MetaData><outputData><result><resultMsg>등록되지 않은 서비스</resultMsg></result></outputData></MetaData>" }]]);
  const failed = await ops.search(bad.dir, "q", { source: "kci" }, bad.ctx);
  const rejected = failed.sources[0]!;
  expect(rejected).toMatchObject({ source: "kci", state: "skipped", warning: "source-failed" });
  expect(rejected.error).toStartWith("open.kci.go.kr: rejected; check that KCI_API_KEY");
  expect(rejected.error).not.toContain("등록되지");
  const malformed = await study([[KCI, { status: 200, body: "<MetaData><outputData>" }]]);
  const broken = await ops.search(malformed.dir, "q", { source: "kci" }, malformed.ctx);
  expect(broken.sources).toMatchObject([{ source: "kci", state: "skipped", warning: "source-failed", error: "open.kci.go.kr: format" }]);
});

import { describe, expect, test } from "bun:test";
import { saveCandidates, type Candidate } from "../src/lit/candidates.ts";
import * as ops from "../src/commands.ts";
import { run as cli } from "../src/cli.ts";
import { matchRegistry, verifyCandidates } from "../src/lit/verify.ts";
import { fakeHttp, fixture, ok, status, tempDir, type Route } from "./helpers.ts";

const at = "2026-11-01T00:00:00.000Z";
const cand = (over: Partial<Candidate>): Candidate => ({ id: over.doi ? `doi:${over.doi}` : `arxiv:${over.arxivId}`, title: "x", authors: [], sources: ["test"], addedAt: at, status: "included", ...over });
const run = (routes: [string, Route][], list: Candidate[]) => {
  const fake = fakeHttp(routes);
  return verifyCandidates(fake.http, list, { now: at, sleep: async () => {} }).then(result => ({ result, requested: fake.requested }));
};
const JRL = cand({ doi: "10.1234/jrl.2024.001", title: "Verified Retrieval for Agentic Literature Review", year: 2024 });
const BUDGET = cand({ doi: "10.5555/budget.2025.7", title: "Budgets for Research Agents", year: 2025 });

describe("AC5 verification", () => {
  test("a matching Crossref record is exists yes, match yes", async () => {
    const { result } = await run([["https://api.crossref.org/works/10.1234/jrl.2024.001", ok(fixture("crossref.json"))]], [JRL]);
    expect(result.get(JRL.id)).toMatchObject({ syntax: "ok", exists: "yes", match: "yes", via: "crossref", registry: { authors: ["Example, Ada", "Sample, Ben"], year: 2024, type: "journal-article" } });
  });
  test("Crossref and DOI resolver 404 fall back to DataCite", async () => {
    const { result } = await run([["https://api.crossref.org/", status(404)], ["https://doi.org/", status(404)], ["https://api.datacite.org/dois/10.5555/budget.2025.7", ok(fixture("datacite.json"))]], [BUDGET]);
    expect(result.get(BUDGET.id)).toMatchObject({ exists: "yes", match: "yes", via: "datacite", registry: { venue: "Test Repository" } });
  });
  test("all three registries 404 is exists no", async () => {
    const { result } = await run([["https://api.crossref.org/", status(404)], ["https://doi.org/", status(404)], ["https://api.datacite.org/", status(404)]], [BUDGET]);
    expect(result.get(BUDGET.id)).toMatchObject({ exists: "no", match: "unknown", reason: "not-found", via: "datacite" });
  });
  test("a network error or 429 is unknown, never no", async () => {
    const net = await run([["https://api.crossref.org/", "network"]], [JRL]);
    expect(net.result.get(JRL.id)).toMatchObject({ exists: "unknown", error: "api.crossref.org: network" });
    const rate = await run([["https://api.crossref.org/", status(429)]], [JRL]);
    expect(rate.result.get(JRL.id)!.exists).toBe("unknown");
  });
  test("a different title is match no", async () => {
    const wrong = cand({ doi: "10.1234/jrl.2024.001", title: "An Unrelated Paper About Soil Chemistry", year: 2024 });
    const { result } = await run([["https://api.crossref.org/", ok(fixture("crossref.json"))]], [wrong]);
    expect(result.get(wrong.id)).toMatchObject({ exists: "yes", match: "no", reason: "title-mismatch" });
  });
  test("arXiv ids go in one batched request; a missing id in a valid feed is no", async () => {
    const a = cand({ arxivId: "2502.04321", title: "Cross-Family Review of Generated Papers", year: 2025 });
    const b = cand({ arxivId: "2503.00007", title: "Budgets for Research Agents", year: 2025 });
    const missing = cand({ arxivId: "2599.99999", title: "Nothing", year: 2025 });
    const { result, requested } = await run([["https://export.arxiv.org/api/query?id_list=", ok(fixture("arxiv-search.xml"))]], [a, b, missing]);
    expect(requested).toHaveLength(1);
    expect(requested[0]!.url).toContain("id_list=2502.04321,2503.00007,2599.99999");
    expect(result.get(a.id)).toMatchObject({ exists: "yes", match: "yes", via: "arxiv" });
    expect(result.get(missing.id)).toMatchObject({ exists: "no" });
    const empty = await run([["https://export.arxiv.org/", ok(fixture("arxiv-empty.xml"))]], [missing]);
    expect(empty.result.get(missing.id)!.exists).toBe("no");
    const broken = await run([["https://export.arxiv.org/", ok("<html>maintenance</html>")]], [missing]);
    expect(broken.result.get(missing.id)!.exists).toBe("unknown");
  });
  test("identifiers are syntax-checked before any request", async () => {
    const bad = cand({ doi: "10.12/too-short-prefix" }), none: Candidate = { ...cand({}), id: "title:abc", arxivId: undefined };
    const { result, requested } = await run([], [bad, none]);
    expect(requested).toHaveLength(0);
    expect(result.get(bad.id)!.syntax).toBe("bad");
    expect(result.get(none.id)!.syntax).toBe("none");
  });
  test("year more than one apart downgrades a title match to partial", () => {
    expect(matchRegistry({ title: "A Study of Things", year: 2020 }, { title: "A Study of Things", authors: [], year: 2024 })).toBe("partial");
  });
});

const crossrefMissing: [string, Route] = ["https://api.crossref.org/", status(404)];
const resolver = "https://doi.org/";
const csl = (patch = {}) => JSON.stringify({ DOI: BUDGET.doi, title: "BUDGETS FOR Research Agents： Methods and applications", issued: { "date-parts": [[2025]] }, ...patch });

test("DOI negotiation widens title matching without bypassing year and identifier checks", async () => {
  const { result, requested } = await run([crossrefMissing, [resolver, ok(csl())]], [BUDGET]);
  expect(result.get(BUDGET.id)).toMatchObject({ exists: "yes", match: "yes", via: "doi.org" });
  expect(result.get(BUDGET.id)?.reason).toBeUndefined();
  expect(requested[1]?.headers.accept).toBe("application/vnd.citationstyles.csl+json");
  for (const [patch, reason] of [
    [{ issued: undefined }, "year-missing"],
    [{ issued: { "date-parts": [[2019]] } }, "year-mismatch"],
    [{ DOI: "10.5555/unrelated" }, "invalid-metadata"],
    [{ title: "An unrelated work" }, "title-mismatch"],
  ] as const) {
    const check = await run([crossrefMissing, [resolver, ok(csl(patch))], ["https://api.datacite.org/", status(404)]], [BUDGET]);
    expect(check.result.get(BUDGET.id)).toMatchObject({ via: "doi.org", reason });
    expect(check.result.get(BUDGET.id)?.match).not.toBe("yes");
    expect(check.requested).toHaveLength(reason === "invalid-metadata" ? 3 : 2);
  }
  expect(matchRegistry({ title: "Shared Main Title: One subtitle", year: 2025 },
    { title: "Shared Main Title: Another subtitle", authors: [], year: 2025 })).not.toBe("yes");
});

test("resolver transport failures and unusable metadata never imply absence", async () => {
  for (const route of ["network", status(403), status(429), ok("<html>private response</html>")] as Route[]) {
    const { result, requested } = await run([crossrefMissing, [resolver, route], ["https://api.datacite.org/", status(404)]], [BUDGET]);
    const verification = result.get(BUDGET.id)!;
    expect(verification).toMatchObject({ via: "doi.org", exists: "unknown", match: "unknown" });
    expect(verification.reason).toBe(route === "network" || route.status !== 200 ? "registry-error" : "invalid-metadata");
    expect(verification.error ?? "").not.toContain("private response");
    expect(requested).toHaveLength(3);
  }
  const noFormat = await run([crossrefMissing, [resolver, status(406)], ["https://api.datacite.org/", status(404)]], [BUDGET]);
  expect(noFormat.result.get(BUDGET.id)).toMatchObject({ via: "doi.org", exists: "unknown", reason: "registry-error", error: "doi.org: client 406" });
  const viaDataCite = await run([crossrefMissing, [resolver, status(406)], ["https://api.datacite.org/", ok(fixture("datacite.json"))]], [BUDGET]);
  expect(viaDataCite.result.get(BUDGET.id)).toMatchObject({ via: "datacite", exists: "yes", match: "yes" });
});

test.each(["network", status(403), ok("<html>unusable metadata</html>")] as Route[])("DataCite can verify independently after doi.org failure %j", async route => {
  const { result, requested } = await run([crossrefMissing, [resolver, route], ["https://api.datacite.org/", ok(fixture("datacite.json"))]], [BUDGET]);
  expect(result.get(BUDGET.id)).toMatchObject({ via: "datacite", exists: "yes", match: "yes" });
  expect(requested).toHaveLength(3);
});

test("DOI negotiation follows only declared metadata hosts", async () => {
  const official = "https://api.datacite.org/synthetic-metadata";
  const routed = await run([crossrefMissing, [resolver, { status: 302, headers: { location: official } }], [official, ok(csl())]], [BUDGET]);
  expect(routed.result.get(BUDGET.id)).toMatchObject({ exists: "yes", match: "yes", via: "doi.org" });
  const other = "https://publisher.invalid/synthetic";
  const stopped = await run([crossrefMissing, [resolver, { status: 302, headers: { location: other } }], ["https://api.datacite.org/", status(404)]], [BUDGET]);
  expect(stopped.requested.some(request => request.url === other)).toBe(false);
  expect(stopped.result.get(BUDGET.id)).toMatchObject({ exists: "unknown", reason: "invalid-metadata", error: "doi.org: format 302" });
});

test("lit list JSON exposes the stored registry and mismatch reason", async () => {
  const dir = tempDir(), fake = fakeHttp([crossrefMissing, [resolver, ok(csl({ issued: undefined }))]]);
  const ctx = { actor: { kind: "person" as const }, http: fake.http };
  ops.init(dir, { question: "Synthetic verification", autonomy: "auto" }, ctx);
  await ops.scope(dir, { question: "Synthetic verification" }, ctx);
  saveCandidates(dir, [BUDGET]);
  await ops.verify(dir, [BUDGET.id], ctx);
  const result = await cli(["lit", "list", dir, "--json"], {}, { http: fake.http });
  expect(JSON.parse(result.text).candidates[0]).toMatchObject({ verified: false, verify: { via: "doi.org", reason: "year-missing", match: "partial" } });
});

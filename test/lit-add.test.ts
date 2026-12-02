import { expect, test } from "bun:test";
import * as ops from "../src/commands.ts";
import { run } from "../src/cli.ts";
import { createAresMcp } from "../src/mcp-tools.ts";
import { loadCandidates } from "../src/lit/candidates.ts";
import { readLedger } from "../src/study.ts";
import { fakeHttp, fixture, ok, status, tempDir, type Route } from "./helpers.ts";

const doi = "10.1234/jrl.2024.001", isbn = "9780000000002";
const books = "https://openlibrary.org/api/books";
const crossref = "https://api.crossref.org/works/";
const edition = ok(JSON.stringify({ ["ISBN:" + isbn]: { title: "Synthetic Book", authors: [{ name: "Synthetic Author" }], publish_date: "September 2024", publishers: [{ name: "Synthetic Press" }] } }));
async function study(routes: [string, Route][]) {
  const dir = tempDir(), fake = fakeHttp(routes);
  const ctx = { actor: { kind: "person" as const }, http: fake.http };
  ops.init(dir, { question: "Synthetic intake", autonomy: "auto" }, ctx);
  await ops.scope(dir, { question: "Synthetic intake" }, ctx);
  return { dir, ctx, fake };
}

test("exact DOI add uses the shared fallback and re-add preserves the candidate and screening", async () => {
  const { dir, ctx, fake } = await study([
    [crossref, status(404)], ["https://doi.org/", ok(JSON.stringify({ DOI: doi, title: "Synthetic DOI work", issued: { "date-parts": [[2024]] } }))],
  ]);
  const cli = await run(["lit", "add", dir, "--doi", `https://doi.org/${doi.toUpperCase()}`, "--json"], {}, { http: fake.http });
  expect(JSON.parse(cli.text)).toEqual({ kind: "doi", identifier: doi, id: `doi:${doi}`, added: 1, merged: 0, via: "doi.org" });
  await ops.screen(dir, [`doi:${doi}`], "include", "synthetic", ctx);
  const server = createAresMcp({}, fake.http);
  expect(await server.handlers.ares_lit_add!({ study: dir, doi })).toMatchObject({ added: 0, merged: 1, id: `doi:${doi}` });
  expect(loadCandidates(dir)).toMatchObject([{ id: `doi:${doi}`, year: 2024, status: "included" }]);
  expect(loadCandidates(dir)[0]?.verify).toBeUndefined();
  expect(readLedger(dir).filter(event => event.type === "lit.add").map(event => event.data)).toMatchObject([
    { kind: "doi", identifier: doi, added: 1 }, { kind: "doi", identifier: doi, merged: 1 },
  ]);
});

test("arXiv exact lookup and canonical ISBN aliases create separate unverified candidates", async () => {
  const { dir, ctx, fake } = await study([["https://export.arxiv.org/", ok(fixture("arxiv-search.xml"))], [books, edition]]);
  expect(await ops.litAdd(dir, { arxiv: "2502.04321v2" }, ctx)).toMatchObject({ id: "arxiv:2502.04321", via: "arxiv" });
  expect(await ops.litAdd(dir, { isbn: "0-000-00000-0" }, ctx)).toMatchObject({ id: `isbn:${isbn}`, via: "openlibrary" });
  expect(await ops.litAdd(dir, { isbn }, ctx)).toMatchObject({ merged: 1 });
  expect(loadCandidates(dir)).toMatchObject([{ id: "arxiv:2502.04321" }, { id: `isbn:${isbn}`, isbn, title: "Synthetic Book", authors: ["Synthetic Author"], year: 2024 }]);
  expect(fake.requested.map(row => row.url).every(url => !url.includes("api_key"))).toBe(true);
});

test("invalid options and registry failures write neither a candidate nor a receipt", async () => {
  const { dir, ctx, fake } = await study([[crossref, "network"], [books, ok("{}")]]);
  const before = readLedger(dir);
  await expect(ops.litAdd(dir, { doi, isbn }, ctx)).rejects.toThrow("exactly one");
  await expect(ops.litAdd(dir, { isbn: "9780000000003" }, ctx)).rejects.toThrow("invalid identifier");
  await expect(run(["lit", "add", dir, "--unknown", doi], {}, { http: fake.http })).rejects.toThrow("unknown or repeated option");
  expect(fake.requested).toHaveLength(0);
  await expect(ops.litAdd(dir, { doi }, ctx)).rejects.toThrow("api.crossref.org: network");
  await expect(ops.litAdd(dir, { isbn }, ctx)).rejects.toThrow("openlibrary.org: no record");
  expect(loadCandidates(dir)).toEqual([]);
  expect(readLedger(dir)).toEqual(before);
});

test("arXiv DOI exact add uses the same candidate and registry as an arXiv ID", async () => {
  const { dir, ctx, fake } = await study([["https://export.arxiv.org/", ok(fixture("arxiv-search.xml"))]]);
  await ops.litAdd(dir, { arxiv: "2502.04321" }, ctx);
  expect(await ops.litAdd(dir, { doi: "https://doi.org/10.48550/arXiv.2502.04321v2" }, ctx))
    .toMatchObject({ id: "arxiv:2502.04321", kind: "arxiv", via: "arxiv", merged: 1 });
  const candidates = loadCandidates(dir);
  expect(candidates).toHaveLength(1);
  expect(candidates[0]?.doi).toBeUndefined();
  expect(fake.requested.every(request => request.url.startsWith("https://export.arxiv.org/"))).toBe(true);
});

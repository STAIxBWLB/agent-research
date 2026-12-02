import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { run } from "../src/cli.ts";
import * as ops from "../src/commands.ts";
import { loadCandidates } from "../src/lit/candidates.ts";
import { publicDocumentAddress } from "../src/lit/document-fetch.ts";
import { createAresMcp } from "../src/mcp-tools.ts";
import { checkPaper } from "../src/paper/check.ts";
import { readLedger, readTextBounded, sha256 } from "../src/study.ts";
import { fakeHttp, fixture, tempDir, type Route } from "./helpers.ts";

const url = "https://documents.example.test/policy_~%20fixture.pdf";
const declaration = { url, title: "Synthetic Policy", publisher: "Synthetic Agency", type: "techreport", issueDate: "2025-01-17" };
const original = "%PDF-1.7\nsynthetic fixture";
const pdf = (body: string): Route => ({ status: 200, body, headers: { "content-type": "application/pdf" } });
const actor = { kind: "person" as const };

async function setup() {
  const dir = tempDir(), routes: [string, Route][] = [[url, pdf(original)], ["https://api.crossref.org/", { status: 200, body: fixture("crossref.json") }]];
  const { http } = fakeHttp(routes), ctx = { actor, http };
  ops.init(dir, { question: "Synthetic document study", mode: "survey", autonomy: "auto" }, ctx);
  await ops.scope(dir, { question: "Synthetic document study" }, ctx);
  const file = join(dir, "document.json");
  writeFileSync(file, JSON.stringify(declaration));
  const result = await run(["lit", "document", "add", dir, "--file", file, "--json"], {}, { http });
  const { id } = JSON.parse(result.text) as { id: string };
  expect(id).toBe(`document:${sha256(url)}`);
  await ops.screen(dir, [id], "include", "fixture", ctx);
  await ops.verify(dir, [id], ctx);
  const draft = join(dir, "paper", "manuscript.md");
  mkdirSync(join(dir, "paper"), { recursive: true });
  return { dir, id, routes, ctx, draft };
}

test("explicit approval puts an included document in BibTeX and permits plain paper citations", async () => {
  const { dir, id, ctx, draft } = await setup();
  expect(ops.gateList(dir).find(gate => gate.gate === id)?.state).toBe("pending");
  expect((await ops.bib(dir, ctx)).entries).toBe(0);
  await ops.gateDecide(dir, id, "approve", undefined, ctx);
  expect(readLedger(dir).find(event => event.type === "gate.approve" && event.data.gate === id)?.actor).toEqual(actor);
  const bib = await ops.bib(dir, ctx);
  expect(bib.entries).toBe(1);
  const text = readTextBounded(bib.path, 4096);
  expect(text).toContain("@techreport{");
  expect(text).toContain("institution = {Synthetic Agency}");
  expect(text).toContain(`url = {${url}}`);
  expect(text).toContain(`urldate = {${new Date().toISOString().slice(0, 10)}}`);
  const key = loadCandidates(dir).find(c => c.id === id)?.citekey;
  await ops.paperPlanSet(dir, { sections: [{ id: "policy", heading: "Policy", cites: [key] }] }, ctx);
  writeFileSync(draft, `# Policy\n\nSee the policy [@${key}].\n`);
  expect(checkPaper(dir).ok).toBe(true);
  expect(ops.list(dir, {}).candidates[0]).toMatchObject({ verified: false, verificationGrade: "document" });
  expect(ops.flow(dir)).toMatchObject({ verified: 0, documentVerified: 1 });
  expect(await ops.verify(dir, [], ctx)).toMatchObject({ final: 0 });
});

test("changed bytes retain the original pin and exclude the citation from bib and both checks", async () => {
  const { dir, id, routes, ctx, draft } = await setup();
  await ops.gateDecide(dir, id, "approve", undefined, ctx);
  await ops.bib(dir, ctx);
  const key = loadCandidates(dir)[0]!.citekey!;
  writeFileSync(draft, `See [@${key}].\n`);
  routes[0] = [url, pdf(original + "\nchanged")];
  expect(await ops.verify(dir, [id], ctx)).toMatchObject({ documents: [{ state: "changed", sha256: sha256(original) }] });
  expect((await ops.bib(dir, ctx)).entries).toBe(0);
  expect(checkPaper(dir).citations.notVerified).toEqual([key]);
  const citation = await run(["cite", "check", dir, draft, "--json"], {}, { http: ctx.http });
  expect(citation.code).toBe(1);
  expect(JSON.parse(citation.text).notVerified).toEqual([key]);

  routes[0] = [url, "network"];
  expect(await ops.verify(dir, [id], ctx)).toMatchObject({ notFound: 0, documents: [{ state: "unknown", error: "documents.example.test: network" }] });
  expect(ops.flow(dir)).toMatchObject({ verified: 0, documentVerified: 0 });
});

test("metadata edits require fresh explicit approval even on an auto study", async () => {
  const { dir, id, ctx, draft } = await setup();
  await ops.gateDecide(dir, id, "approve", undefined, ctx);
  await ops.bib(dir, ctx);
  const key = loadCandidates(dir)[0]!.citekey!;
  const mcp = createAresMcp({}, ctx.http);
  expect(await mcp.handlers.ares_lit_document_add!({ study: dir, declaration: { ...declaration, title: "Revised metadata" } })).toEqual({ id, added: false });
  writeFileSync(draft, `See [@${key}].\n`);
  expect(ops.gateList(dir).find(gate => gate.gate === id)?.state).toBe("pending");
  expect((await ops.bib(dir, ctx)).entries).toBe(0);
  const citation = await run(["cite", "check", dir, draft, "--json"], {}, { http: ctx.http });
  expect(JSON.parse(citation.text).notVerified).toEqual([key]);
  expect(checkPaper(dir).citations.notVerified).toEqual([key]);
});

test("document grade leaves an existing DOI count unchanged", async () => {
  const { dir, id, ctx } = await setup();
  const doi = await ops.litAdd(dir, { doi: "10.1234/jrl.2024.001" }, ctx);
  await ops.screen(dir, [doi.id], "include", "fixture", ctx);
  await ops.verify(dir, [doi.id], ctx);
  expect(ops.flow(dir)).toMatchObject({ verified: 1, documentVerified: 0 });
  await ops.gateDecide(dir, id, "approve", undefined, ctx);
  expect(ops.flow(dir)).toMatchObject({ verified: 1, documentVerified: 1 });
});

test("static document transport refuses non-public addresses and unsafe declarations", async () => {
  for (const address of ["127.0.0.1", "169.254.169.254", "192.168.1.1", "::1", "::ffff:127.0.0.1", "fe80::1", "fc00::1", "2001:db8::1"])
    expect(publicDocumentAddress(address)).toBe(false);
  expect(publicDocumentAddress("8.8.8.8")).toBe(true);
  expect(publicDocumentAddress("2606:4700::1111")).toBe(true);
  const { dir, ctx } = await setup(), before = readLedger(dir);
  for (const invalid of ["http://example.test/policy.pdf", "https://user@example.test/policy.pdf", url + "?secret", url + "#fragment", "https://example.test:8443/policy.pdf"])
    await expect(ops.litDocumentAdd(dir, { ...declaration, url: invalid }, ctx)).rejects.toThrow("direct static file URL");
  expect(readLedger(dir)).toEqual(before);
});

test("a current document grade can back a dependency citation, but a changed pin cannot", async () => {
  const { dir, id, routes, ctx, draft } = await setup();
  await ops.gateDecide(dir, id, "approve", undefined, ctx);
  await ops.bib(dir, ctx);
  const key = loadCandidates(dir)[0]!.citekey!;
  await ops.paperPlanSet(dir, { sections: [], dependencies: [{ id: "method", kind: "method", name: "Synthetic method", cites: [key] }] }, ctx);
  writeFileSync(draft, `See [@${key}].\n`);
  expect(checkPaper(dir).ok).toBe(true);
  routes[0] = [url, pdf(original + "\nchanged")];
  await ops.verify(dir, [id], ctx);
  const findings = checkPaper(dir).findings;
  expect(findings.map(row => row.code)).toContain("uncited-dependency");
});

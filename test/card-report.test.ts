import { expect, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as ops from "../src/commands.ts";
import { run } from "../src/cli.ts";
import { createAresMcp } from "../src/mcp-tools.ts";
import { loadCandidates, saveCandidates, verifySubject, type Candidate } from "../src/lit/candidates.ts";
import { cardHistoryPath, cardPath, readCard, validateCard } from "../src/lit/cards.ts";
import { readLedger, readTextBounded } from "../src/study.ts";
import { fakeHttp, ok, tempDir } from "./helpers.ts";

const id = "doi:10.1234/synthetic-organization";
const org = "Synthetic Policy Organization";
async function study(authors: object[] = [{ name: org }]) {
  const dir = tempDir(), fake = fakeHttp([["https://api.crossref.org/", ok(JSON.stringify({ message: { title: ["Synthetic Title"], author: authors, issued: { "date-parts": [[2025]] } } }))]]);
  const ctx = { actor: { kind: "person" as const }, http: fake.http };
  ops.init(dir, { question: "Synthetic report", autonomy: "auto" }, ctx);
  await ops.scope(dir, { question: "Synthetic report", subquestions: ["Synthetic one", "Synthetic two"] }, ctx);
  return { dir, ctx };
}

test("new fields validate while legacy cards stay byte-for-byte unchanged by reads and export", async () => {
  const { dir, ctx } = await study();
  const candidate: Candidate = { id, title: "Synthetic Title", authors: [], sources: ["fixture"], addedAt: "2026-01-01", status: "included" };
  saveCandidates(dir, [candidate]);
  for (const raw of [{ evidenceLevel: "guess" }, { followUps: [""] }, { followUps: Array.from({ length: 21 }, () => "x") }, { extra: true }])
    expect(() => validateCard({ summary: "Synthetic", ...raw })).toThrow();
  await ops.card(dir, id, { summary: "Legacy" }, ctx);
  const before = readTextBounded(cardPath(dir, id), 65_536);
  expect(before).toBe(JSON.stringify({ id, summary: "Legacy", claims: [] }, null, 2) + "\n");
  expect(readCard(dir, id)).toEqual({ id, summary: "Legacy", claims: [] });
  expect(ops.cardReport(dir, "md").text).toContain("Legacy");
  expect(readTextBounded(cardPath(dir, id), 65_536)).toBe(before);
  const ledger = readLedger(dir);
  await expect(ops.card(dir, id, { summary: "New" }, ctx)).rejects.toThrow("requires a reason");
  expect(readLedger(dir)).toEqual(ledger);
  expect(existsSync(cardHistoryPath(dir, id))).toBe(false);
  const mcp = createAresMcp({}, ctx.http);
  await mcp.handlers.ares_lit_card!({ study: dir, id, card: { summary: "New", evidenceLevel: "abstract", followUps: ["Read the full text"] }, reason: "Add reading depth" });
  expect(readCard(dir, id)).toMatchObject({ evidenceLevel: "abstract", followUps: ["Read the full text"] });
  expect(JSON.parse(readTextBounded(cardHistoryPath(dir, id), 1024 * 1024))).toMatchObject([{ prior: before, reason: "Add reading depth" }]);
  expect(readLedger(dir).at(-1)?.data).toMatchObject({ id, reason: "Add reading depth" });
  for (let number = 0; number < 9; number++) await ops.card(dir, id, { summary: `Revision ${number}` }, ctx, "Synthetic edit");
  expect(JSON.parse(readTextBounded(cardHistoryPath(dir, id), 1024 * 1024))).toHaveLength(8);
});

test("structured corporate author appears in labels, grouped CSV and braced BibTeX", async () => {
  const { dir, ctx } = await study();
  await ops.litAdd(dir, { doi: id.slice(4) }, ctx);
  expect(loadCandidates(dir)[0]?.corporateAuthor).toBe(org);
  await ops.screen(dir, [id], "include", undefined, ctx, undefined, undefined, ["SQ1", "SQ2"]);
  await ops.card(dir, id, { summary: "=synthetic formula", evidenceLevel: "full-text", followUps: ["Check the original"] }, ctx);
  const direct = ops.cardReport(dir, "csv", "sq");
  expect(direct.rows).toBe(2);
  expect(direct.text).toContain(`"${org}, 2025"`);
  expect(direct.text).toContain('"\'=synthetic formula"');
  expect(direct.text).toContain('"SQ2"');
  const cli = await run(["lit", "card", "export", dir, "--format", "csv", "--by", "sq", "--json"], {}, { http: ctx.http });
  expect(JSON.parse(cli.text)).toEqual(direct);
  const server = createAresMcp({}, ctx.http);
  expect(await server.handlers.ares_lit_card_export!({ study: dir, format: "csv", by: "sq" })).toEqual(direct);
  expect(() => server.handlers.ares_lit_card_export!({ study: dir, format: "md", vault: "other" })).toThrow("choose a local");
  await expect(run(["lit", "card", "export", dir, "--format", "md", "--vault", "other"], {}, { http: ctx.http })).rejects.toThrow("choose a local");
  const candidates = loadCandidates(dir), candidate = candidates[0]!;
  candidate.verify = { syntax: "ok", exists: "yes", match: "yes", checkedAt: "2026-01-01", subject: verifySubject(candidate) };
  saveCandidates(dir, candidates);
  const bibliography = await ops.bib(dir, ctx);
  expect(readTextBounded(bibliography.path, 16 * 1024 * 1024)).toContain(`author = {{${org}}}`);
});

test("mixed bylines preserve personal authors and brace organizations in place", async () => {
  const { dir, ctx } = await study([{ family: "Smith", given: "Ann" }, { family: "Lee", given: "Bo" }, { name: org }]);
  await ops.litAdd(dir, { doi: id.slice(4) }, ctx);
  const added = loadCandidates(dir)[0]!;
  expect(added.authors).toEqual(["Smith, Ann", "Lee, Bo", org]);
  expect(added.authorOrganizations).toEqual([2]);
  expect(added.corporateAuthor).toBeUndefined();
  await ops.screen(dir, [id], "include", undefined, ctx);
  await ops.card(dir, id, { summary: "Synthetic mixed byline." }, ctx);
  await ops.verify(dir, [id], ctx);
  expect(ops.list(dir, {}).candidates[0]?.citationLabel).toBe("Smith, 2025");
  expect(ops.cardReport(dir, "csv").text).toContain('"Smith, 2025"');
  const bib = await ops.bib(dir, ctx);
  expect(readTextBounded(bib.path, 16 * 1024 * 1024)).toContain(`author = {Smith, Ann and Lee, Bo and {${org}}}`);
});

test("oversized encoded history drops oldest cards and preserves the newest prior bytes", async () => {
  const { dir, ctx } = await study();
  await ops.litAdd(dir, { doi: id.slice(4) }, ctx);
  await ops.screen(dir, [id], "include", undefined, ctx);
  await ops.card(dir, id, { summary: "Initial" }, ctx);
  const path = cardPath(dir, id);
  let prior = "";
  for (let i = 0; i < 8; i++) {
    const prefix = JSON.stringify({ id, summary: `Old ${i}`, claims: [] });
    prior = prefix + "\n".repeat(65_536 - Buffer.byteLength(prefix));
    writeFileSync(path, prior);
    await ops.card(dir, id, { summary: `New ${i}` }, ctx, "Fixture overwrite");
  }
  const history = JSON.parse(readTextBounded(cardHistoryPath(dir, id), 1024 * 1024));
  expect(history).toHaveLength(7);
  expect(history.at(-1)?.prior).toBe(prior);
  expect(history[0]?.prior).toContain("Old 1");
});

test("card reports continue past an unreadable included card", async () => {
  const { dir, ctx } = await study();
  await ops.litAdd(dir, { doi: id.slice(4) }, ctx);
  const first = loadCandidates(dir)[0]!;
  const second = { ...first, id: "doi:10.1234/synthetic-other", status: "included" as const };
  saveCandidates(dir, [{ ...first, status: "included" }, second]);
  await ops.card(dir, id, { summary: "Unreadable card" }, ctx);
  await ops.card(dir, second.id, { summary: "Readable card" }, ctx);
  writeFileSync(cardPath(dir, id), "{");
  expect(ops.cardReport(dir, "csv")).toMatchObject({ rows: 1, unreadableCards: [id], text: expect.stringContaining("Readable card") });
  for (const format of ["md", "csv"] as const) {
    const runExport = (...flags: string[]) => Bun.spawnSync([process.execPath, join(import.meta.dir, "../bin/ares.js"),
      "lit", "card", "export", dir, "--format", format, ...flags], { stdout: "pipe", stderr: "pipe" });
    const expected = Buffer.from(ops.cardReport(dir, format).text.trimEnd() + "\n");
    const output = runExport();
    expect(output.exitCode).toBe(0);
    expect(output.stdout).toEqual(expected);
    expect(output.stderr.toString()).toBe(`lit card export: skipped unreadable cards ${JSON.stringify([id])}. Restore each card as a regular JSON file or re-record it with ares lit card, then rerun the export.\n`);
    const json = runExport("--json");
    expect(json.exitCode).toBe(0);
    expect(json.stderr.toString()).toBe("");
    expect(JSON.parse(json.stdout.toString())).toMatchObject({ unreadableCards: [id] });
  }
});

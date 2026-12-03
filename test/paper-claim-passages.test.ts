import { expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import * as ops from "../src/commands.ts";
import { run } from "../src/cli.ts";
import { ARES_TOOLS, createAresMcp } from "../src/mcp-tools.ts";
import { validArguments } from "../src/mcp.ts";
import { loadCandidates, saveCandidates, verifySubject, type Candidate } from "../src/lit/candidates.ts";
import { cardPath, passageHash, readCard, validateCard } from "../src/lit/cards.ts";
import { PAPER_PLAN_BYTES, validatePaperPlan } from "../src/paper/plan.ts";
import { PAPER_EVIDENCE_BYTES, paperBuildPaths, paperEvidenceVersion } from "../src/paper/build.ts";
import { readBytesBounded, readJsonFile, writeAtomic } from "../src/study.ts";
import { fakeHttp, tempDir } from "./helpers.ts";

const ctx = { actor: { kind: "person" as const }, http: fakeHttp([]).http }, MANUSCRIPT_BYTES = 2 * 1024 * 1024, LEDGER_BYTES = 64 * 1024 * 1024;
const KEY = "known2026", OTHER = "other2026", ID = "doi:10.0000/synthetic-passage", OTHER_ID = "doi:10.0000/synthetic-other", HEADING = "Introduction";
const QUOTE = "Synthetic  passage text\nthat wraps across lines.";
const passage = (quote = QUOTE, id = "p-one") => ({ id, locator: "p. 3", quote, sha256: passageHash(quote) });
const manuscript = (key = KEY) => `## ${HEADING}\n\n<!-- point:claim-a -->\nA synthetic sentence [@${key}].\n\n## Methods\n\nAnother key [@${OTHER}].\n`;

function candidate(id: string, citekey: string): Candidate {
  const value: Candidate = { id, title: `Synthetic ${citekey}`, authors: ["Synthetic Author"], year: 2026, doi: id.slice(4), sources: ["fixture"], addedAt: "2030-01-01T00:00:00Z", status: "included", citekey,
    verify: { syntax: "ok", exists: "yes", match: "yes", checkedAt: "2030-01-01T00:00:00Z", via: "crossref" } };
  value.verify!.subject = verifySubject(value); return value;
}
async function study(question: string) {
  const dir = tempDir(); ops.init(dir, { question, autonomy: "auto" }, ctx); await ops.scope(dir, { question }, ctx); return dir;
}
async function fixture(text = manuscript()) {
  const dir = await study("Synthetic claim passages?");
  mkdirSync(join(dir, "paper")); const source = join(dir, "paper", "manuscript.md"); writeAtomic(source, text, MANUSCRIPT_BYTES);
  saveCandidates(dir, [candidate(ID, KEY), candidate(OTHER_ID, OTHER)]);
  await ops.card(dir, ID, { summary: "Synthetic summary.", passages: [passage()] }, ctx);
  return { dir, source, plan: join(dir, "paper", "plan.json") };
}
function plan(entries = [{ citekey: KEY, passageId: "p-one" }], v?: number) {
  return { ...(v === undefined ? {} : { v }), sections: [
    { id: "intro", heading: HEADING, cites: [KEY, OTHER], points: [{ id: "claim-a", claim: "A declared claim.", requires: [KEY], evidencePassages: entries }] },
    { id: "methods", heading: "Methods", cites: [OTHER] },
  ] };
}
const ledger = (dir: string) => readBytesBounded(join(dir, "ledger.jsonl"), LEDGER_BYTES);
const passageHits = (dir: string) => ops.paperCheck(dir).findings.filter(item => item.code === "unresolved-claim-passage");

test("AC2: lit card validates passage bounds and the normalized sha256, and cards without passages stay byte-identical", async () => {
  expect(passageHash(QUOTE)).toBe(passageHash("Synthetic passage text that wraps across lines."));
  expect(validateCard({ summary: "S.", passages: [passage()] }).passages).toEqual([passage()]);
  const { locator: _l, ...bare } = passage();
  expect(validateCard({ summary: "S.", passages: [bare] }).passages).toEqual([bare]);
  for (const [bad, message] of [
    [[{ ...passage(), sha256: "0".repeat(64) }], "does not match the whitespace-normalized"],
    [[{ ...passage(), sha256: "XYZ" }], "64 lowercase hex"],
    [[passage("too short")], "10..1000 characters"],
    [[passage("x".repeat(1001))], "10..1000 characters"],
    // Whitespace padding counts: the raw stored quote is bounded, not only its normalized hash input.
    [[passage(`${" ".repeat(600)}Synthetic padded quote.${"\n".repeat(600)}`)], "10..1000 characters"],
    [[passage(`a${" ".repeat(20)}b`)], "10..1000 characters"],
    [[passage(), passage()], "unique within the card"],
    [Array.from({ length: 21 }, (_, i) => passage(QUOTE, `p-${i}`)), "at most 20"],
    [[{ ...passage(), id: "Upper" }], "slug"],
    [[{ ...passage(), extra: 1 }], "unknown field"],
    [[{ ...passage(), locator: "a\nb" }], "single-line"],
  ] as const) expect(() => validateCard({ summary: "S.", passages: bad })).toThrow(message);
  expect(validateCard({ summary: "S.", passages: Array.from({ length: 20 }, (_, i) => passage("y".repeat(1000), `p-${i}`)) }).passages).toHaveLength(20);

  const dir = await study("Synthetic cards?"); saveCandidates(dir, [candidate(ID, KEY)]);
  await ops.card(dir, ID, { summary: "Synthetic summary.", claims: ["One."] }, ctx);
  expect(readBytesBounded(cardPath(dir, ID), 65_536).toString("utf8")).toBe(JSON.stringify({ id: ID, summary: "Synthetic summary.", claims: ["One."] }, null, 2) + "\n");
  const before = ledger(dir), beforeCard = readBytesBounded(cardPath(dir, ID), 65_536);
  await expect(ops.card(dir, ID, { summary: "S.", passages: [{ ...passage(), sha256: "0".repeat(64) }] }, ctx)).rejects.toThrow("sha256");
  expect(ledger(dir)).toEqual(before); expect(readBytesBounded(cardPath(dir, ID), 65_536)).toEqual(beforeCard);
  await ops.card(dir, ID, { summary: "S.", passages: [passage()] }, ctx, "Add synthetic passage");
  expect(readCard(dir, ID)?.passages).toEqual([passage()]);
  const schema = ARES_TOOLS.find(tool => tool.name === "ares_lit_card")!.inputSchema;
  expect(validArguments({ study: dir, id: ID, card: { summary: "S.", passages: [passage()] } }, schema)).toBe(true);
});

test("AC3: paper check passes for a study-owned verified card passage and emits its hash in plan v4 evidence", async () => {
  const f = await fixture();
  const stored = await ops.paperPlanSet(f.dir, plan(), ctx);
  expect(stored.v).toBe(4);
  const report = ops.paperCheck(f.dir);
  expect(report.findings).toEqual([]); expect(report.ok).toBe(true);
  expect(report.claimPassages).toEqual([{ pointId: "claim-a", citekey: KEY, passageId: "p-one", cardId: ID, sha256: passageHash(QUOTE) }]);
  await ops.paperBuild(f.dir, ctx);
  const evidence = readJsonFile(paperBuildPaths(f.dir).evidence, PAPER_EVIDENCE_BYTES) as { v: number; claimPassages: unknown };
  expect(paperEvidenceVersion(evidence)).toBe(4);
  expect(evidence.claimPassages).toEqual(report.claimPassages);
  expect(() => paperEvidenceVersion({ ...evidence, claimPassages: [{ pointId: "claim-a" }] })).toThrow("claim-passage");
});

test("AC3: missing, uncited, hash-mismatched and reused-only passages block with unresolved-claim-passage", async () => {
  const missing = await fixture();
  await ops.paperPlanSet(missing.dir, plan([{ citekey: KEY, passageId: "absent" }]), ctx);
  expect(passageHits(missing.dir)).toMatchObject([{ code: "unresolved-claim-passage", severity: "blocking", pointId: "claim-a", sectionId: "intro" }]);
  expect(passageHits(missing.dir)[0]!.message).toContain("no passage with that id");
  await expect(ops.paperBuild(missing.dir, ctx)).rejects.toThrow("unresolved-claim-passage");

  // OTHER is in the section scope but cited only in Methods, not in the intro section.
  const uncited = await fixture();
  await ops.card(uncited.dir, OTHER_ID, { summary: "Other.", passages: [passage()] }, ctx);
  await ops.paperPlanSet(uncited.dir, plan([{ citekey: OTHER, passageId: "p-one" }]), ctx);
  expect(passageHits(uncited.dir)[0]!.message).toContain("is not cited in section intro");

  const tampered = await fixture();
  await ops.paperPlanSet(tampered.dir, plan(), ctx);
  const card = JSON.parse(readBytesBounded(cardPath(tampered.dir, ID), 65_536).toString("utf8"));
  card.passages[0].quote = "A different synthetic quote.";
  writeAtomic(cardPath(tampered.dir, ID), JSON.stringify(card, null, 2) + "\n", 65_536);
  const hits = passageHits(tampered.dir);
  expect(hits).toHaveLength(1); expect(hits[0]!.message).toContain("record the card again");
  expect(ops.paperCheck(tampered.dir).ok).toBe(false);

  const reused = await fixture();
  await ops.paperPlanSet(reused.dir, plan(), ctx);
  const own = JSON.parse(readBytesBounded(cardPath(reused.dir, ID), 65_536).toString("utf8"));
  own.reused = { from: "vault", vault: "test-vault", note: "ref.md", at: "2030-01-01T00:00:00Z", provenance: { studySha256: "a".repeat(64), extractedAt: "2030-01-01T00:00:00Z", extractor: { kind: "person" } } };
  writeAtomic(cardPath(reused.dir, ID), JSON.stringify(own, null, 2) + "\n", 65_536);
  expect(passageHits(reused.dir)[0]!.message).toContain("reused cards never count as support");

  const nocard = await fixture();
  await expect(ops.paperPlanSet(nocard.dir, plan([{ citekey: OTHER, passageId: "p-one" }]), ctx)).resolves.toBeDefined();
  writeAtomic(nocard.source, manuscript(OTHER), MANUSCRIPT_BYTES);
  expect(passageHits(nocard.dir)[0]!.message).toContain("no extraction card");
});

test.each([
  ["excluded", "include it through ares lit screen"],
  ["unverified", "Run ares lit verify or remove the key with ares paper plan set"],
  ["ambiguous", "restore unique bibliography keys"],
  ["unassigned", "Run ares lit bib to check assigned keys, then update the section with ares paper plan set"],
] as const)("stored citation drift (%s) blocks current build and review with contextual findings", async (drift, nextStep) => {
  const f = await fixture(), raw = plan();
  await ops.paperPlanSet(f.dir, raw, ctx);
  const built = await ops.paperBuild(f.dir, ctx);
  for (const family of ["synthetic-a", "synthetic-b"]) {
    await ops.reviewAdd(f.dir, { v: 1, reviewer: { id: family, modelFamily: family }, buildSha256: built.evidenceSha256,
      checklist: { negativeResults: true, denominators: true, limitations: true, reproducibility: true }, findings: [] }, ctx);
  }
  await ops.gateDecide(f.dir, "review", "approve", undefined, ctx);
  expect(ops.gateList(f.dir).find(row => row.gate === "review")?.state).toBe("approved");

  const candidates = loadCandidates(f.dir), bound = candidates.find(row => row.id === ID)!;
  if (drift === "excluded") bound.status = "excluded";
  else if (drift === "unverified") bound.verify!.match = "no";
  else if (drift === "ambiguous") candidates.push(candidate("doi:10.0000/synthetic-duplicate-key", KEY));
  else delete bound.citekey;
  saveCandidates(f.dir, candidates);
  const before = ledger(f.dir), planBefore = readBytesBounded(f.plan, PAPER_PLAN_BYTES);

  const report = ops.paperCheck(f.dir);
  const context = { severity: "blocking", sectionId: "intro", pointId: "claim-a", citekey: KEY };
  expect(report.ok).toBe(false);
  expect(report.findings.filter(row => row.code === "ineligible-plan-citation")).toMatchObject([{ ...context, message: expect.stringContaining(nextStep) }]);
  expect(report.findings.filter(row => row.code === "unresolved-claim-passage")).toMatchObject([context]);
  expect(report.claimPassages).toBeUndefined();
  const cli = await run(["paper", "check", f.dir, "--json"], {}, ctx);
  expect(cli.code).toBe(1);
  expect(JSON.parse(cli.text)).toEqual(report);
  expect(await createAresMcp({}, ctx.http).handlers.ares_paper_check!({ study: f.dir })).toEqual(report);
  await expect(ops.paperPlanSet(f.dir, raw, ctx)).rejects.toThrow("paper plan:");
  await expect(ops.paperBuild(f.dir, ctx)).rejects.toThrow("ineligible-plan-citation");
  expect(ops.reviewShow(f.dir).ready).toBe(false);
  expect(ops.gateList(f.dir).find(row => row.gate === "review")?.state).toBe("none");
  expect(readBytesBounded(f.plan, PAPER_PLAN_BYTES)).toEqual(planBefore);
  expect(ledger(f.dir)).toEqual(before);
});

test("plan v4 validation: scope, version and uniqueness refuse before mutation; v1-v3 stay readable", async () => {
  const f = await fixture(), candidates = [candidate(ID, KEY), candidate(OTHER_ID, OTHER)];
  for (const v of [1, 2, 3]) {
    expect(() => validatePaperPlan(plan(undefined, v), candidates)).toThrow("cannot contain");
    expect(() => validatePaperPlan(plan([], v), candidates)).toThrow(v === 1 ? "cannot contain writing points" : "cannot contain evidencePassages");
  }
  expect(validatePaperPlan(plan([]), candidates).v).toBe(2);
  expect(validatePaperPlan(plan([], 4), candidates).v).toBe(4);
  expect(() => validatePaperPlan(plan([{ citekey: "unknown2026", passageId: "p-one" }]), candidates)).toThrow("section's citation keys");
  expect(() => validatePaperPlan(plan([{ citekey: KEY, passageId: "p-one" }, { citekey: KEY, passageId: "p-one" }]), candidates)).toThrow("unique within each point");
  expect(() => validatePaperPlan(plan([{ citekey: KEY, passageId: "Bad Id" }]), candidates)).toThrow("passageId");
  expect(() => validatePaperPlan({ v: 5, sections: [] }, candidates)).toThrow("unsupported plan version");
  const before = ledger(f.dir);
  await expect(ops.paperPlanSet(f.dir, plan(undefined, 3), ctx)).rejects.toThrow("paper plan:");
  expect(ledger(f.dir)).toEqual(before);
  const legacy = { v: 2, sections: [{ id: "intro", heading: HEADING, cites: [KEY, OTHER], points: [{ id: "claim-a", claim: "A declared claim.", requires: [KEY] }] }, { id: "methods", heading: "Methods", cites: [OTHER] }] };
  expect((await ops.paperPlanSet(f.dir, legacy, ctx)).v).toBe(2);
  const bytes = readBytesBounded(f.plan, PAPER_PLAN_BYTES);
  expect(ops.paperCheck(f.dir).claimPassages).toBeUndefined();
  expect(readBytesBounded(f.plan, PAPER_PLAN_BYTES)).toEqual(bytes);
  const schema = ARES_TOOLS.find(tool => tool.name === "ares_paper_plan_set")!.inputSchema;
  expect(validArguments({ study: f.dir, plan: plan(undefined, 4) }, schema)).toBe(true);
});

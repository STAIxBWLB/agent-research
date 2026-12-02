import { expect, test } from "bun:test";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { run } from "../src/cli.ts";
import * as ops from "../src/commands.ts";
import { saveCandidates, verifySubject, type Candidate } from "../src/lit/candidates.ts";
import { createAresMcp } from "../src/mcp-tools.ts";
import { exportBundle } from "../src/study-export.ts";
import { readLedger, readTextBounded, sha256 } from "../src/study.ts";
import { fakeHttp, tempDir } from "./helpers.ts";

const interview = { key: "ev:interview-alpha", sha256: sha256("Synthetic restricted transcript"), type: "interview", grade: "direct-interview", restricted: true };
const observation = { key: "ev:observation-beta", sha256: sha256("Synthetic public observation"), type: "observation", grade: "practitioner-experience", restricted: false };
function setup(mode = "survey") {
  const dir = tempDir(), ctx = { actor: { kind: "person" as const }, http: fakeHttp([]).http };
  ops.init(dir, { question: "Synthetic evidence", mode, autonomy: "auto" }, ctx);
  mkdirSync(join(dir, "paper"), { recursive: true });
  return { dir, ctx, draft: join(dir, "paper", "manuscript.md") };
}

test("survey paper plan and both citation checks accept registered evidence beside bibliography keys", async () => {
  const { dir, ctx, draft } = setup();
  const input = join(dir, "input.json");
  writeFileSync(input, JSON.stringify(interview));
  const added = await run(["evidence", "add", dir, "--file", input, "--json"], {}, { http: ctx.http });
  expect(JSON.parse(added.text)).toEqual(interview);
  const mcp = createAresMcp({}, ctx.http);
  await mcp.handlers.ares_evidence_add!({ study: dir, record: observation });
  expect(await mcp.handlers.ares_evidence_list!({ study: dir })).toEqual({ records: [interview, observation] });

  const reference: Candidate = {
    id: "doi:10.1234/example", doi: "10.1234/example", title: "Synthetic literature", authors: ["Synthetic Author"],
    year: 2024, sources: ["fixture"], addedAt: "2024-01-01T00:00:00Z", status: "included", citekey: "synthetic2024",
  };
  reference.verify = { syntax: "ok", exists: "yes", match: "yes", subject: verifySubject(reference), checkedAt: reference.addedAt };
  saveCandidates(dir, [reference]);
  await ops.paperPlanSet(dir, { sections: [
    { id: "methods", heading: "Methods", cites: [interview.key, observation.key, reference.citekey] },
    { id: "results", heading: "Results", cites: [interview.key] },
  ] }, ctx);

  const intro = "## Methods\n\nSee [@ev:interview-alpha; @synthetic2024], [@ev:interview-alpha] and [@ev:observation-beta].\n\n";
  writeFileSync(draft, intro + "## Results\n\nSee [@ev:interview-alpha].\n");
  const checked = ops.paperCheck(dir);
  expect(checked.ok).toBe(true);
  expect(checked.evidenceGradeMix).toEqual([
    { section: ["Methods"], counts: { "direct-interview": 1, "indirect-statement": 0, literature: 0, "practitioner-experience": 1 } },
    { section: ["Results"], counts: { "direct-interview": 1, "indirect-statement": 0, literature: 0, "practitioner-experience": 0 } },
  ]);
  const bib = await ops.bib(dir, ctx);
  expect(bib.entries).toBe(1);
  expect(readTextBounded(bib.path, 4096)).not.toContain(interview.key);
  expect((await run(["cite", "check", dir, draft, "--json"], {}, { http: ctx.http })).code).toBe(0);
  expect(await mcp.handlers.ares_cite_check!({ study: dir, draft })).toMatchObject({ ok: true });
  writeFileSync(draft, intro + "## Results\n\nSee [@ev:unregistered].\n");
  expect(ops.paperCheck(dir).findings).toEqual(expect.arrayContaining([expect.objectContaining({ code: "unknown-citation", message: expect.stringContaining("ares evidence add") })]));
  expect((await run(["cite", "check", dir, draft, "--json"], {}, { http: ctx.http })).code).toBe(1);
});

test("study export projects only survey keys and hashes without a paper build", async () => {
  const { dir, ctx } = setup();
  await ops.surveyEvidenceAdd(dir, interview, ctx);
  await ops.surveyEvidenceAdd(dir, observation, ctx);
  const bundle = join(tempDir(), "bundle");
  const exported = await exportBundle(dir, { bundle });
  const content = readTextBounded(join(bundle, "evidence.json"), 4096);
  expect(JSON.parse(content)).toEqual({ kind: "survey-evidence-only", surveyEvidence: [interview, observation].map(({key, sha256}) => ({key, sha256})) });
  expect(exported).toMatchObject({ files: { "evidence.json": sha256(content) } });
  const ledger = readTextBounded(join(bundle, "ledger.jsonl"), 4096);
  expect(ledger).toContain(interview.key);
  for (const prohibited of ["restricted", "transcript", "direct-interview", "practitioner-experience"]) {
    expect(content).not.toContain(prohibited);
    expect(ledger).not.toContain(prohibited);
  }
});

test("duplicate, unknown fields, experiment mode and linked registries refuse without committing", async () => {
  const { dir, ctx } = setup();
  await ops.surveyEvidenceAdd(dir, interview, ctx);
  const before = readLedger(dir);
  expect(before.at(-1)).toMatchObject({ actor: ctx.actor, type: "survey.evidence.added", data: { key: interview.key, sha256: interview.sha256 } });
  await expect(ops.surveyEvidenceAdd(dir, interview, ctx)).rejects.toThrow("already exists");
  await expect(ops.surveyEvidenceAdd(dir, { ...observation, path: "unwanted" }, ctx)).rejects.toThrow("invalid survey evidence record");
  expect(readLedger(dir)).toEqual(before);
  const exp = setup("experiment");
  await expect(ops.surveyEvidenceAdd(exp.dir, interview, exp.ctx)).rejects.toThrow("survey mode");

  const second = setup(), registry = join(second.dir, "paper", "survey-evidence.json");
  symlinkSync(join(dir, "paper", "survey-evidence.json"), registry);
  expect(() => ops.surveyEvidenceList(second.dir)).toThrow("linked or oversized");
  await expect(ops.surveyEvidenceAdd(second.dir, observation, second.ctx)).rejects.toThrow("linked or oversized");
  expect(readLedger(dir)).toEqual(before);
});

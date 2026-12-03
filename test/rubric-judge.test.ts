import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { run } from "../src/cli.ts";
import * as ops from "../src/commands.ts";
import { ARES_TOOLS, createAresMcp } from "../src/mcp-tools.ts";
import { validArguments } from "../src/mcp.ts";
import { readLedger, readTextBounded, writeAtomic } from "../src/study.ts";
import { fakeHttp, tempDir } from "./helpers.ts";

const ctx = { actor: { kind: "person" as const }, http: fakeHttp([]).http };
const flags = { LANG: "C.UTF-8" };
const check = { negativeResults: true, denominators: true, limitations: true, reproducibility: true };
const rubric = { v: 1 as const, criteria: [
  { id: "coverage", description: "Synthetic rubric description for coverage.", scale: "binary", blocking: true },
  { id: "clarity", description: "Synthetic rubric description for clarity.", scale: "ordinal-1-5", blocking: true },
] };
const rubricScores = [{ id: "coverage", score: true }, { id: "clarity", score: 3 }];
const subject = { kind: "dataset", sha256: "d".repeat(64) };
const file = (value: unknown) => {
  const path = join(tempDir(), "form.json");
  writeFileSync(path, JSON.stringify(value));
  return path;
};
const input = (value: unknown) => ({ ...ctx, readStdin: async () => JSON.stringify(value) });
const server = () => createAresMcp({}, ctx.http);
const review = (buildSha256: string, family: string) => ({
  v: 1, buildSha256, reviewer: { id: family, modelFamily: family }, checklist: check, findings: [],
});
function arevReceipt(host: string, profile: "paper" | "rubric", subjectHashes: unknown[], rubricScores?: unknown[]) {
  return {
    v: 1, packetId: "a".repeat(64), ledgerEntrySha256: "b".repeat(64), profile, subjectHashes,
    reviewer: { id: host, modelFamily: host, model: "synthetic-model", started: "run", sameFamilyFallback: false },
    attestation: { packetSha256: "c".repeat(64), host, model: "synthetic-model", started: "run" },
    findings: [], ...(rubricScores === undefined ? {} : { rubricScores }),
  };
}
async function setup() {
  const dir = tempDir();
  ops.init(dir, { question: "Synthetic grading?" }, ctx);
  mkdirSync(join(dir, "paper"), { recursive: true });
  writeFileSync(join(dir, "paper", "manuscript.md"), "A synthetic manuscript.\n");
  const build = await ops.paperBuild(dir, ctx);
  return { dir, buildSha256: build.evidenceSha256 };
}

test("rubric is bounded and receipted, with CLI and MCP parity and no mutation on refusal", async () => {
  const { dir } = await setup();
  const mcp = server();
  expect(ops.rubricShow(dir)).toEqual({ rubric: null, sha256: null });
  const output = await run(["rubric", "set", dir, "--file", "-", "--json"], flags, input(rubric));
  expect(output.code).toBe(0);
  const set = JSON.parse(output.text);
  expect(mcp.handlers.ares_rubric_show!({ study: dir })).toEqual({ rubric, sha256: set.sha256 });
  expect(await mcp.handlers.ares_rubric_set!({ study: dir, rubric })).toEqual({ ...set, changed: false });
  expect(JSON.parse((await run(["rubric", "show", dir, "--json"], flags, ctx)).text)).toEqual(ops.rubricShow(dir));
  const before = readLedger(dir);
  expect(before.at(-1)).toMatchObject({ type: "rubric.set", data: { sha256: set.sha256 } });
  for (const value of [
    { ...rubric, extra: "refuse" }, { ...rubric, criteria: [] }, { ...rubric, criteria: Array(21).fill(rubric.criteria[0]) },
    { ...rubric, criteria: [rubric.criteria[0], rubric.criteria[0]] },
    { ...rubric, criteria: [{ ...rubric.criteria[0], scale: "ordinal-1-9" }] },
  ]) await expect(ops.rubricSet(dir, value, ctx)).rejects.toThrow("rubric:");
  expect(readLedger(dir)).toEqual(before);
  writeAtomic(join(dir, "design", "rubric.json"), JSON.stringify(rubric), 65_536);
  expect(() => ops.rubricShow(dir)).toThrow("Restore the last committed regular rubric file");
});

test("legacy reviews remain usable and active scores bind review approval without changing the build", async () => {
  const { dir, buildSha256 } = await setup();
  await ops.reviewAdd(dir, review(buildSha256, "family-a"), ctx);
  await ops.reviewAdd(dir, review(buildSha256, "family-b"), ctx);
  await ops.gateDecide(dir, "review", "approve", undefined, ctx);
  const active = await ops.rubricSet(dir, rubric, ctx);
  expect(ops.gateList(dir).find(item => item.gate === "review")?.state).toBe("pending");
  const before = readLedger(dir);
  for (const scoreFields of [
    {},
    { rubricSha256: "0".repeat(64), rubricScores },
    { rubricSha256: active.sha256, rubricScores: [rubricScores[0]] },
    { rubricSha256: active.sha256, rubricScores: [{ id: "coverage", score: 1 }, rubricScores[1]] },
  ]) await expect(ops.reviewAdd(dir, { ...review(buildSha256, "family-c"), ...scoreFields }, ctx)).rejects.toThrow("rubric:");
  expect(readLedger(dir)).toEqual(before);
  expect(ops.reviewShow(dir)).toMatchObject({ buildSha256, ready: false, families: [] });
  await ops.reviewAdd(dir, { ...review(buildSha256, "family-a"), rubricSha256: active.sha256, rubricScores }, ctx);
  await ops.reviewAdd(dir, { ...review(buildSha256, "family-b"), rubricSha256: active.sha256, rubricScores: [
    { id: "coverage", score: true }, { id: "clarity", score: 2 },
  ] }, ctx);
  expect(ops.reviewShow(dir).unmet.map(row => row.code)).toContain("rubric-blocking");
});

test("strict review approval requires runner-recorded families and rejects inconsistent envelopes", async () => {
  const { dir, buildSha256 } = await setup();
  const hashes = [{ path: "paper/build/evidence.json", role: "evidence", sha256: buildSha256 }];
  const active = await ops.rubricSet(dir, rubric, ctx);
  const checklistFile = file({ checklist: check, rubricSha256: active.sha256, rubricScores });
  const mcp = server();
  const before = readLedger(dir);
  const broken = { ...arevReceipt("claude", "paper", hashes), attestation: { packetSha256: "c".repeat(64), host: "codex", model: "synthetic-model", started: "run" } };
  await expect(ops.reviewAddFromArev(dir, file(broken), { sidecar: checklistFile }, ctx)).rejects.toThrow("disagrees");
  await expect(ops.reviewAdd(dir, { ...review(buildSha256, "fake"), familyAttestation: "runner-recorded" }, ctx)).rejects.toThrow("familyAttestation");
  expect(readLedger(dir)).toEqual(before);

  for (const host of ["claude", "codex"]) {
    const row = await mcp.handlers.ares_review_add!({ study: dir, from: "arev", receiptFile: file(arevReceipt(host, "paper", hashes)), sidecar: checklistFile });
    expect(row).toMatchObject({ familyAttestation: "runner-recorded" });
  }
  expect(ops.reviewShow(dir)).toMatchObject({ ready: true, attestedFamilies: ["claude", "codex"], selfReportedFamilies: [] });
  const command = ["gate", "approve", dir, "review", "--require-attested-family", "--json"];
  expect((await run(command, flags, ctx)).code).toBe(0);
  await ops.reviewAdd(dir, { ...review(buildSha256, "independent"), rubricSha256: active.sha256, rubricScores }, ctx);
  const after = readLedger(dir);
  await expect(run(command, flags, ctx)).rejects.toThrow("attested-family");
  await expect(mcp.handlers.ares_gate!({ study: dir, action: "approve", gate: "review", requireAttestedFamily: true })).rejects.toThrow("attested-family");
  expect(ops.reviewShow(dir).selfReportedFamilies).toEqual(["independent"]);
  expect(readLedger(dir)).toEqual(after);
});

test("judge imports bind the exported rubric and artifacts, and bundles project only structured grades", async () => {
  const { dir, buildSha256 } = await setup();
  const { sha256: rubricSha256 } = await ops.rubricSet(dir, rubric, ctx);
  const judgment = { v: 1, subject, reviewer: { id: "private-judge-identity", modelFamily: "manual" }, rubricSha256, rubricScores };
  const mcp = server();
  expect(validArguments({ study: dir, judgment }, ARES_TOOLS.find(tool => tool.name === "ares_judge_record")!.inputSchema)).toBe(true);
  expect(JSON.parse((await run(["judge", "record", dir, "--file", "-", "--json"], flags, input(judgment))).text)).toMatchObject({
    familyAttestation: "self-reported", rubricSha256, rubricScores,
  });
  const hashes = [
    { path: "private-rubric.json", role: "contract", sha256: rubricSha256 },
    { path: "private-dataset.jsonl", role: "artifact", sha256: subject.sha256 },
  ];
  const imported = { v: 1, subject, arev: arevReceipt("codex", "rubric", hashes, rubricScores) };
  const before = readLedger(dir);
  await expect(ops.judgeRecord(dir, { ...imported, subject: { ...subject, sha256: "e".repeat(64) } }, ctx)).rejects.toThrow("artifact");
  const contrast = {
    basis: "blinded-judgment", baselineSha256: "e".repeat(64), armSha256: subject.sha256, outcome: "improved",
    presentations: [{ first: "baseline", verdict: "second" }, { first: "arm", verdict: "first" }],
  };
  await expect(ops.judgeRecord(dir, { ...judgment, contrast: { ...contrast, outcome: "regressed" } }, ctx)).rejects.toThrow("require outcome: improved");
  await expect(ops.judgeRecord(dir, { ...imported, contrast }, ctx)).rejects.toThrow("artifact");
  expect(readLedger(dir)).toEqual(before);
  expect(await mcp.handlers.ares_judge_record!({ study: dir, judgment: {
    ...imported, contrast, arev: arevReceipt("codex", "rubric", [...hashes, { path: "baseline.jsonl", role: "artifact", sha256: contrast.baselineSha256 }], rubricScores),
  } })).toMatchObject({ familyAttestation: "runner-recorded", rubricSha256, rubricScores, contrast });
  await ops.reviewAdd(dir, { ...review(buildSha256, "manual"), rubricSha256, rubricScores }, ctx);
  const bundle = join(tempDir(), "bundle");
  await ops.studyExport(dir, { bundle });
  const results = readTextBounded(join(bundle, "results.json"), 65_536);
  const reviews = readTextBounded(join(bundle, "reviews.jsonl"), 65_536);
  expect(JSON.parse(results).judgments).toEqual([
    { rubricSha256, rubricScores, modelFamily: "manual", familyAttestation: "self-reported" },
    { rubricSha256, rubricScores, modelFamily: "codex", familyAttestation: "runner-recorded" },
  ]);
  expect(JSON.parse(reviews)).toMatchObject({ familyAttestation: "self-reported", rubricSha256, rubricScores });
  expect(results + reviews).not.toMatch(/Synthetic rubric description|private-|synthetic-model|presentations|reviewerId|packetId/);
});

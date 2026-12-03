import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { run } from "../src/cli.ts";
import * as ops from "../src/commands.ts";
import { createAresMcp } from "../src/mcp-tools.ts";
import { readCurrentBuild } from "../src/paper/build.ts";
import { readLedger, readTextBounded } from "../src/study.ts";
import { fakeHttp, tempDir } from "./helpers.ts";

const ctx = { actor: { kind: "person" as const }, http: fakeHttp([]).http };
const checklist = { negativeResults: true, denominators: false, limitations: true, reproducibility: true };
const provenance = { packetId: "a".repeat(64), ledgerEntrySha256: "b".repeat(64) };
const finding = { id: "bugs:claim", pass: "bugs", severity: "important", disposition: "open", text: "> A synthetic finding.", kind: "unsupported-claim" };
const sidecar = { checklist, readback: { claims: ["The synthetic manuscript makes one claim."] }, findings: {
  "bugs:claim": { location: "point:result", kind: "other" },
  "bugs:clarity": { location: "Methods", kind: "clarity" },
} };
const receipt = (hash: string, findings = [finding]) => ({
  v: 1, ...provenance, profile: "paper", subjectHashes: [{ path: "paper/build/evidence.json", role: "evidence", sha256: hash }],
  reviewer: { id: "reviewer-a", modelFamily: "Synthetic-A", started: "manual", sameFamilyFallback: false }, findings,
});
async function setup() {
  const dir = tempDir();
  ops.init(dir, { question: "Synthetic review?" }, ctx);
  mkdirSync(join(dir, "paper"));
  writeFileSync(join(dir, "paper", "manuscript.md"), "A synthetic manuscript.\n");
  await ops.paperBuild(dir, ctx);
  return { dir, hash: readCurrentBuild(dir).evidenceSha256 };
}
function json(value: unknown) {
  const file = join(tempDir(), "input.json");
  writeFileSync(file, JSON.stringify(value));
  return file;
}

test("AC1 and AC3: arev maps the same review, retains provenance, and shares readiness with a hand-written second review", async () => {
  const { dir, hash } = await setup();
  const imported = await run(["review", "add", dir, "--from", "arev", json(receipt(hash, [
    finding, { ...finding, id: "bugs:clarity", severity: "nit", kind: "wording" },
  ])), "--sidecar", json(sidecar), "--json"], {});
  expect(imported.code).toBe(0);
  const { id, arev, familyAttestation, ...report } = JSON.parse(imported.text);
  const manual = { v: 1, reviewer: { id: "reviewer-a", modelFamily: "synthetic-a" }, buildSha256: hash, checklist,
    findings: [
      { id: "bugs-claim", kind: "unsupported-claim", location: "point:result", text: finding.text, blocking: true },
      { id: "bugs-clarity", kind: "clarity", location: "Methods", text: finding.text, blocking: false },
    ],
    readback: sidecar.readback,
  };
  expect(report).toEqual(manual);
  expect(arev).toEqual(provenance);
  expect(familyAttestation).toBe("self-reported");
  expect(readLedger(dir).at(-1)?.data).toEqual({ id, review: manual, familyAttestation: "self-reported", arev: provenance });
  expect(ops.reviewShow(dir).reviews[0]?.arev).toEqual(provenance);
  expect(ops.reviewShow(dir).unmet.map(item => item.code)).toContain("model-families");
  await ops.reviewAdd(dir, { ...manual, reviewer: { id: "reviewer-b", modelFamily: "synthetic-b" }, findings: [] }, ctx);
  expect(ops.reviewShow(dir).unmet.map(item => item.code).filter(code => !code.startsWith("accept:"))).toEqual(["blocking-findings"]);
  await ops.reviewResolve(dir, `${id}/bugs-claim`, "Synthetic resolution.", ctx);
  expect(ops.reviewShow(dir).unmet.filter(item => !item.code.startsWith("accept:"))).toEqual([]);
});

test("AC2: stale receipt exits 1 with both hashes and leaves the ledger unchanged", async () => {
  const { dir, hash } = await setup(), stale = "0".repeat(64), ledger = join(dir, "ledger.jsonl");
  const before = readTextBounded(ledger, 1024 * 1024);
  const proc = Bun.spawnSync([process.execPath, "bin/ares.js", "review", "add", dir, "--from", "arev", json(receipt(stale)), "--checklist", json(checklist), "--json"]);
  expect(proc.exitCode).toBe(1);
  expect(proc.stderr.toString()).toContain(stale);
  expect(proc.stderr.toString()).toContain(hash);
  expect(readTextBounded(ledger, 1024 * 1024)).toBe(before);
});

test("MCP intake supplies a checklist file and uses the same defaults and exclusivity as CLI", async () => {
  const { dir, hash } = await setup(), receiptFile = json(receipt(hash, [{ ...finding, severity: "advisory", kind: "wording" }]));
  const mcp = createAresMcp({}, ctx.http);
  const input = { study: dir, from: "arev", receiptFile, checklist: json(checklist) };
  const result = await mcp.handlers.ares_review_add!(input);
  expect(result).toMatchObject({ findings: [{ id: "bugs-claim", kind: "other", location: "manuscript", blocking: false }], arev: provenance });
  await expect(async () => mcp.handlers.ares_review_add!({ ...input, review: {} })).toThrow("choose either");
  await expect(run(["review", "add", dir, "--from", "arev", receiptFile, "--file", json({})], {})).rejects.toThrow("choose either");
});

test("closed receipts and sidecars refuse extra fields, missing evidence, and normalized id collisions", async () => {
  const { dir, hash } = await setup(), before = readLedger(dir);
  for (const [raw, message] of [
    [{ ...receipt(hash), subjectHashes: [] }, "exactly one evidence entry"],
    [{ ...receipt(hash), reviewer: { ...receipt(hash).reviewer, extra: true } }, "reviewer"],
    [receipt(hash, [{ ...finding, anchor: { path: "paper/manuscript.md", selectors: [{ kind: "lineRange", startLine: 1, endLine: 2, extra: true }] } } as typeof finding]), "anchor.selector"],
    [receipt(hash, [finding, { ...finding, id: "bugs-claim" }]), "ids collide"],
  ] as const) {
    await expect(ops.reviewAddFromArev(dir, json(raw), { checklist: json(checklist) }, ctx)).rejects.toThrow(message);
  }
  await expect(ops.reviewAddFromArev(dir, json(receipt(hash)), { sidecar: json({ checklist, extra: true }) }, ctx)).rejects.toThrow("sidecar");
  await expect(ops.reviewAddFromArev(dir, json(receipt(hash)), {}, ctx)).rejects.toThrow("checklist is required");
  expect(readLedger(dir)).toEqual(before);
});

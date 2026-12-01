import { expect, test } from "bun:test";
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import * as ops from "../src/commands.ts";
import { run } from "../src/cli.ts";
import { createAresMcp } from "../src/mcp-tools.ts";
import { attemptEligible, reconcileAttempts, runAttempt, showAttempt, type Attempt } from "../src/exp/attempts.ts";
import { setExecutor } from "../src/exp/executor.ts";
import { canonical } from "../src/exp/protocol.ts";
import { RUNNER_RECEIPT_DOMAIN, verifyAttemptReceipt, type AttemptReceiptV1 } from "../src/exp/runner-attestation.ts";
import { readLedger, readTextBounded, withLock } from "../src/study.ts";
import { actor, request, running, setup } from "./attempt-fixtures.ts";
import { fakeHttp, tempDir } from "./helpers.ts";

const hash = "1".repeat(64), metrics = "2".repeat(64);
const binding = { projectId: "synthetic-project", attemptId: "ra-0123456789ab", protocolHash: hash };
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const key = publicKey.export({ type: "spki", format: "der" }).toString("base64");
const registry = { synthetic: { publicKey: key, projects: [binding.projectId], revoked: false } };
const context = { runners: registry, projectId: binding.projectId,
  attempt: { id: binding.attemptId, projectId: binding.projectId, protocolHash: binding.protocolHash, codeCommit: request.commit } };
const base = { receiptId: "synthetic-receipt", runner: "synthetic", ...binding, codeCommit: request.commit };
const mount = { container: "evaluation", path: "/synthetic/task", readOnly: true, purpose: "evaluator-code" as const };
const containers = [{ id: "candidate", role: "candidate" as const }, { id: "evaluation", role: "evaluator" as const }];
const signed = (receipt: AttemptReceiptV1, domain = RUNNER_RECEIPT_DOMAIN) => sign(null, Buffer.from(domain + canonical(receipt)), privateKey).toString("base64");
const envelope = (receipt: AttemptReceiptV1) => JSON.stringify({ receipt, signature: signed(receipt) });

test("shipped runner sealing fixtures verify signatures independently of sealing evidence", () => {
  const positive = { ...base, containers, mounts: [mount] };
  expect(verifyAttemptReceipt(positive, signed(positive), context)).toMatchObject({ sealed: true, provenance: "runner-attested" });
  for (const patch of [
    { containers: containers.slice(0, 1) },
    { containers: [...containers, containers[0]!] },
    { mounts: [mount, { ...mount, container: "missing" }] },
    { mounts: [{ ...mount, readOnly: false }] },
    { mounts: [{ ...mount, container: "candidate" }] },
    { mounts: [{ ...mount, purpose: "other" as const }] },
  ]) {
    const receipt = { ...positive, ...patch };
    expect(verifyAttemptReceipt(receipt, signed(receipt), context).sealed).toBe(false);
  }
});

test("hub refusal order and signature cover every observation", () => {
  const receipt = { ...base, exitStatus: 0, outputs: [{ name: "synthetic", sha256: hash }], metricsFile: { name: "metrics.json", sha256: metrics }, imageDigest: `sha256:${hash}` };
  const signature = signed(receipt);
  expect(() => verifyAttemptReceipt(receipt, "bad", { ...context, runners: {} })).toThrow("receipt.runner: unknown runner");
  expect(() => verifyAttemptReceipt(receipt, "bad", { ...context, runners: { synthetic: { ...registry.synthetic, revoked: true } } })).toThrow("receipt.runner: revoked runner");
  expect(() => verifyAttemptReceipt({ ...receipt, projectId: "foreign" }, "bad", context)).toThrow("receipt.projectId: project is not allowed");
  expect(() => verifyAttemptReceipt(receipt, "bad", { ...context, attempt: undefined })).toThrow("receipt.attemptId: attempt or protocol identity mismatch");
  expect(() => verifyAttemptReceipt({ ...receipt, codeCommit: "0".repeat(40) }, "bad", context)).toThrow("receipt.codeCommit: protocol commit mismatch");
  expect(() => verifyAttemptReceipt(receipt, signature.trimEnd() + "\n", context)).toThrow("receipt.signature: invalid canonical base64");
  expect(() => verifyAttemptReceipt(receipt, signed(receipt, "other-domain"), context)).toThrow("receipt.signature: invalid signature");
  for (const patch of [{ exitStatus: 1 }, { outputs: [] }, { metricsFile: { ...receipt.metricsFile, sha256: hash } }, { imageDigest: `sha256:${metrics}` }]) {
    expect(() => verifyAttemptReceipt({ ...receipt, ...patch }, signature, context)).toThrow("receipt.signature: invalid signature");
  }
});

async function terminal(selection = false) {
  const { dir, fake } = await setup(undefined, "auto");
  const workdir = tempDir(), ctx = { ...fake.ctx, collectEvaluation: async (attempt: Attempt) => ({
    metrics: [{ name: "score", unit: "points", value: 7, provenance: "ares-observed" as const }],
    outputs: [{ path: join(attempt.paths.result, "metrics.json"), sha256: metrics, bytes: 11 }],
  }) };
  await withLock(dir, () => setExecutor(dir, { v: 1, kind: "local", workdir, requireAttestation: true }, actor));
  await ops.runnersSet(dir, { runners: registry }, { actor });
  if (selection) await ops.selection(dir, { v: 1, run: "main", metric: "score", baseline: { commit: request.commit }, minSeeds: 2, minDelta: 0 }, { actor });
  const attempt = await runAttempt(dir, { ...request, hubAttempt: binding }, ctx);
  const complete = async (stage: "candidate" | "evaluator") => {
    fake.clock.value += 1000;
    Object.assign(running(fake, stage), { running: false, finishedAt: new Date(fake.clock.value).toISOString() });
    await reconcileAttempts(dir, ctx);
  };
  await complete("candidate");
  await complete("evaluator");
  const current = showAttempt(dir, attempt.id);
  const candidate = current.stages.candidate!.containerId!, evaluator = current.stages.evaluator!.containerId!;
  const receipt: AttemptReceiptV1 = { ...base, containers: [{ id: candidate, role: "candidate" }, { id: evaluator, role: "evaluator" }],
    mounts: [{ ...mount, container: evaluator }], metricsFile: { name: "metrics.json", sha256: metrics }, exitStatus: 0 };
  const file = join(dirname(current.paths.snapshot), "runner-receipt.json");
  mkdirSync(dirname(file), { recursive: true });
  return { dir, ctx, current, receipt, file };
}

test("late receipt is gated, preserves metrics and status, and preserves verified eligibility across later files", async () => {
  const { dir, ctx, current, receipt, file } = await terminal();
  expect(current.status).toBe("succeeded");
  expect(current.attestationRefusal).toContain("receipt: missing");
  expect(attemptEligible(current)).toBe(false);
  writeFileSync(file, envelope(receipt));
  await reconcileAttempts(dir, ctx);
  expect(showAttempt(dir, current.id).attestationRefusal).toContain("runners gate is not approved");
  expect(ops.gateList(dir).find(gate => gate.gate === "runners")?.state).toBe("pending");
  expect(readLedger(dir).filter(event => event.type === "gate.approve" && event.data.gate === "runners")).toHaveLength(0);
  await ops.gateDecide(dir, "runners", "approve", undefined, { actor, http: fakeHttp([]).http });
  await reconcileAttempts(dir, ctx);
  const attested = showAttempt(dir, current.id);
  expect(attested.metrics).toEqual(current.metrics);
  expect(attested.sealing.verifiedBy).toBe("runner-attested");
  expect(attemptEligible(attested)).toBe(true);
  expect(ops.attemptShow(dir, current.id)).toMatchObject({ attestationKeyStatus: "active", eligible: true });
  const before = readLedger(dir);
  expect(await reconcileAttempts(dir, ctx)).toEqual([]);
  expect(readLedger(dir)).toEqual(before);
  const out = join(tempDir(), "bundle");
  await ops.studyExport(dir, { bundle: out });
  const row = JSON.parse(readTextBounded(join(out, "attempts.jsonl"), 1024 * 1024));
  expect(row.attestation).toEqual({ provenance: "runner-attested", sealed: true, keyHash: attested.attestation?.keyHash });
  const text = JSON.stringify(row);
  for (const raw of [key, signed(receipt), receipt.receiptId, mount.path]) expect(text).not.toContain(raw);
  for (const relay of [
    envelope(receipt) + "\n",
    JSON.stringify({ signature: signed(receipt), receipt: JSON.parse(canonical(receipt)) }, null, 2),
    "malformed",
    envelope({ ...receipt, receiptId: "different-receipt" }),
    envelope({ ...receipt, exitStatus: 1 }),
  ]) {
    writeFileSync(file, relay);
    expect(await reconcileAttempts(dir, ctx)).toEqual([]);
    const after = showAttempt(dir, current.id);
    expect(after).toEqual(attested);
    expect(attemptEligible(after)).toBe(true);
    expect(readLedger(dir)).toEqual(before);
  }
  await ops.runnersSet(dir, { runners: { synthetic: { ...registry.synthetic, revoked: true } } }, { actor });
  expect(ops.attemptShow(dir, current.id)).toMatchObject({ attestationKeyStatus: "revoked" });
});

test("signed container, metric and exit mismatches cannot make a terminal attempt eligible", async () => {
  const { dir, ctx, current, receipt, file } = await terminal();
  await ops.gateDecide(dir, "runners", "approve", undefined, { actor, http: fakeHttp([]).http });
  for (const [field, patch] of [
    ["containers", { containers }],
    ["metricsFile", { metricsFile: { name: "metrics.json", sha256: hash } }],
    ["exitStatus", { exitStatus: 1 }],
  ] as const) {
    writeFileSync(file, envelope({ ...receipt, ...patch }));
    await reconcileAttempts(dir, ctx);
    const refused = showAttempt(dir, current.id);
    expect(refused.status).toBe("succeeded");
    expect(refused.attestationRefusal).toBe(`receipt.${field}: does not match the ares-observed attempt`);
    expect(attemptEligible(refused)).toBe(false);
  }
});

test("selection retains denominators and includes a successful attempt only after its required receipt", async () => {
  const { dir, ctx, current, receipt, file } = await terminal(true);
  const before = ops.investigateShow(dir);
  expect(before.totals).toMatchObject({ attempts: 1, byStatus: { succeeded: 1 }, countedSuccesses: 0 });
  expect(before.excluded.find(row => row.id === current.id)?.reasons).toEqual(["attestation-required"]);
  await ops.gateDecide(dir, "runners", "approve", undefined, { actor, http: fakeHttp([]).http });
  writeFileSync(file, envelope(receipt));
  await reconcileAttempts(dir, ctx);
  expect(ops.investigateShow(dir).totals).toMatchObject({ attempts: 1, byStatus: { succeeded: 1 }, countedSuccesses: 1 });
});

test("CLI parses the three hub binding words and MCP registers the trust root", async () => {
  const { dir } = await setup();
  const mcp = createAresMcp({}, fakeHttp([]).http);
  const result = await mcp.handlers.ares_runners_set!({ study: dir, runners: registry });
  expect(result).toMatchObject({ gate: "runners", state: "pending" });
  const args = ["attempt", "run", dir, "--repo", "/synthetic", "--commit", request.commit, "--hub-attempt", binding.projectId, binding.attemptId];
  await expect(run(args, {})).rejects.toThrow("pass PROJECT ATTEMPT PROTOCOL_HASH");
  await expect(run([...args, "bad"], {})).rejects.toThrow("hubAttempt.protocolHash");
});

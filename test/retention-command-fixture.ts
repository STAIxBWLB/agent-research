import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { executorSet, init, protocol } from "../src/commands.ts";
import type { ProcessRequest, ProcessRunner } from "../src/exp/executor.ts";
import type { RetainedRef } from "../src/exp/retention.ts";
import { fakeHttp, tempDir } from "./helpers.ts";

const fingerprint = "a".repeat(64), refs: RetainedRef[] = [{ attemptId: "b".repeat(16), stage: "prepare", sha256: "c".repeat(64) }];
const base = { actor: { kind: "person" as const }, http: fakeHttp([]).http };
function transport() {
  const requests: Record<string, unknown>[] = [];
  let failure: string | undefined, malformed = false;
  const runner: ProcessRunner = async (request: ProcessRequest) => {
    if (!(request.stdin instanceof Uint8Array) && typeof request.stdin !== "string") throw new Error("synthetic request requires bounded JSON stdin");
    const raw = JSON.parse(typeof request.stdin === "string" ? request.stdin : new TextDecoder().decode(request.stdin)) as Record<string, unknown>;
    requests.push(raw);
    if (failure) return { exitCode: 1, stdout: JSON.stringify({error: failure}), stderr: "synthetic private diagnostic" };
    const response = raw.op === "inspect" ? { op: "inspect", entries: [], usedBytes: 0, reservedBytes: 0, capBytes: 1024 * 1024 * 1024 }
      : { op: "prune", fingerprint, pruned: raw.fingerprint === undefined ? 0 : malformed ? 0 : 1 };
    return { exitCode: 0, stdout: JSON.stringify(response), stderr: "" };
  };
  return { runner, requests, fail: (reason: string | undefined) => {failure = reason;}, malformed: () => {malformed = true;} };
}
async function study(autonomy = "auto", withProtocol = true, mode = "experiment") {
  const dir = tempDir(); init(dir, { question: "Synthetic retained evidence?", mode, autonomy }, base);
  await executorSet(dir, {v: 1, kind: "local", workdir: "/synthetic/executor"}, base);
  if (withProtocol) {
    mkdirSync(join(dir, "task", "evaluator"), {recursive: true});
    writeFileSync(join(dir, "task", "task.md"), "synthetic task");
    await protocol(dir, {v: 1, method: "synthetic", candidate: {image: `synthetic@sha256:${"d".repeat(64)}`, command: ["run"]}, evaluator: {image: `synthetic@sha256:${"e".repeat(64)}`, command: ["evaluate"]}, metrics: [{name: "score", unit: "points", direction: "max"}], seeds: [0], limits: {cpus: 1, memoryMb: 128, pidsLimit: 64, wallSeconds: 60, gpus: 0}, network: "none", budget: {maxAttempts: 2, maxWallHours: 1, maxGpuHours: 0}}, base);
  }
  return dir;
}

export { base, fingerprint, refs, study, transport };

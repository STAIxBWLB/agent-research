import { expect } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { init, gateDecide } from "../src/commands.ts";
import { type AttemptContext } from "../src/exp/attempts.ts";
import { setExecutor, type ProcessRequest, type ProcessResult, type ProcessRunner } from "../src/exp/executor.ts";
import { setProtocol, type Protocol } from "../src/exp/protocol.ts";
import { sha256, withLock } from "../src/study.ts";
import { fakeHttp, fakeTarSource, isTarRequest, tempDir } from "./helpers.ts";
import { metricLogTar, metricTar } from "./metric-fixtures.ts";

export const actor = { kind: "person" as const }, commitSha = "a".repeat(40), treeId = "b".repeat(40);
export function protocol(): Protocol {
  const image = `fixture@sha256:${"a".repeat(64)}`;
  return { v: 1, method: "synthetic", candidate: { image, command: ["/candidate"] }, evaluator: { image, command: ["/evaluator"] }, metrics: [{ name: "score", unit: "points", direction: "max" }], seeds: [1, 2, 3, 4, 5, 6], limits: { cpus: 1, memoryMb: 64, pidsLimit: 32, wallSeconds: 60, gpus: 0 }, network: "none", budget: { maxAttempts: 10, maxWallHours: 1, maxGpuHours: 0 } };
}
interface FakeContainer { id: string; args: string[]; running: boolean; exitCode: number; startedAt: string; finishedAt?: string }
export function runtime(dir: string) {
  const requests: ProcessRequest[] = [], containers = new Map<string, FakeContainer>();
  const clock = { value: Date.parse("2030-01-01T00:00:00Z") };
  let beforeHash: (() => Promise<void>) | undefined;
  let beforeResolve: (() => Promise<void>) | undefined, runFailure = false, runStderr = "synthetic error must stay private", runExit = 125, killStderr: string | undefined, daemonDown = false, lostStartResponse = false, versionFailure = false;
  let gpuProbe: ProcessResult | undefined;
  let inputHash = "a".repeat(64);
  let metricsPayload: string | null = '{"score":7}';
  let screenTree: { blob: string; path: string }[] = [], screenInputBlobs: string[] = [], screenPaths: string[] = [], screenLine = 1;
  const ok = (stdout = ""): ProcessResult => ({ exitCode: 0, stdout, stderr: "" });
  const value = (args: string[], flag: string) => args[args.indexOf(flag) + 1]!;
  const runner: ProcessRunner = async request => {
    expect(existsSync(join(dir, ".ares.lock"))).toBe(false); requests.push(request);
    const args = request.args;
    if (request.command === "python3") {
      if (args.includes("hashes")) return ok(JSON.stringify({ files: screenInputBlobs.length, bytes: 4, blobs: screenInputBlobs }));
      if (args.at(-1)!.startsWith("/")) {
        const hook = beforeHash; beforeHash = undefined; await hook?.();
        return ok(JSON.stringify({ sha256: inputHash, files: 2, bytes: 123 }));
      }
      return ok();
    }
    if (request.command === "git") {
      if (args.includes("cat-file")) { const hook = beforeResolve; beforeResolve = undefined; await hook?.(); return ok("commit"); }
      if (args.includes("--show-object-format")) return ok("sha1\n");
      if (args.includes("ls-tree")) return ok([...screenTree.map(entry => `100644 blob ${entry.blob}\t${entry.path}`), ""].join("\u0000"));
      if (args.includes("grep")) {
        if (!screenPaths.length) return { exitCode: 1, stdout: "", stderr: "" };
        return ok(args.includes("-l") ? screenPaths.map(path => `${commitSha}:${path}\u0000`).join("") : `${commitSha}:${screenPaths[0]}\u0000${screenLine}\u0000synthetic\n`);
      }
      if (args.includes("rev-parse")) return ok(treeId);
      if (args.includes("archive")) { await request.stdoutSink!(Buffer.from([0, 255, 1])); return ok(); }
    }
    if (isTarRequest(request)) {
      if (request.stdoutSink) await fakeTarSource(request, Buffer.from([0, 128, 2]));
      else for await (const _chunk of request.stdin as AsyncIterable<Uint8Array>) { /* consume without real extraction */ }
      return ok();
    }
    if (request.command === "sh" && args.some(arg => arg.includes("ARES_GPU_INVENTORY"))) return gpuProbe ?? ok(gpuProbeText());
    if (request.command === "sh") {
      if (request.stdoutSink) {
        const stage = args.join(" ").includes("candidate.stdout.log") ? "candidate" : "evaluator";
        await request.stdoutSink(metricLogTar(stage, `${stage} score=999\nGET https://api.example.test/private?query=sensitive\n{"body":"synthetic-response-body","API_KEY":"synthetic-key-value"}\n`));
      }
      return ok();
    }
    if (request.command === "id") return ok("1001");
    if (request.command === "docker") {
      if (daemonDown && ["ps", "inspect"].includes(args[0]!)) return { exitCode: 1, stdout: "", stderr: "synthetic daemon unavailable" };
      if (args[0] === "version") return versionFailure ? { exitCode: 1, stdout: "", stderr: "synthetic-sensitive-version-error" } : ok("29.1.3");
      if (args[0] === "image") return ok("sha256:synthetic");
      if (args[0] === "cp") {
        const entries = args[1]!.endsWith(":/result/.") ? (metricsPayload === null ? [] : [{ path: "metrics.json", data: metricsPayload }]) : [{ path: "candidate.txt", data: "candidate score=999" }];
        await request.stdoutSink!(metricTar(entries)); return ok();
      }
      if (args[0] === "run") {
        const name = value(args, "--name");
        if (runFailure || containers.has(name)) return { exitCode: runExit, stdout: "", stderr: runStderr };
        const container = { id: sha256(name + args.join("|")), args, running: true, exitCode: 0, startedAt: new Date(clock.value).toISOString() };
        containers.set(name, container);
        if (lostStartResponse) { lostStartResponse = false; throw new Error("synthetic dropped response"); }
        return ok(container.id);
      }
      if (args[0] === "kill") {
        if (killStderr !== undefined) return { exitCode: 1, stdout: "", stderr: killStderr };
        const target = args[1]!, found = containers.get(target) ?? [...containers.values()].find(c => c.id === target);
        if (!found) return { exitCode: 1, stdout: "", stderr: "missing" };
        found.running = false; found.exitCode = 137; found.finishedAt = new Date(clock.value).toISOString(); return ok();
      }
      if (args[0] === "inspect") {
        const found = containers.get(args.at(-1)!); if (!found) return { exitCode: 1, stdout: "", stderr: "missing" };
        const a = found.args, imageAt = a.findIndex(x => x.includes("@sha256:"));
        const mounts = a.flatMap((x, i) => x === "--mount" ? [a[i + 1]!] : []).map(text => {
          const parts = text.split(","); return { Type: "bind", Source: parts.find(x => x.startsWith("src="))!.slice(4), Destination: parts.find(x => x.startsWith("dst="))!.slice(4), RW: !parts.includes("readonly") };
        });
        const labels = Object.fromEntries(a.flatMap((x, i) => x === "--label" ? [a[i + 1]!] : []).map(x => { const index = x.indexOf("="); return [x.slice(0, index), x.slice(index + 1)]; }));
        const seed = a.flatMap((x, i) => x === "--env" ? [a[i + 1]!] : []).find(x => x.startsWith("ARES_SEED="));
        return ok(JSON.stringify([{ Id: found.id, State: { Running: found.running, ExitCode: found.exitCode, StartedAt: found.startedAt, ...(found.finishedAt ? { FinishedAt: found.finishedAt } : {}) }, Config: { Seed: seed, Image: a[imageAt], User: value(a, "--user"), Cmd: a.slice(imageAt + 1), Labels: labels }, HostConfig: { NetworkMode: "none", ReadonlyRootfs: true, CapDrop: ["ALL"], SecurityOpt: ["no-new-privileges"], Tmpfs: { "/tmp": "" }, Memory: Number.parseInt(value(a, "--memory")) * 1024 * 1024, PidsLimit: Number(value(a, "--pids-limit")), NanoCpus: Number(value(a, "--cpus")) * 1e9, DeviceRequests: a.includes("--gpus") ? value(a, "--gpus").includes("device=") ? [{ Count: 0, DeviceIDs: value(a, "--gpus").replaceAll('"', "").slice(7).split(","), Capabilities: [["gpu"]] }] : [{ Count: Number(value(a, "--gpus")), Capabilities: [["gpu"]] }] : [] }, Mounts: mounts }]));
      }
      if (args[0] === "ps") return ok([...containers.entries()].filter(([name]) => args.includes(`name=^/${name}$`)).map(([, c]) => c.id).join("\n"));
    }
    throw new Error(`unscripted synthetic process ${request.command}`);
  };
  const ctx: AttemptContext = { actor, runner, now: () => clock.value, collectEvaluation: async () => ({ metrics: [{ name: "score", unit: "points", value: 7, provenance: "ares-observed" }], outputs: [] }), collectStageEvidence: async (_attempt, stage) => {
    const log = { path: `/synthetic/${stage}.log`, sha256: sha256(""), bytes: 0, truncated: false };
    return { logs: { stdout: log, stderr: log }, outputs: [] };
  } };
  return { requests, containers, clock, ctx, gpuProbe: (result: ProcessResult) => { gpuProbe = result; }, beforeHash: (hook: () => Promise<void>) => { beforeHash = hook; }, inputHash: (hash: string) => { inputHash = hash; }, resolveHook: (hook: () => Promise<void>) => { beforeResolve = hook; }, failRun: (stderr?: string, exitCode = 125) => { runFailure = true; if (stderr !== undefined) runStderr = stderr; runExit = exitCode; }, failVersion: () => { versionFailure = true; }, daemonDown: () => { daemonDown = true; }, failKill: (stderr: string) => { killStderr = stderr; }, loseStartResponse: () => { lostStartResponse = true; }, setMetrics: (payload: string | null) => { metricsPayload = payload; }, screenTree: (entries: { blob: string; path: string }[]) => { screenTree = entries; }, screenInputBlobs: (blobs: string[]) => { screenInputBlobs = blobs; }, screenHits: (paths: string[], line = 1) => { screenPaths = paths; screenLine = line; } };
}
export async function setup(p = protocol(), autonomy = "gates", approved = true) {
  const dir = tempDir(); init(dir, { question: "Synthetic?", mode: "experiment", autonomy }, { actor });
  mkdirSync(join(dir, "task", "evaluator"), { recursive: true }); writeFileSync(join(dir, "task", "task.md"), "synthetic"); writeFileSync(join(dir, "task", "evaluator", "run"), "synthetic");
  await withLock(dir, () => { setProtocol(dir, p, actor); setExecutor(dir, { v: 1, kind: "local", workdir: "/private/synthetic-executor" }, actor); });
  if (approved) await gateDecide(dir, "design", "approve", undefined, { actor, http: fakeHttp([]).http });
  return { dir, fake: runtime(dir) };
}
export const request = { repo: "/synthetic/repo", commit: commitSha, detach: true };
export const running = (fake: ReturnType<typeof runtime>, stage: string) => [...fake.containers.entries()].find(([name]) => name.endsWith(`-${stage}`))![1];

export const GPU_A = "GPU-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", GPU_B = "GPU-bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
export function gpuProbeText(load = "0.50", memory = "8192") {
  return `ARES_GPU_INVENTORY\n0, ${GPU_A}, 4096\n1, ${GPU_B}, ${memory}\nARES_GPU_LOAD\n${load} 0.25 0.10 1/100 100\nARES_GPU_CPUS\n8\nARES_GPU_END\n`;
}
export function gpuProtocol(count = 2): Protocol {
  const p = protocol(); return { ...p, limits: { ...p.limits, gpus: count }, budget: { ...p.budget, maxGpuHours: 1 } };
}
export async function setupGpu(count = 2) {
  const f = await setup(gpuProtocol(count));
  await withLock(f.dir, () => setExecutor(f.dir, { v: 1, kind: "local", workdir: "/private/synthetic-executor", gpu: { devices: [1, 0], minFreeMemoryMb: 4096, maxLoadRatio: 0.8 } }, actor));
  return f;
}

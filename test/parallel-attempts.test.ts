import { expect, test } from "bun:test";
import { writeFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { run } from "../src/cli.ts";
import { createAresMcp } from "../src/mcp-tools.ts";
import { runPlan } from "../src/plan/controller.ts";
import { attemptRun, planSet, planControl } from "../src/commands.ts";
import { budgetUsage, cancelAttempt, CONTROL_STALE_MS, listAttempts, reconcileAttempts, runAttempt, showAttempt } from "../src/exp/attempts.ts";
import { setExecutor, validateExecutor } from "../src/exp/executor.ts";
import { readLedger, withLock } from "../src/study.ts";
import { actor, GPU_A, GPU_B, gpuProtocol, protocol, request, setup } from "./attempt-fixtures.ts";
import { deferred, fakeHttp } from "./helpers.ts";

const executor = { v: 1, kind: "local", workdir: "/private/synthetic-executor" } as const;

test("parallel attempts reserve slots before preparation and preserve duplicate identity", async () => {
  const { dir, fake } = await setup();
  await withLock(dir, () => setExecutor(dir, { ...executor, maxConcurrentAttempts: 2 }, actor));
  const entered = deferred(), release = deferred();
  let held = false;
  const ctx = { ...fake.ctx, runner: async (req: Parameters<NonNullable<typeof fake.ctx.runner>>[0]) => {
    if (!held && req.command === "docker" && req.args[0] === "version") {
      held = true; entered.resolve(); await release.promise;
    }
    return fake.ctx.runner!(req);
  } };
  const first = runAttempt(dir, request, ctx);
  try {
    await entered.promise;
    const duplicate = await runAttempt(dir, request, ctx);
    expect(duplicate.status).toBe("running");
    const second = await runAttempt(dir, { ...request, seed: 2 }, ctx);
    expect(second.status).toBe("running");
    expect(second.paths.snapshot).not.toBe(duplicate.paths.snapshot);
    await expect(runAttempt(dir, { ...request, seed: 3 }, ctx)).rejects.toThrow("all 2 study slots");
    expect(readLedger(dir).filter(event => event.type === "attempt.started")).toHaveLength(2);
    expect((await reconcileAttempts(dir, ctx))).toEqual([]);
  } finally { release.resolve(); }
  expect((await first).status).toBe("running");
  expect(fake.containers.size).toBe(2);
});

test("wall and GPU holds reject excess requests and settle after cancellation", async () => {
  for (const dimension of ["maxWallHours", "maxGpuHours"] as const) {
    const p = dimension === "maxWallHours" ? protocol() : gpuProtocol(1);
    p.budget[dimension] = 90 / 3600;
    const { dir, fake } = await setup(p);
    await withLock(dir, () => setExecutor(dir, { ...executor, maxConcurrentAttempts: 2, gpu: { devices: [0, 1], minFreeMemoryMb: 2048, maxLoadRatio: 1 } }, actor));
    const first = await runAttempt(dir, request, fake.ctx);
    await expect(runAttempt(dir, { ...request, seed: 2 }, fake.ctx)).rejects.toThrow(dimension);
    expect(listAttempts(dir).attempts).toHaveLength(1);
    fake.clock.value += 10_000;
    const cancelled = await cancelAttempt(dir, first.id, undefined, fake.ctx);
    expect(cancelled.status).toBe("cancelled");
    expect(budgetUsage([cancelled])).toEqual({ attempts: 1, wallHours: 10 / 3600, gpuHours: p.limits.gpus * 10 / 3600 });
    expect((await runAttempt(dir, { ...request, seed: 2 }, fake.ctx)).status).toBe("running");
    expect(listAttempts(dir).attempts).toHaveLength(2);
  }
});

test("concurrent GPU probes yield disjoint UUIDs and an exhausted lease defers without a record", async () => {
  for (const env of [{}, { DOT_REMOTE_GPUS: [GPU_A, GPU_B].join(",") }]) {
    const { dir, fake } = await setup(gpuProtocol(1));
    await withLock(dir, () => setExecutor(dir, { ...executor, maxConcurrentAttempts: 3, gpu: { devices: [0, 1], minFreeMemoryMb: 2048, maxLoadRatio: 1 } }, actor));
    const ctx = { ...fake.ctx, env };
    const attempts = await Promise.all([runAttempt(dir, request, ctx), runAttempt(dir, { ...request, seed: 2 }, ctx)]);
    expect(attempts.map(a => a.status)).toEqual(["running", "running"]);
    expect(attempts.flatMap(a => a.gpuDevices ?? []).sort()).toEqual([GPU_A, GPU_B]);
    const count = fake.containers.size;
    expect(await attemptRun(dir, { ...request, seed: 3 }, { ...ctx, http: fakeHttp([]).http })).toMatchObject({ status: "deferred", reason: "devices", exitCode: 75 });
    expect(fake.containers.size).toBe(count);
    expect(listAttempts(dir).attempts).toHaveLength(2);
  }
});

test("executor cap is optional and accepts only integers 1 through 4", () => {
  expect(validateExecutor(executor)).toEqual(executor);
  for (const maxConcurrentAttempts of [1, 2, 3, 4]) expect(validateExecutor({ ...executor, maxConcurrentAttempts }).maxConcurrentAttempts).toBe(maxConcurrentAttempts);
  for (const maxConcurrentAttempts of [0, 5, 1.5, "2", null]) expect(() => validateExecutor({ ...executor, maxConcurrentAttempts })).toThrow("maxConcurrentAttempts");
});

test("a detached evaluator that finished before its deadline succeeds at late reconcile and settles observed usage", async () => {
  const { dir, fake } = await setup(gpuProtocol(1));
  await withLock(dir, () => setExecutor(dir, { ...executor, maxConcurrentAttempts: 2, gpu: { devices: [0], minFreeMemoryMb: 1, maxLoadRatio: 1 } }, actor));
  const started = await runAttempt(dir, request, { ...fake.ctx, env: {} });
  const start = fake.clock.value;
  const candidate = fake.containers.get(started.stages.candidate!.containerName!)!;
  fake.clock.value += 10_000;
  Object.assign(candidate, { running: false, finishedAt: new Date(fake.clock.value).toISOString() });
  await reconcileAttempts(dir, fake.ctx);
  const evaluator = [...fake.containers.values()].find(value => value !== candidate)!;
  Object.assign(evaluator, { running: false, finishedAt: new Date(start + 21_000).toISOString() });
  fake.clock.value = start + 141_000;
  await reconcileAttempts(dir, fake.ctx);
  const finished = showAttempt(dir, started.id);
  expect(finished.status).toBe("succeeded");
  expect(finished.metrics).toHaveLength(1);
  expect(budgetUsage([finished])).toEqual({ attempts: 1, wallHours: 21 / 3600, gpuHours: 10 / 3600 + 11 / 3600 });
});

test("late candidate reconciliation expires the evaluator launch with a wall-clock reason", async () => {
  const { dir, fake } = await setup();
  await withLock(dir, () => setExecutor(dir, { ...executor, maxConcurrentAttempts: 2 }, actor));
  const started = await runAttempt(dir, request, fake.ctx);
  const candidate = fake.containers.get(started.stages.candidate!.containerName!)!;
  Object.assign(candidate, { running: false, finishedAt: new Date(fake.clock.value + 10_000).toISOString() });
  fake.clock.value += 141_000;
  await reconcileAttempts(dir, fake.ctx);
  const finished = showAttempt(dir, started.id);
  expect(finished).toMatchObject({ status: "failed", reason: "wall-clock", error: expect.stringContaining("before the stage could launch") });
  expect(budgetUsage([finished]).wallHours).toBe(10 / 3600);
  expect(fake.containers.size).toBe(1);
});

test("a missing start receipt retains the GPU and is recovered without a duplicate launch", async () => {
  const { dir, fake } = await setup(gpuProtocol(1));
  await withLock(dir, () => setExecutor(dir, { ...executor, maxConcurrentAttempts: 2, gpu: { devices: [0], minFreeMemoryMb: 1, maxLoadRatio: 1 } }, actor));
  const held = deferred();
  let lock: Promise<void> | undefined;
  const ctx = { ...fake.ctx, env: {}, runner: async (req: Parameters<NonNullable<typeof fake.ctx.runner>>[0]) => {
    const response = await fake.ctx.runner!(req);
    if (!lock && req.command === "docker" && req.args[0] === "inspect") lock = withLock(dir, () => held.promise);
    return response;
  } };
  try { await expect(runAttempt(dir, request, ctx)).rejects.toThrow("start receipt"); }
  finally { held.resolve(); await lock; }
  const [first] = listAttempts(dir).attempts;
  expect(first?.status).toBe("running");
  expect(fake.containers.size).toBe(1);
  expect(await attemptRun(dir, { ...request, seed: 2 }, { ...ctx, http: fakeHttp([]).http })).toMatchObject({ status: "deferred", reason: "devices" });
  expect(fake.containers.size).toBe(1);
  fake.clock.value += CONTROL_STALE_MS + 1;
  await reconcileAttempts(dir, ctx);
  expect(showAttempt(dir, first!.id).stages.candidate?.containerId).toBeDefined();
  expect(fake.containers.size).toBe(1);
});

test("a broken sibling does not prevent progress and loss keeps its budget charge through observation", async () => {
  const p = protocol();
  p.budget.maxWallHours = 130 / 3600;
  const { dir, fake } = await setup(p);
  await withLock(dir, () => setExecutor(dir, { ...executor, maxConcurrentAttempts: 2 }, actor));
  const first = await runAttempt(dir, request, fake.ctx);
  const second = await runAttempt(dir, { ...request, seed: 2 }, fake.ctx);
  const name = first.stages.candidate!.containerName!;
  const other = fake.containers.get(second.stages.candidate!.containerName!)!;
  fake.clock.value += 10_000;
  Object.assign(other, { running: false, finishedAt: new Date(fake.clock.value).toISOString() });
  await reconcileAttempts(dir, { ...fake.ctx, runner: req => req.args[0] === "inspect" && req.args.at(-1) === name
    ? Promise.resolve({ exitCode: 2, stdout: "", stderr: "synthetic" })
    : fake.ctx.runner!(req) });
  expect(showAttempt(dir, first.id)).toMatchObject({ status: "running", error: expect.stringContaining("reconcile") });
  const advanced = showAttempt(dir, second.id);
  expect(advanced.stage).toBe("evaluator");
  const evaluator = fake.containers.get(advanced.stages.evaluator!.containerName!)!;
  Object.assign(evaluator, { running: false, finishedAt: new Date(fake.clock.value + 10_000).toISOString() });
  fake.containers.delete(name);
  fake.clock.value += 120_000;
  await reconcileAttempts(dir, fake.ctx);
  const lost = showAttempt(dir, first.id);
  expect(lost.status).toBe("unknown");
  expect(budgetUsage([lost])).toEqual({ attempts: 1, wallHours: 60 / 3600, gpuHours: 0 });
  await expect(runAttempt(dir, { ...request, seed: 3 }, fake.ctx)).rejects.toThrow("maxWallHours");
});

test("a prepared stage waits safely on a busy controller and resumes without a fresh attempt", async () => {
  const { dir, fake } = await setup();
  await withLock(dir, () => setExecutor(dir, { ...executor, maxConcurrentAttempts: 2 }, actor));
  const lock = join(dir, ".ares.control.lock");
  writeFileSync(lock, "synthetic owner");
  let attempt;
  try { attempt = await runAttempt(dir, request, fake.ctx); }
  finally { unlinkSync(lock); }
  expect(attempt.stages.candidate?.launchPending).toBe(true);
  expect(attempt.error).toContain("ares attempt reconcile");
  expect(fake.containers.size).toBe(0);
  await reconcileAttempts(dir, fake.ctx);
  expect(showAttempt(dir, attempt.id).stages.candidate?.containerId).toBeDefined();
  expect(fake.containers.size).toBe(1);
  expect(listAttempts(dir).attempts).toHaveLength(1);
});

test("CLI and MCP store the same max-concurrent, and the plan cap isolates malformed settings", async () => {
  for (const malformed of [false, true]) {
    const { dir, fake } = await setup();
    const env = { HOME: dir, AGENTHUB_HOME: join(dir, "synthetic-home") };
    const ctx = { ...fake.ctx, http: fakeHttp([]).http };
    const cli = await run(["executor", "set", dir, "--kind", "local", "--workdir", executor.workdir, "--max-concurrent", "2", "--json"], env, ctx);
    const mcp = createAresMcp(env, ctx.http, ctx);
    expect(await mcp.handlers.ares_executor_set!({ study: dir, kind: "local", workdir: executor.workdir, maxConcurrentAttempts: 2 })).toEqual(JSON.parse(cli.text));
    const nodes = ["a", "b", "c"].map(id => ({ id, kind: "step", command: "attempt.run", args: { repo: request.repo, commit: request.commit } }));
    await planSet(dir, { v: 1, nodes, edges: [] }, ctx);
    if (malformed) writeFileSync(join(dir, "executor.json"), "{");
    const stop = new AbortController(), executed: string[] = [];
    let resumed = false;
    const result = await runPlan(dir, { parallel: 3 }, {
      actor, signal: stop.signal, prepare: async () => ({}),
      execute: async node => { executed.push(node.id); return { status: "dispatched" }; },
      reconcile: async () => ({ status: "dispatched" }),
      sleep: async () => {
        if (resumed) stop.abort();
        else { resumed = true; await planControl(dir, { action: "resume", commandId: "resume", expectedRevision: 1 }, ctx); }
        await Bun.sleep(1);
      },
    });
    expect(executed).toHaveLength(malformed ? 0 : 2);
    expect(result.nodes.map(node => node.status).sort()).toEqual(malformed ? ["failed", "failed", "failed"] : ["dispatched", "dispatched", "ready"]);
  }
});

test("default cap retains a verified running container when the start receipt is fenced out", async () => {
  for (const rejection of ["study-lock", "recovered-study-lock", "control-token"] as const) {
    const recoverStart = rejection === "recovered-study-lock";
    const { dir, fake } = await setup();
    if (recoverStart) fake.loseStartResponse();
    const held = deferred();
    let lock: Promise<void> | undefined;
    const controlPath = join(dir, ".ares.control.lock");
    const ctx = { ...fake.ctx, runner: async (req: Parameters<NonNullable<typeof fake.ctx.runner>>[0]) => {
      const result = await fake.ctx.runner!(req);
      const trigger = recoverStart ? req.command === "sh" && req.args.join(" ").includes("docker kill")
        : req.command === "docker" && req.args[0] === "inspect";
      if (trigger && rejection === "control-token") writeFileSync(controlPath, "replacement-token");
      else if (!lock && trigger) lock = withLock(dir, () => held.promise);
      return result;
    } };
    try { await expect(runAttempt(dir, request, ctx)).rejects.toThrow("run ares attempt reconcile <dir> after the launch claim expires"); }
    finally {
      held.resolve();
      await lock;
      if (rejection === "control-token") unlinkSync(controlPath);
    }
    const [attempt] = listAttempts(dir).attempts;
    expect(attempt).toMatchObject({ status: "running" });
    expect([...fake.containers.values()].map(container => container.running)).toEqual([true]);
    expect(fake.requests.some(req => req.command === "docker" && req.args[0] === "kill")).toBe(false);
    expect(readLedger(dir).some(event => event.type === "attempt.failed")).toBe(false);
  }
});

test("cancelling an absent GPU container charges through cancellation without an exit receipt", async () => {
  const { dir, fake } = await setup(gpuProtocol(1));
  await withLock(dir, () => setExecutor(dir, { ...executor, maxConcurrentAttempts: 2, gpu: { devices: [0], minFreeMemoryMb: 1, maxLoadRatio: 1 } }, actor));
  const attempt = await runAttempt(dir, request, { ...fake.ctx, env: {} });
  fake.containers.delete(attempt.stages.candidate!.containerName!);
  fake.clock.value += 25_000;
  const cancelled = await cancelAttempt(dir, attempt.id, undefined, fake.ctx);
  expect(cancelled.status).toBe("cancelled");
  expect(cancelled.stages.candidate?.containerId).toBeDefined();
  expect(cancelled.stages.candidate?.exitCode).toBeUndefined();
  expect(budgetUsage([cancelled])).toEqual({ attempts: 1, wallHours: 25 / 3600, gpuHours: 25 / 3600 });
});

test("late loss of a GPU evaluator charges through loss observation up to the reservation ceiling", async () => {
  const { dir, fake } = await setup(gpuProtocol(1));
  await withLock(dir, () => setExecutor(dir, { ...executor, maxConcurrentAttempts: 2, gpu: { devices: [0], minFreeMemoryMb: 1, maxLoadRatio: 1 } }, actor));
  const attempt = await runAttempt(dir, request, { ...fake.ctx, env: {} });
  const candidate = fake.containers.get(attempt.stages.candidate!.containerName!)!;
  fake.clock.value += 10_000;
  Object.assign(candidate, { running: false, finishedAt: new Date(fake.clock.value).toISOString() });
  await reconcileAttempts(dir, fake.ctx);
  const advanced = showAttempt(dir, attempt.id);
  fake.containers.delete(advanced.stages.evaluator!.containerName!);
  fake.clock.value += 86_400_000;
  await reconcileAttempts(dir, fake.ctx);
  const lost = showAttempt(dir, attempt.id);
  expect(lost.status).toBe("unknown");
  expect(budgetUsage([lost])).toEqual({ attempts: 1, wallHours: 60 / 3600, gpuHours: 60 / 3600 });
});

test("observed parallel overruns settle at the wall and GPU reservation ceilings", async () => {
  const { dir, fake } = await setup(gpuProtocol(1));
  await withLock(dir, () => setExecutor(dir, { ...executor, maxConcurrentAttempts: 2, gpu: { devices: [0], minFreeMemoryMb: 1, maxLoadRatio: 1 } }, actor));
  const attempt = await runAttempt(dir, request, { ...fake.ctx, env: {} });
  const candidate = fake.containers.get(attempt.stages.candidate!.containerName!)!;
  fake.clock.value += 90_000;
  Object.assign(candidate, { running: false, finishedAt: new Date(fake.clock.value).toISOString() });
  await reconcileAttempts(dir, fake.ctx);
  const failed = showAttempt(dir, attempt.id);
  expect(failed).toMatchObject({ status: "failed", reason: "wall-clock" });
  expect(budgetUsage([failed])).toEqual({ attempts: 1, wallHours: 60 / 3600, gpuHours: 60 / 3600 });
});

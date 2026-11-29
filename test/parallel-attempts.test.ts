import { expect, test } from "bun:test";
import { attemptRun } from "../src/commands.ts";
import { cancelAttempt, listAttempts, reconcileAttempts, runAttempt } from "../src/exp/attempts.ts";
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
    expect((await cancelAttempt(dir, first.id, undefined, fake.ctx)).status).toBe("cancelled");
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

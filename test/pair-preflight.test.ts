import { expect, spyOn, test } from "bun:test";
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as ops from "../src/commands.ts";
import * as attemptStore from "../src/exp/attempts.ts";
import type { Attempt, AttemptStatus } from "../src/exp/attempts.ts";
import { inputs } from "../src/exp/investigate.ts";
import { PAIR_ROWS, auditPairs, pairPreflight, validatePairManifest, type PairPreflight } from "../src/exp/pair-preflight.ts";
import { designBinding, protocolHash, readProtocol } from "../src/exp/protocol.ts";
import { appendEvent, openStudy } from "../src/study.ts";
import { fakeHttp, tempDir } from "./helpers.ts";

const actor = { kind: "person" as const }, ctx = { actor, http: fakeHttp([]).http };
const BASE = "a".repeat(40), LEFT = "b".repeat(40), RIGHT = "c".repeat(40), STRAY = "d".repeat(40);
const protocol = {
  v: 1, method: "synthetic", candidate: { image: `fixture@sha256:${"a".repeat(64)}`, command: ["candidate"] }, evaluator: { image: `fixture@sha256:${"b".repeat(64)}`, command: ["evaluator"] },
  metrics: [{ name: "score", unit: "points", direction: "max" }, { name: "tokens", unit: "tokens", direction: "min" }], seeds: [1, 2, 3],
  limits: { cpus: 1, memoryMb: 64, pidsLimit: 32, wallSeconds: 7200, gpus: 0 }, network: "none", budget: { maxAttempts: 100, maxWallHours: 100, maxGpuHours: 0 },
};
const costRule = { v: 2, run: "investigate", metric: "score", baseline: { commit: BASE }, minSeeds: 2, minDelta: 1, cost: { metric: "tokens", free: 1, perUnit: 1 } };
const plainRule = { v: 1, run: "investigate", metric: "score", baseline: { commit: BASE }, minSeeds: 2, minDelta: 1 };

async function setup(rule: object = costRule) {
  const dir = tempDir(); ops.init(dir, { question: "synthetic", mode: "experiment" }, ctx);
  mkdirSync(join(dir, "task", "evaluator"), { recursive: true });
  writeFileSync(join(dir, "task", "task.md"), "synthetic"); writeFileSync(join(dir, "task", "evaluator", "run"), "synthetic");
  await ops.protocol(dir, protocol, ctx); await ops.selection(dir, rule, ctx); return dir;
}
interface Options { status?: AttemptStatus; score?: number | null; tokens?: number | null; retryOf?: string; startHour?: number; hours?: number | null; host?: string; hash?: string; attested?: false; sealed?: false }
let serial = 0;
const hour = (value: number) => new Date(Date.UTC(2030, 0, 1) + value * 3_600_000).toISOString();
function attempt(dir: string, commit: string, seed: number, options: Options = {}): string {
  const id = (++serial).toString(16).padStart(16, "0"), p = readProtocol(dir)!, start = options.startHour ?? 0, hours = options.hours === undefined ? 1 : options.hours;
  const score = options.score === undefined ? (commit === BASE ? 10 : 20) : options.score, tokens = options.tokens === undefined ? 100 : options.tokens;
  const metric = (name: string, value: number | null) => value === null ? [] : [{ name, unit: name === "score" ? "points" : name, value, provenance: "ares-observed" }];
  const record = {
    v: 1, id, studyId: openStudy(dir).study.id, run: "investigate", protocolHash: options.hash ?? protocolHash(p), ...(options.sealed === false ? {} : { sealBinding: designBinding(dir) }), commit, seed, label: "", ...(options.retryOf ? { retryOf: options.retryOf } : {}),
    status: options.status ?? "succeeded", stage: "evaluator", stages: {}, protocol: p,
    executor: { v: 1, kind: "ssh", host: options.host ?? "synthetic-one", workdir: "/synthetic", ...(options.attested === false ? { requireAttestation: true } : {}) },
    startedAt: hour(start), ...(hours === null ? {} : { endedAt: hour(start + hours) }), metrics: [...metric("score", score), ...metric("tokens", tokens)], outputs: [],
  };
  const folder = join(dir, "runs", "investigate", "attempts"); mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, `${id}.json`), JSON.stringify(record));
  appendEvent(dir, actor, "attempt.started", { id, run: "investigate", commit, seed, treeId: "d".repeat(40) });
  return id;
}
const manifest = (dir: string, arms = [["base", BASE], ["left", LEFT]], seeds = [1, 2]) => ({
  v: 1, protocolHash: protocolHash(readProtocol(dir)!), sealBinding: designBinding(dir)!,
  arms: arms.map(([id, commit]) => ({ id, commit })), cases: seeds.map(seed => ({ id: `case-${seed}`, seed })),
});
/** Two complete cases, except where a test records case 2 of the left arm itself. */
function complete(dir: string, last: false | Options = {}): void {
  for (const seed of [1, 2]) { attempt(dir, BASE, seed); if (seed === 1 || last !== false) attempt(dir, LEFT, seed, seed === 2 && last ? last : {}); }
}
/** Every excluded attempt with its reasons, for comparison with investigate. */
const exclusionsOf = (report: PairPreflight) => Object.fromEntries([...report.rows.flatMap(entry => entry.attempts), ...report.unplanned].filter(entry => entry.excluded.length).map(entry => [entry.id, entry.excluded]));
const investigated = (dir: string) => Object.fromEntries(ops.investigateShow(dir).excluded.map(entry => [entry.id, entry.reasons]));
const row = (report: PairPreflight, arm: string, seed: number) => report.rows.find(entry => entry.arm === arm && entry.case === `case-${seed}`)!;
function files(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" }).sort().map(file => {
    const stat = statSync(join(dir, file)); return stat.isFile() ? `${file} ${stat.mtimeMs} ${readFileSync(join(dir, file), "base64")}` : file;
  });
}

test("a complete pair set is matched, agrees with investigate and writes nothing", async () => {
  const dir = await setup(); complete(dir);
  const before = files(dir), report = auditPairs(dir, manifest(dir));
  expect(files(dir)).toEqual(before);
  expect(report.matched).toBe(true); expect(report.cases.map(entry => entry.reasons)).toEqual([[], []]);
  const pairs = ops.investigateShow(dir).candidates[0]!.pairs;
  expect(pairs).toEqual([1, 2].map(seed => ({
    seed, attempt: row(report, "left", seed).counted!, baselineAttempt: row(report, "base", seed).counted!, value: row(report, "left", seed).value!, baselineValue: row(report, "base", seed).value!,
  })));
  expect(report.totals).toMatchObject({ plannedRows: 4, attempts: 4, excluded: 0, retries: 0, reusedStages: 0, usage: { wallHours: 1, workHours: 4 } });
});

test("control: investigate still pairs across an edited task, and the preflight blocks that claim", async () => {
  const dir = await setup(), declared = manifest(dir); complete(dir, false);
  writeFileSync(join(dir, "task", "task.md"), "edited after the first attempts");
  attempt(dir, LEFT, 2);
  expect(ops.investigateShow(dir).winner?.commit).toBe(LEFT);
  const report = auditPairs(dir, declared);
  expect(report.matched).toBe(false); expect(row(report, "left", 2).reasons).toEqual(["substituted-inputs"]);
  expect(report.cases.map(entry => entry.eligible)).toEqual([true, false]);
  expect(row(auditPairs(dir, { ...declared, protocolHash: "f".repeat(64) }), "base", 1).reasons).toEqual(["substituted-inputs"]);
  // A manifest re-declared after the edit does not launder the earlier attempts.
  expect(auditPairs(dir, manifest(dir)).cases.map(entry => entry.eligible)).toEqual([false, false]);
});

test("missing, failed, cancelled and running arms stay visible and block their case", async () => {
  const dir = await setup(); complete(dir, false);
  let report = auditPairs(dir, manifest(dir));
  expect(row(report, "left", 2)).toMatchObject({ attempts: [], counted: null, value: null, cost: null, reasons: ["missing-arm"], usage: { wallHours: null, workHours: null } });
  const cancelled = attempt(dir, LEFT, 2, { status: "cancelled" });
  report = auditPairs(dir, manifest(dir));
  expect(row(report, "left", 2)).toMatchObject({ counted: null, reasons: ["no-success"] });
  attempt(dir, LEFT, 2, { status: "running", hours: null, retryOf: cancelled });
  report = auditPairs(dir, manifest(dir));
  expect(row(report, "left", 2)).toMatchObject({ reasons: ["no-success", "unfinished"], usage: { wallHours: null, workHours: null } });
  expect(report.totals).toMatchObject({ byStatus: { succeeded: 3, cancelled: 1, running: 1 }, retries: 1, usage: { wallHours: null, workHours: null } });
});

test("an unlinked second attempt is a duplicate arm even when it failed", async () => {
  for (const status of ["succeeded", "failed"] as const) {
    const dir = await setup(); complete(dir); attempt(dir, LEFT, 2, { status });
    const report = auditPairs(dir, manifest(dir));
    expect(row(report, "left", 2).reasons).toEqual(["duplicate-arm"]); expect(report.matched).toBe(false);
  }
});

test("a linked retry is one sample whose wall time and work are separate", async () => {
  const dir = await setup(); complete(dir, false);
  const first = attempt(dir, LEFT, 2, { status: "failed", startHour: 0, hours: 1 });
  const second = attempt(dir, LEFT, 2, { retryOf: first, startHour: 5, hours: 1 });
  let report = auditPairs(dir, manifest(dir));
  expect(row(report, "left", 2)).toMatchObject({ counted: second, reasons: [], usage: { wallHours: 6, workHours: 2 } });
  expect(report.matched).toBe(true); expect(report.totals).toMatchObject({ plannedRows: 4, attempts: 5, retries: 1 });
  const third = attempt(dir, LEFT, 2, { retryOf: second });
  attempt(dir, STRAY, 1); const strayAgain = attempt(dir, STRAY, 1);
  report = auditPairs(dir, manifest(dir));
  expect(row(report, "left", 2)).toMatchObject({ counted: second, reasons: ["duplicate-arm"], usage: { workHours: 3 } });
  expect(exclusionsOf(report)).toEqual({ [third]: ["later-success"], [strayAgain]: ["later-success"] });
  expect(exclusionsOf(report)).toEqual(investigated(dir)); expect(report.totals.excluded).toBe(2);
});

test("work is the recorded interval, whatever the budget charges for a late reconcile or a long run", async () => {
  const dir = await setup(); complete(dir);
  for (const maxConcurrentAttempts of [1, 2]) {
    const input = inputs(dir);
    for (const entry of input.attempts) {
      // The evaluator stopped at 1 h; the record closed at 2.5 h, past the 2 h wall limit.
      entry.executor = { ...entry.executor, maxConcurrentAttempts } as Attempt["executor"]; entry.endedAt = hour(2.5);
      entry.stages = { evaluator: { containerId: "e".repeat(64), startedAt: hour(0), endedAt: hour(1), exitCode: 0, limits: protocol.limits } } as unknown as Attempt["stages"];
    }
    const report = pairPreflight(input, validatePairManifest(manifest(dir)));
    expect(row(report, "left", 1).usage).toEqual({ wallHours: 2.5, workHours: 2.5 }); expect(report.totals.usage).toEqual({ wallHours: 2.5, workHours: 10 });
  }
});

test("a finished chain with an unrecorded end stays eligible with unknown usage", async () => {
  const dir = await setup(); complete(dir, false);
  attempt(dir, LEFT, 2, { retryOf: attempt(dir, LEFT, 2, { status: "failed", hours: null }) });
  const report = auditPairs(dir, manifest(dir));
  expect(row(report, "left", 2)).toMatchObject({ reasons: [], usage: { wallHours: null, workHours: null } });
  expect(report.matched).toBe(true); expect(row(report, "left", 1).usage.workHours).toBe(1); expect(report.totals.usage.workHours).toBeNull();
});

test("an end before its start is unknown usage, and equal times are zero", async () => {
  const dir = await setup(); complete(dir);
  const usageAt = (end: number) => {
    const input = inputs(dir);
    for (const entry of input.attempts) if (entry.commit === LEFT) { entry.startedAt = hour(1); entry.endedAt = hour(end); }
    const report = pairPreflight(input, validatePairManifest(manifest(dir)));
    expect(report.matched).toBe(true); return [row(report, "left", 1).usage, report.totals.usage];
  };
  expect(usageAt(0)).toEqual([{ wallHours: null, workHours: null }, { wallHours: null, workHours: null }]);
  expect(usageAt(1)).toEqual([{ wallHours: 0, workHours: 0 }, { wallHours: 1, workHours: 2 }]);
});

test("an attempt recorded without a task seal cannot prove its inputs", async () => {
  const dir = await setup(); complete(dir, false); attempt(dir, LEFT, 2, { sealed: false });
  expect(row(auditPairs(dir, manifest(dir)), "left", 2).reasons).toEqual(["substituted-inputs"]);
});

test("a retry linked to another arm or seed, or to itself, is refused as unlinked", async () => {
  const dir = await setup(); complete(dir, false);
  attempt(dir, LEFT, 2, { retryOf: attempt(dir, LEFT, 3, { status: "failed" }) });
  let report = auditPairs(dir, manifest(dir));
  expect(row(report, "left", 2).reasons).toEqual(["retry-unlinked"]); expect(report.unplanned.map(entry => entry.seed)).toEqual([3]);
  const loop = await setup(); complete(loop, false);
  attempt(loop, LEFT, 2, { retryOf: (serial + 1).toString(16).padStart(16, "0") });
  report = auditPairs(loop, manifest(loop));
  expect(row(report, "left", 2).reasons).toEqual(["retry-unlinked"]);
});

test("a deep retry chain follows each link once and keeps one root", async () => {
  const dir = await setup(), depth = 400; let reads = 0;
  complete(dir); const full = inputs(dir), model = full.attempts.find(entry => entry.commit === LEFT && entry.seed === 2)!;
  const start = full.events.find(event => event.type === "attempt.started" && event.data.id === model.id)!;
  const id = (index: number) => `c${index.toString(16).padStart(15, "0")}`;
  const chain = (first: string | undefined) => Array.from({ length: depth }, (_, index) => Object.defineProperty(
    { ...model, id: id(index), status: index === depth - 1 ? "succeeded" : "failed" } as Attempt, "retryOf", { enumerable: true, get: () => { reads++; return index ? id(index - 1) : first; } }));
  const report = (first: string | undefined) => pairPreflight({
    ...full, attempts: [...full.attempts.filter(entry => entry !== model), ...chain(first)],
    events: [...full.events, ...Array.from({ length: depth }, (_, index) => ({ ...start, data: { ...start.data, id: id(index) } }))],
  }, validatePairManifest(manifest(dir)));
  expect(row(report(undefined), "left", 2)).toMatchObject({ counted: id(depth - 1), reasons: [] });
  expect(reads).toBeLessThan(depth * 10);
  // A missing first parent and a link back into the chain both leave every attempt without a root.
  for (const first of ["0".repeat(16), id(depth - 1)]) expect(row(report(first), "left", 2).reasons).toEqual(["retry-unlinked"]);
});

test("a write that overlaps the read is refused instead of reported as matched", async () => {
  const dir = await setup(); complete(dir, false);
  const original = attempt(dir, LEFT, 2, { status: "running", hours: null }), path = join(dir, "runs", "investigate", "attempts", `${original}.json`), lock = join(dir, ".ares.lock");
  const real = attemptStore.listAttempts;
  const during = (write: () => void) => {
    // `inputs` has read the ledger by now, but no attempt file.
    const spy = spyOn(attemptStore, "listAttempts").mockImplementationOnce((...args) => { write(); return real(...args); });
    try { return auditPairs(dir, manifest(dir)); } finally { spy.mockRestore(); }
  };
  expect(() => during(() => {
    attempt(dir, LEFT, 2, { status: "running", hours: null, retryOf: original });
    writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, "utf8")), status: "succeeded", endedAt: hour(1) }));
    appendEvent(dir, actor, "attempt.succeeded", { id: original, run: "investigate" });
  })).toThrow("the ledger changed during the read; retry");
  expect(row(auditPairs(dir, manifest(dir)), "left", 2).reasons).toEqual(["unfinished"]);
  // A writer caught between its file and its event has not changed the ledger yet.
  expect(() => during(() => writeFileSync(lock, ""))).toThrow("another ares command is writing the study");
  expect(() => auditPairs(dir, manifest(dir))).toThrow("another ares command is writing the study");
  rmSync(lock); expect(auditPairs(dir, manifest(dir)).matched).toBe(false);
});

test("unknown cost blocks only a cost comparison and is never zero", async () => {
  const dir = await setup(); complete(dir, { tokens: null });
  const report = auditPairs(dir, manifest(dir));
  expect(row(report, "left", 2)).toMatchObject({ cost: null, value: 20, reasons: ["cost-missing"] }); expect(report.matched).toBe(false);
  const free = await setup(plainRule); complete(free, { tokens: null });
  const uncosted = auditPairs(free, manifest(free));
  expect(uncosted.matched).toBe(true); expect(row(uncosted, "left", 2)).not.toHaveProperty("cost");
});

test("a missing primary metric is reported where investigate refuses", async () => {
  const dir = await setup(); complete(dir, { score: null });
  expect(() => ops.investigateShow(dir)).toThrow("primary metric missing");
  expect(row(auditPairs(dir, manifest(dir)), "left", 2)).toMatchObject({ value: null, reasons: ["metric-missing"] });
});

test("reused stages are counted apart from attempts, retries and eligibility", async () => {
  const dir = await setup(); complete(dir);
  const input = inputs(dir), target = input.attempts.find(entry => entry.commit === LEFT && entry.seed === 2)!;
  // Only the receipts matter here; test/stage-reuse covers how a real pipeline writes them.
  target.pipeline = { completed: [{ name: "prepare", reuse: {} }, { name: "train" }] } as unknown as NonNullable<Attempt["pipeline"]>;
  target.pipeline.completed.forEach(stage => { stage.record = { startedAt: hour(0), endedAt: hour(1), limits: protocol.limits } as typeof stage.record; });
  const report = pairPreflight(input, validatePairManifest(manifest(dir)));
  expect(row(report, "left", 2)).toMatchObject({ reusedStages: 1, reasons: [] }); expect(row(report, "left", 1).reusedStages).toBe(0);
  expect(report.totals).toMatchObject({ attempts: 4, retries: 0, reusedStages: 1 }); expect(report.matched).toBe(true);
});

test("arms on different executors differ in runtime", async () => {
  const dir = await setup(); complete(dir, { host: "synthetic-two" });
  const report = auditPairs(dir, manifest(dir));
  expect(report.cases).toEqual([{ id: "case-1", seed: 1, eligible: true, reasons: [] }, { id: "case-2", seed: 2, eligible: false, reasons: ["runtime-differs"] }]);
});

test("a retry on another executor differs in runtime even when the counted successes agree", async () => {
  const dir = await setup(); complete(dir, false);
  const failed = attempt(dir, LEFT, 2, { status: "failed", host: "synthetic-two" });
  attempt(dir, LEFT, 2, { retryOf: failed, startHour: 1 });
  const report = auditPairs(dir, manifest(dir));
  expect(row(report, "left", 2)).toMatchObject({ reasons: [], usage: { workHours: 2 } });
  expect(report.cases[1]).toMatchObject({ eligible: false, reasons: ["runtime-differs"] }); expect(report.matched).toBe(false);
});

test("planned rows are bounded before any row is built", async () => {
  const dir = await setup(), seeds = Array.from({ length: 1000 }, (_, i) => i);
  const plan = (arms: number) => manifest(dir, Array.from({ length: arms }, (_, i) => [`arm-${i}`, i.toString(16).padStart(40, "0")]), seeds);
  expect(validatePairManifest(plan(PAIR_ROWS / 1000)).arms).toHaveLength(100);
  expect(() => auditPairs(dir, plan(PAIR_ROWS / 1000 + 1))).toThrow("101000 planned rows, at most 100000; declare fewer arms or split the cases across manifests");
  // Holes would be refused as entries, so this message shows the size is checked before any entry is read.
  expect(() => auditPairs(dir, { ...manifest(dir), cases: new Array(1_000_000) })).toThrow("2000000 planned rows");
});

test("exclusions follow investigate: earlier selections, foreign protocols and unattested runs do not count", async () => {
  const dir = await setup(); complete(dir);
  await ops.selection(dir, { ...costRule, minDelta: 2 }, ctx);
  complete(dir, false);
  const foreign = attempt(dir, LEFT, 2, { hash: "f".repeat(64) }), unattested = attempt(dir, LEFT, 2, { attested: false });
  const report = auditPairs(dir, manifest(dir));
  expect(row(report, "left", 2).reasons).toEqual(["missing-arm"]); expect(row(report, "left", 1).reasons).toEqual([]);
  const excluded = exclusionsOf(report);
  expect(excluded).toEqual(investigated(dir));
  expect(excluded[foreign]).toEqual(["other-protocol"]); expect(excluded[unattested]).toEqual(["attestation-required"]);
  expect(report.totals).toMatchObject({ attempts: 9, excluded: 6 });
});

test("several candidate commits share one baseline, and undeclared commits stay in the totals", async () => {
  const dir = await setup(); complete(dir); for (const seed of [1, 2]) attempt(dir, RIGHT, seed);
  const stray = attempt(dir, STRAY, 1);
  const report = auditPairs(dir, manifest(dir, [["base", BASE], ["left", LEFT], ["right", RIGHT]]));
  expect(report.matched).toBe(true); expect(report.rows).toHaveLength(6);
  expect(report.unplanned.map(entry => entry.id)).toEqual([stray]); expect(report.totals.attempts).toBe(7);
});

test("a malformed manifest is refused with a recovery hint", async () => {
  const dir = await setup(), good = manifest(dir);
  const broken: [object, string][] = [
    [{ ...good, v: 2 }, "unsupported version"], [{ ...good, extra: 1 }, "unknown field extra, remove it and use only v, protocolHash, sealBinding, arms, cases"], [{ ...good, sealBinding: "short" }, "sealBinding"],
    [{ ...good, arms: good.arms.slice(0, 1) }, "arms: at least 2"], [{ ...good, cases: [] }, "cases: at least 1"],
    [{ ...good, cases: [{ id: "one", seed: 1, commit: BASE }] }, "cases[0]: unknown field commit, remove it and use only id, seed"],
    [{ ...good, arms: [good.arms[0], { ...good.arms[0], id: "again" }] }, "arms.commit: duplicate"],
    [{ ...good, cases: [good.cases[0], { id: "again", seed: 1 }] }, "cases.seed: duplicate"],
    [{ ...good, arms: [{ id: "left", commit: LEFT }, { id: "right", commit: RIGHT }] }, "baseline commit is not a declared arm"],
  ];
  const seeded = (seed: number) => ({ ...good, cases: [{ id: "one", seed }] });
  for (const seed of [-2_147_483_648, 2_147_483_647]) expect(validatePairManifest(seeded(seed)).cases[0]!.seed).toBe(seed);
  for (const seed of [-2_147_483_649, 2_147_483_648, 1.5]) broken.push([seeded(seed), "cases[0].seed: integer from -2147483648 to 2147483647"]);
  const sparse = [...good.cases]; delete sparse[0]; broken.push([{ ...good, cases: sparse }, "cases[0]: object required"]);
  for (const [value, reason] of broken) expect(() => auditPairs(dir, value)).toThrow(reason);
  for (const [value] of broken) expect(() => auditPairs(dir, value)).toThrow("correct the declared manifest before comparing arms");
});

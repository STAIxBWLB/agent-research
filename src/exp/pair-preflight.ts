import { existsSync } from "node:fs";
import { join } from "node:path";
import { openStudy, plain, readLedgerBytes, StudyLockBusyError } from "../study.ts";
import type { Attempt, AttemptStatus } from "./attempts.ts";
import { admissionReasons, inputs, orderAttempts, type Exclusion, type InvestigationInputs } from "./investigate.ts";
import { canonical } from "./protocol.ts";
import { observedMetric } from "./selection.ts";

export interface PairManifest {
  v: 1; protocolHash: string; sealBinding: string;
  arms: { id: string; commit: string }[]; cases: { id: string; seed: number }[];
}
export type RowReason = "missing-arm" | "no-success" | "unfinished" | "duplicate-arm" | "retry-unlinked" | "substituted-inputs" | "metric-missing" | "cost-missing";
/** Hours between recorded attempt starts and ends, not budget charges. Null means unknown, never zero. */
export interface PairUsage { wallHours: number | null; workHours: number | null }
export interface PairAttempt { id: string; commit: string; seed: number; status: AttemptStatus; retryOf?: string; reusedStages: number; excluded: Exclusion[] }
export interface PairRow {
  case: string; arm: string; attempts: PairAttempt[]; counted: string | null; value: number | null;
  /** Present only when the selection rule compares cost. */
  cost?: number | null;
  usage: PairUsage; reusedStages: number; reasons: RowReason[];
}
export interface PairPreflight {
  v: 1; run: string; ruleSha256: string; matched: boolean; rows: PairRow[];
  cases: { id: string; seed: number; eligible: boolean; reasons: (RowReason | "runtime-differs")[] }[];
  /** Recorded in the run but outside every planned case and arm. */
  unplanned: PairAttempt[];
  /** Raw totals over the whole run, excluded and unplanned attempts included. */
  totals: { plannedRows: number; attempts: number; byStatus: Record<AttemptStatus, number>; excluded: number; retries: number; reusedStages: number; usage: PairUsage };
}

/** Every planned row is allocated even with no attempt. 100 arms at a protocol's 1000-seed maximum stay within tens of megabytes. */
export const PAIR_ROWS = 100_000;
function bad(reason: string): never {
  throw new Error(`pair manifest: ${reason}; correct the declared manifest before comparing arms`);
}
function hex(value: unknown, what: string, length: number): string {
  if (typeof value !== "string" || !new RegExp(`^[a-f0-9]{${length}}$`).test(value)) bad(`${what}: ${length} lowercase hex characters required`);
  return value;
}
function name(value: unknown, what: string): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(value)) bad(`${what}: use 1..64 letters, digits, dots, underscores or hyphens, starting with a letter or digit`);
  return value;
}
function known(value: Record<string, unknown>, fields: string[], what: string): void {
  const extra = Object.keys(value).find(field => !fields.includes(field));
  if (extra !== undefined) bad(`${what}unknown field ${extra}, remove it and use only ${fields.join(", ")}`);
}
function list(value: unknown, what: "arms" | "cases", min: number): unknown[] {
  if (!Array.isArray(value) || value.length < min) bad(`${what}: at least ${min} required`);
  return value as unknown[];
}
function entries(value: unknown[], what: "arms" | "cases", field: string): Record<string, unknown>[] {
  // Not value.map: it skips the holes of a sparse array.
  return Array.from(value, (entry, index) => {
    if (!plain(entry)) bad(`${what}[${index}]: object required`);
    known(entry, ["id", field], `${what}[${index}]: `);
    return entry;
  });
}
function unique(values: unknown[], what: string): void {
  if (new Set(values).size !== values.length) bad(`${what}: duplicate value`);
}
export function validatePairManifest(raw: unknown): PairManifest {
  if (!plain(raw)) bad("JSON object required");
  known(raw, ["v", "protocolHash", "sealBinding", "arms", "cases"], "");
  if (raw.v !== 1) bad("v: unsupported version, use 1");
  const rawArms = list(raw.arms, "arms", 2), rawCases = list(raw.cases, "cases", 1), rows = rawArms.length * rawCases.length;
  // Before entries() copies either list, so an oversized plan costs two length reads.
  if (rows > PAIR_ROWS) bad(`arms x cases: ${rows} planned rows, at most ${PAIR_ROWS}; declare fewer arms or split the cases across manifests`);
  const arms = entries(rawArms, "arms", "commit").map((arm, i) => ({ id: name(arm.id, `arms[${i}].id`), commit: hex(arm.commit, `arms[${i}].commit`, 40) }));
  const cases = entries(rawCases, "cases", "seed").map((entry, i) => {
    const seed = entry.seed;
    // The protocol's own seed range: no attempt can ever supply a case outside it.
    if (typeof seed !== "number" || !Number.isInteger(seed) || seed < -2_147_483_648 || seed > 2_147_483_647) bad(`cases[${i}].seed: integer from -2147483648 to 2147483647 required`);
    return { id: name(entry.id, `cases[${i}].id`), seed };
  });
  // Attempts carry a commit and a seed, so a repeated one would make two rows claim the same records.
  unique(arms.map(arm => arm.id), "arms.id"); unique(arms.map(arm => arm.commit), "arms.commit");
  unique(cases.map(entry => entry.id), "cases.id"); unique(cases.map(entry => entry.seed), "cases.seed");
  return { v: 1, protocolHash: hex(raw.protocolHash, "protocolHash", 64), sealBinding: hex(raw.sealBinding, "sealBinding", 64), arms, cases };
}

const sum = (values: number[]): number => values.reduce((total, value) => total + value, 0);
function usage(attempts: Attempt[]): PairUsage {
  const spans = attempts.map(attempt => [Date.parse(attempt.startedAt), Date.parse(attempt.endedAt ?? "")] as const);
  // A clock set back during a run can record an end before its start: that interval is unknown, not zero.
  if (!spans.length || spans.some(([start, end]) => !(end >= start))) return { wallHours: null, workHours: null };
  const first = spans.reduce((least, [start]) => Math.min(least, start), Infinity), last = spans.reduce((most, [, end]) => Math.max(most, end), -Infinity);
  // Not budgetUsage: it settles and caps charges by executor mode, so equal intervals could report different work.
  return { wallHours: (last - first) / 3_600_000, workHours: sum(spans.map(([start, end]) => end - start)) / 3_600_000 };
}
const reusedStages = (attempt: Attempt): number => attempt.pipeline?.completed.filter(stage => stage.reuse).length ?? 0;
/** First attempt of each retry chain, or undefined when a parent is outside the row or the links loop. Each link is followed once. */
function chainRoots(row: ReadonlyMap<string, Attempt>): Map<string, string | undefined> {
  const roots = new Map<string, string | undefined>();
  for (const start of row.values()) {
    const walked: string[] = [];
    let current: Attempt | undefined = start;
    while (current && !roots.has(current.id)) {
      // Until the walk ends an attempt has no root, so a link back into it reads as a loop.
      roots.set(current.id, current.retryOf === undefined ? current.id : undefined); walked.push(current.id);
      if (current.retryOf !== undefined) current = row.get(current.retryOf);
    }
    const root = current && roots.get(current.id);
    for (const id of walked) roots.set(id, root);
  }
  return roots;
}

/** Account for every planned case and arm. It reports completeness; investigate still decides a winner. */
export function pairPreflight(input: InvestigationInputs, manifest: PairManifest): PairPreflight {
  const { rule, protocol, metric } = input;
  if (!manifest.arms.some(arm => arm.commit === rule.baseline.commit)) bad("arms: the selection rule's baseline commit is not a declared arm");
  const { starts, ordered } = orderAttempts(input);
  const costMetric = rule.v === 2 && rule.cost ? protocol.metrics.find(entry => entry.name === rule.cost!.metric) : undefined;
  const key = (commit: string, seed: number) => `${commit}:${seed}`;
  // `eligible` still holds later successes, so a row can see its duplicate; `exclusions` names them as investigate does.
  const exclusions = new Map<string, Exclusion[]>(), eligible = new Set<string>(), firstSuccess = new Set<string>();
  for (const attempt of ordered) {
    const reasons = admissionReasons(input, attempt, starts.get(attempt.id)), at = key(attempt.commit, attempt.seed);
    if (!reasons.length) {
      eligible.add(attempt.id);
      if (attempt.status === "succeeded") { if (firstSuccess.has(at)) reasons.push("later-success"); else firstSuccess.add(at); }
    }
    exclusions.set(attempt.id, reasons);
  }
  const describe = (attempt: Attempt): PairAttempt => ({
    id: attempt.id, commit: attempt.commit, seed: attempt.seed, status: attempt.status, ...(attempt.retryOf !== undefined ? { retryOf: attempt.retryOf } : {}),
    reusedStages: reusedStages(attempt), excluded: exclusions.get(attempt.id)!,
  });
  const unplanned = new Map<string, Attempt[]>();
  for (const attempt of ordered) {
    const at = key(attempt.commit, attempt.seed), group = unplanned.get(at);
    if (group) group.push(attempt); else unplanned.set(at, [attempt]);
  }
  const rows: PairRow[] = [], cases: PairPreflight["cases"] = [];
  for (const entry of manifest.cases) {
    const caseReasons = new Set<RowReason | "runtime-differs">(), runtimes = new Set<string>();
    for (const arm of manifest.arms) {
      const at = key(arm.commit, entry.seed), recorded = unplanned.get(at) ?? [];
      unplanned.delete(at);
      const chains = chainRoots(new Map(recorded.map(attempt => [attempt.id, attempt])));
      const admitted = recorded.filter(attempt => eligible.has(attempt.id));
      const succeeded = admitted.filter(attempt => attempt.status === "succeeded"), counted = succeeded[0];
      const roots = admitted.map(attempt => chains.get(attempt.id));
      const value = counted ? observedMetric(counted, metric) ?? null : null;
      const cost = counted && costMetric ? observedMetric(counted, costMetric) ?? null : null;
      const reasons: RowReason[] = [];
      if (!admitted.length) reasons.push("missing-arm");
      else if (!counted) reasons.push("no-success");
      if (admitted.some(attempt => attempt.status === "running")) reasons.push("unfinished");
      if (succeeded.length > 1 || new Set(roots.filter(root => root !== undefined)).size > 1) reasons.push("duplicate-arm");
      if (roots.includes(undefined)) reasons.push("retry-unlinked");
      if (admitted.some(attempt => attempt.protocolHash !== manifest.protocolHash || attempt.sealBinding !== manifest.sealBinding)) reasons.push("substituted-inputs");
      if (counted && value === null) reasons.push("metric-missing");
      if (counted && costMetric && cost === null) reasons.push("cost-missing");
      // A failed try on another executor still adds to this row's work, so it counts here too.
      for (const attempt of admitted) runtimes.add(canonical(attempt.executor));
      for (const reason of reasons) caseReasons.add(reason);
      rows.push({
        case: entry.id, arm: arm.id, attempts: recorded.map(describe), counted: counted?.id ?? null, value, ...(costMetric ? { cost } : {}),
        usage: usage(admitted), reusedStages: sum(admitted.map(reusedStages)), reasons,
      });
    }
    if (runtimes.size > 1) caseReasons.add("runtime-differs");
    cases.push({ ...entry, eligible: !caseReasons.size, reasons: [...caseReasons] });
  }
  const byStatus: Record<AttemptStatus, number> = { running: 0, succeeded: 0, failed: 0, cancelled: 0, unknown: 0 };
  for (const attempt of ordered) byStatus[attempt.status]++;
  return {
    v: 1, run: rule.run, ruleSha256: input.ruleSha, matched: cases.every(entry => entry.eligible), rows, cases,
    unplanned: [...unplanned.values()].flat().map(describe),
    totals: {
      plannedRows: rows.length, attempts: ordered.length, byStatus, excluded: [...exclusions.values()].filter(reasons => reasons.length).length,
      retries: ordered.filter(attempt => attempt.retryOf !== undefined).length, reusedStages: sum(ordered.map(reusedStages)), usage: usage(ordered),
    },
  };
}
/** Every attempt write holds the lock and appends an event, so no lock and an unchanged ledger mean one consistent read. */
function settledLedger(dir: string): Buffer {
  if (existsSync(join(dir, ".ares.lock"))) throw new StudyLockBusyError("pair preflight: another ares command is writing the study; retry when it finishes (the next ares write clears a lock abandoned for 10 minutes)");
  return readLedgerBytes(dir);
}
/** Read-only: no lock, gate, attempt or file is created. Refuses a read that overlaps a write; call it outside a study lock. */
export function auditPairs(dirArg: string, raw: unknown): PairPreflight {
  const manifest = validatePairManifest(raw), { dir } = openStudy(dirArg), before = settledLedger(dir);
  let input: InvestigationInputs;
  try { input = inputs(dir); }
  finally {
    // Also replaces an error that a half-written study caused.
    if (!settledLedger(dir).equals(before)) throw new StudyLockBusyError("pair preflight: the ledger changed during the read; retry for a consistent report");
  }
  return pairPreflight(input, manifest);
}

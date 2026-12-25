import { plain } from "../study.ts";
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
function entries(value: unknown, what: "arms" | "cases", min: number, field: string): Record<string, unknown>[] {
  if (!Array.isArray(value) || value.length < min) bad(`${what}: at least ${min} required`);
  return value.map((entry, index) => {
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
  const arms = entries(raw.arms, "arms", 2, "commit").map((arm, i) => ({ id: name(arm.id, `arms[${i}].id`), commit: hex(arm.commit, `arms[${i}].commit`, 40) }));
  const cases = entries(raw.cases, "cases", 1, "seed").map((entry, i) => {
    const seed = entry.seed;
    // The protocol's own seed range: no attempt can ever supply a case outside it.
    if (typeof seed !== "number" || !Number.isInteger(seed) || seed < -2_147_483_648 || seed > 2_147_483_647) bad(`cases[${i}].seed: integer from -2147483648 to 2147483647 required`);
    return { id: name(entry.id, `cases[${i}].id`), seed };
  });
  if (arms.length * cases.length > PAIR_ROWS) bad(`arms x cases: ${arms.length * cases.length} planned rows, at most ${PAIR_ROWS}; declare fewer arms or split the cases across manifests`);
  // Attempts carry a commit and a seed, so a repeated one would make two rows claim the same records.
  unique(arms.map(arm => arm.id), "arms.id"); unique(arms.map(arm => arm.commit), "arms.commit");
  unique(cases.map(entry => entry.id), "cases.id"); unique(cases.map(entry => entry.seed), "cases.seed");
  return { v: 1, protocolHash: hex(raw.protocolHash, "protocolHash", 64), sealBinding: hex(raw.sealBinding, "sealBinding", 64), arms, cases };
}

const sum = (values: number[]): number => values.reduce((total, value) => total + value, 0);
function usage(attempts: Attempt[]): PairUsage {
  const spans = attempts.map(attempt => [Date.parse(attempt.startedAt), Date.parse(attempt.endedAt ?? "")] as const);
  if (!spans.length || spans.some(([, end]) => !Number.isFinite(end))) return { wallHours: null, workHours: null };
  const first = spans.reduce((least, [start]) => Math.min(least, start), Infinity), last = spans.reduce((most, [, end]) => Math.max(most, end), -Infinity);
  // Not budgetUsage: it settles and caps charges by executor mode, so equal intervals could report different work.
  return { wallHours: Math.max(0, last - first) / 3_600_000, workHours: sum(spans.map(([start, end]) => Math.max(0, end - start))) / 3_600_000 };
}
const reusedStages = (attempt: Attempt): number => attempt.pipeline?.completed.filter(stage => stage.reuse).length ?? 0;
/** The first attempt of a retry chain, or undefined when a parent is outside the row or the links loop. */
function chainRoot(attempt: Attempt, row: ReadonlyMap<string, Attempt>): string | undefined {
  const seen = new Set<string>();
  let current: Attempt | undefined = attempt;
  while (current && !seen.has(current.id)) {
    if (current.retryOf === undefined) return current.id;
    seen.add(current.id); current = row.get(current.retryOf);
  }
  return undefined;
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
      const byId = new Map(recorded.map(attempt => [attempt.id, attempt]));
      const admitted = recorded.filter(attempt => eligible.has(attempt.id));
      const succeeded = admitted.filter(attempt => attempt.status === "succeeded"), counted = succeeded[0];
      const roots = admitted.map(attempt => chainRoot(attempt, byId));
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
/** Read-only: no lock, gate, attempt or file is created. */
export function auditPairs(dir: string, raw: unknown): PairPreflight {
  return pairPreflight(inputs(dir), validatePairManifest(raw));
}

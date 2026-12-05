import { paperEventFor } from "./paper/document.ts";
import { attemptReuseView, retentionDisposalIndex, type RetentionDisposalIndex } from "./provenance.ts";
import {ENV_VALUE, PATH_SCANS, urlOrKeyLike} from "./privacy.ts";
import { existsSync, lstatSync, mkdirSync, readdirSync, realpathSync } from "node:fs";
import { basename, dirname, join, relative, resolve, isAbsolute, sep } from "node:path";
import { readAttemptRecords, type Attempt, type AttemptStatus } from "./exp/attempts.ts";
import { ablateResultPath, readClosedAblate } from "./exp/ablate.ts";
import { finalResultPath, readClosedFinal } from "./exp/final.ts";
import { readClosedInvestigation } from "./exp/investigate.ts";
import { parseRubricScores } from "./rubric.ts";
import { readSelection } from "./exp/selection.ts";
import { designBinding, protocolHash, readProtocol } from "./exp/protocol.ts";
import { FORMAT_VERSIONS } from "./manifest.ts";
import { loadCandidates } from "./lit/candidates.ts";
import { intentSummary } from "./lit/queries.ts";
import { PAPER_EVIDENCE_BYTES, paperBuildPaths, paperEvidenceVersion } from "./paper/build.ts";
import { loadSurveyEvidence, SURVEY_EVIDENCE_KEY } from "./paper/survey-evidence.ts";
import { assertWritable, openStudy, plain, readLedger, readTextBounded, sha256, withLock, writeAtomic, type LedgerEvent } from "./study.ts";

/** Reader bound for every bundle file; writeAtomic refuses anything larger. */
export const BUNDLE_FILE_BYTES = 64 * 1024 * 1024;
export const BUNDLE_FILES = ["manifest.json", "ledger.jsonl", "attempts.jsonl", "results.json", "reviews.jsonl", "evidence.json"] as const;
const STATUSES: AttemptStatus[] = ["running", "succeeded", "failed", "cancelled", "unknown"];
const SHA256 = /^[a-f0-9]{64}$/;
const HEX = /^[a-f0-9]{16,64}$/;
const TOKEN = /^[a-z][a-z0-9_.:-]{0,47}$/;
const GIT_ID = /^[a-f0-9]{40}$/, ATTEMPT_ID = /^[a-f0-9]{16}$/;
const ACTOR_KINDS = new Set(["person", "agent", "auto"]), EVIDENCE_FAMILIES = new Set(["attempt", "posthoc", "investigate", "ablate", "final"]);
/** Exact-shape field or null: hand-edited free text in an identity field is never copied. */
const shaped = (value: unknown, pattern: RegExp): string | null => typeof value === "string" && pattern.test(value) ? value : null;
const finite = (value: unknown): number | null => typeof value === "number" && Number.isFinite(value) ? value : null;
const METRIC_KEYS = new Set(["name", "unit", "metric"]);
/** Closed data keys per ledger event type; unlisted types keep the envelope with empty data. Never host, containerId or hubProject. */
const LEDGER_KEYS: Record<string, readonly string[]> = {
  "rubric.set": ["sha256"], "judge.recorded": ["rubricSha256", "familyAttestation"],
  "scope.set": ["sha256"], "dataset.added": ["name", "added", "count", "sha256"], "dataset.frozen": ["name", "count", "sha256"], "autonomy.set": ["from", "to", "phase"], "gate.approve": ["gate", "binding"], "gate.reject": ["gate", "binding"],
  "lit.search": ["intent", "yearFrom", "sources", "added", "merged", "absorbed", "total"], "lit.screen": ["decision", "code"], "lit.card": ["id", "sha256"], "lit.card.exported": ["fingerprint"], "lit.refs.exported": ["fingerprint"], "lit.card.imported": [], "lit.bib": ["entries", "sha256"], "lit.verify": ["verified", "failed"],
  "archive.exported": ["fingerprint"], "skill.proposed": ["skillProposal", "sha256"], "skill.decided": ["skillProposal", "decision"], "watch.set": ["sha256"],
  "plan.set": ["revision", "state", "sha256"], "plan.gates": ["revision"], "plan.paused": ["revision"], "plan.control": ["revision"], "node.observed": ["revision", "status"], "node.intent": ["revision"],
  "executor.set": ["kind"], "protocol.set": ["sha256", "identitySha256", "protocolHash", "treeHash"], "selection.set": ["sha256", "metric"], "selection.calibrated": ["run", "sha256", "protocolHash"], "final.seeds.set": ["sha256"],
  "investigate.closed": ["run", "sha256", "ruleSha256", "winner"], "ablate.closed": ["sha256", "investigateSha256"], "final.closed": ["sha256", "status", "investigateSha256"],
  "idea.decided": ["decision"], "idea.categories.set": ["sha256", "count"], "paper.built": ["doc", "manuscriptSha256", "evidenceSha256", "sourceManuscriptSha256"], "paper.rendered": ["doc", "evidenceSha256", "manuscriptSha256", "outputSha256", "receiptSha256", "bytes"], "review.added": [], "review.resolved": ["buildSha256"],
  "attempt.started": ["id", "run", "seed", "commit", "treeId"],
  "retention.pruned": ["fingerprint", "refsSha256", "count"],
  "attempt.stage.reused": ["id", "stage", "candidateStage", "key", "sourceAttemptId", "sourceStage", "sourceSha256"],
};
for (const t of ["attempt.run", "attempt.snapshot", "attempt.stage.changed", "attempt.stage.evidence", "attempt.stage.recovered", "attempt.stage.started", "attempt.reuse.preflight", "attempt.reuse.fresh-intent", "attempt.reuse.materialized", "attempt.reuse.miss", "attempt.succeeded", "attempt.failed", "attempt.cancelled", "attempt.unknown"]) LEDGER_KEYS[t] = ["id", "run", "stage", "status"];

export interface BundleManifest {
  bundle: 1; formats: typeof FORMAT_VERSIONS; studyIdSha256: string; mode: string; protocolHash: string | null; sealBinding: string | null;
  window: { from: string | null; to: string | null }; counts: { attempts: number; byStatus: Record<AttemptStatus, number>; byRun: Record<string, Record<AttemptStatus, number>>; ledgerEvents: number; reviews: number; reviewSections: { sections: { sectionSha256: string; rounds: number; pass: boolean }[]; repairs: Record<string, number> }; litQueries: Record<string, { queries: number; added: number; merged: number; included: number; excluded: number; new: number }> };
  files: Record<string, string>;
}
export interface BundleListing { bundle: string; files: string[]; wouldWrite: true }

/** A closed scalar: numbers, booleans, hashes and enum-like tokens survive; free text, paths and URLs do not. */
function closed(value: unknown): value is number | boolean | string | null {
  if (value === null || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  return typeof value === "string" && (HEX.test(value) || TOKEN.test(value));
}
function reduceData(data: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of keys) { const value = Object.hasOwn(data, key) ? data[key] : undefined; if (closed(value) || (METRIC_KEYS.has(key) && typeof value === "string")) out[key] = value; else if (Array.isArray(value) && value.every(closed)) out[key] = value; }
  return out;
}
/** Result keys that hold free text even when a value happens to be one token. */
const FREE_TEXT_KEYS = new Set(["removes", "description", "note", "notes", "label", "text", "message", "cause", "retryWhen", "method", "question"]);
/** Keep numbers, booleans, null, hashes and closed tokens recursively; drop free-text keys and every other string. */
function project(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(project).filter(v => v !== undefined);
  if (plain(value)) { const out: Record<string, unknown> = {}; for (const [k, v] of Object.entries(value)) { if (FREE_TEXT_KEYS.has(k)) continue; const p = METRIC_KEYS.has(k) && typeof v === "string" ? v : project(v); if (p !== undefined) out[k] = p; } return out; }
  return closed(value) ? value : undefined;
}
/** A parseable ISO timestamp or null. */
export const isoAt = (value: unknown): string | null => typeof value === "string" && value.length <= 64 && /^\d{4}-\d{2}-\d{2}T[\d:.]+(?:Z|[+-]\d{2}:\d{2})$/.test(value) && Number.isFinite(Date.parse(value)) ? value : null;
function reduceEvent(event: LedgerEvent) {
  const actor = { kind: ACTOR_KINDS.has(event.actor?.kind as string) ? event.actor.kind : "other", ...(event.actor.id !== undefined ? { idSha256: sha256(event.actor.id) } : {}) };
  const at = isoAt(event.at), data = reduceData(plain(event.data) ? event.data : {}, (Object.hasOwn(LEDGER_KEYS, event.type) ? LEDGER_KEYS[event.type]! : []));
  if (event.type === "survey.evidence.added") {
    const { key, sha256: hash } = event.data;
    if (typeof key === "string" && key.length <= 51 && SURVEY_EVIDENCE_KEY.test(key) && typeof hash === "string" && SHA256.test(hash))
      Object.assign(data, { key, sha256: hash });
  }
  if (event.type === "retention.pruned" && Array.isArray(event.data.refs) && event.data.refs.length > 0 && event.data.refs.length <= 500 && retentionDisposalIndex([event]).size === event.data.refs.length) data.refs = event.data.refs.map(ref => [...ref as string[]]);
  // Render receipt (#162): hashes plus renderer identity as closed tokens only, never the document bytes or free text.
  if (event.type === "paper.rendered" && plain(event.data.renderer)) data.renderer = reduceData(event.data.renderer, ["tool", "version", "environment"]);
  return { v: event.v, at, actor, type: TOKEN.test(event.type) ? event.type : "other", data };
}
// Closed codes emitted by attempts.ts, metrics.ts and artifacts.ts; never derive a class from user prose.
const ATTEMPT_REASON_CODES = new Set([
  "executor-start", "executor-start-uncertain", "preparation", "lost", "wall-clock", "candidate-exit", "evaluator-exit",
  "evidence-read", "invalid-metrics", "malformed-metrics", "undeclared-metric", "missing-metric", "invalid-metric-value",
  "nonfinite-metric", "metrics-limit", "duplicate-metric", "missing-metrics", "missing-receipt", "changed-output",
  "artifact-limit", "artifact-read", "invalid-artifact", "invalid-log-state", "missing-logs",
]);
export function reasonClass(reason: string | undefined, status: AttemptStatus): string | undefined {
  if (reason === undefined) return undefined;
  if (status === "cancelled") return "cancel-reason";
  return ATTEMPT_REASON_CODES.has(reason) ? reason : "other";
}
function duration(start: unknown, end: unknown): number | null {
  if (typeof start !== "string" || typeof end !== "string") return null;
  const ms = Date.parse(end) - Date.parse(start);
  return Number.isFinite(ms) ? ms : null;
}
function digest(image: unknown): string | null {
  const match = typeof image === "string" ? /@(sha256:[a-f0-9]{64})$/.exec(image) : null;
  return match?.[1] ?? null;
}
function attemptRow(a: Attempt, disposals: RetentionDisposalIndex) {
  const stages: Record<string, unknown> = {};
  for (const name of ["candidate", "evaluator"] as const) {
    const stage = plain(a.stages) && Object.hasOwn(a.stages, name) ? a.stages[name] : undefined;
    if (!plain(stage)) continue;
    stages[name] = { exitCode: Number.isSafeInteger(stage.exitCode) ? stage.exitCode : null, durationMs: duration(stage.startedAt, stage.endedAt), network: stage.network === "none" ? "none" : "other", limits: plain(stage.limits) ? reduceData(stage.limits, ["cpus", "memoryMb", "pidsLimit", "wallSeconds", "gpus"]) : null, imageDigest: digest(stage.image) };
  }
  for (const parent of a.pipeline?.completed ?? []) {
    const stage = parent.record;
    const borrowed = parent.reuse;
    if (borrowed !== undefined) stages[parent.name] = { execution: "reused", originalExitCode: stage.exitCode ?? null, originalDurationMs: duration(stage.startedAt, stage.endedAt), imageDigest: digest(stage.image), manifestSha256: parent.ref.sha256, inputIndependent: false };
    else stages[parent.name] = { execution: "executed", exitCode: stage.exitCode ?? null, durationMs: duration(stage.startedAt, stage.endedAt), network: "none", imageDigest: digest(stage.image), manifestSha256: parent.ref.sha256, inputIndependent: false };
  }
  const reason = reasonClass(a.reason, a.status), reuse = attemptReuseView(a, disposals);
  return {
    id: a.id, run: a.run, studyIdSha256: sha256(String(a.studyId)), protocolHash: shaped(a.protocolHash, SHA256), sealBinding: shaped(a.sealBinding, SHA256), commit: shaped(a.commit, GIT_ID), treeId: shaped(a.treeId, GIT_ID),
    snapshotSha256: shaped(a.snapshotSha256, SHA256), seed: Number.isSafeInteger(a.seed) ? a.seed : null, labelSha256: sha256(String(a.label ?? "")), retryOf: shaped(a.retryOf, ATTEMPT_ID), status: a.status, stage: a.stage, ...(reason ? { reasonClass: reason } : {}),
    ...(a.verifiedInputs !== undefined ? { inputs: Object.fromEntries(Object.entries(a.verifiedInputs).map(([name, hash]) => [name, shaped(hash, SHA256)])) } : {}),
    ...(a.attestation ? { attestation: { provenance: "runner-attested", sealed: a.attestation.sealed === true, keyHash: shaped(a.attestation.keyHash, SHA256) } } : {}),
    ...(a.gpuDevices !== undefined ? { gpuDeviceCount: a.gpuDevices.length } : {}),
    durationMs: duration(a.startedAt, a.endedAt), stages, ...(reuse === undefined ? {} : {reuse}),
    metrics: (Array.isArray(a.metrics) ? a.metrics : []).map(m => ({ name: m.name, unit: m.unit, value: finite(m.value), provenance: m.provenance === "ares-observed" ? "ares-observed" : "other" })),
    outputs: (Array.isArray(a.outputs) ? a.outputs : []).map(o => ({ sha256: shaped(o.sha256, SHA256), bytes: finite(o.bytes) })),
    sealing: plain(a.sealing) ? { separateContainers: a.sealing.separateContainers === true, evaluatorReadOnly: a.sealing.evaluatorReadOnly === true, candidateHasNoEvaluator: a.sealing.candidateHasNoEvaluator === true } : null,
  };
}
function closedResult<T>(name: string, read: () => { result: T }): unknown {
  try { return project(read().result); }
  catch (error) { throw new Error(`study export: ${name} result is not a verified closed result (${(error as Error).message}); fix it as that message says, then export again`); }
}
function exportedFamily(value: unknown): string {
  const family = typeof value === "string" ? value.trim().toLowerCase() : "";
  return /^[a-z0-9][a-z0-9 ._-]{0,47}$/.test(family) ? family : "other";
}
function gradingFields(row: Record<string, unknown>) {
  const scores = parseRubricScores(row);
  return scores && { rubricSha256: scores.rubricSha256, rubricScores: scores.rubricScores };
}
function familyAttestation(data: Record<string, unknown>) {
  return data.familyAttestation === "runner-recorded" && plain(data.arev)
    && [data.arev.packetId, data.arev.ledgerEntrySha256].every(hash => typeof hash === "string" && SHA256.test(hash))
    ? "runner-recorded" : "self-reported";
}
function judgments(events: LedgerEvent[]) {
  return events.filter(event => event.type === "judge.recorded").map(({ data }) => {
    const grading = gradingFields(data);
    if (!grading) throw new Error("study export: judge.recorded is missing rubric scores; restore the last valid study ledger");
    return { ...grading, modelFamily: exportedFamily(data.modelFamily), familyAttestation: familyAttestation(data) };
  });
}
function reviews(events: LedgerEvent[]) {
  const resolved = new Map<string, number>(), resolvedIds = new Set<string>();
  for (const e of events) if (e.type === "review.resolved" && typeof e.data.reviewId === "string") { resolved.set(e.data.reviewId, (resolved.get(e.data.reviewId) ?? 0) + 1); if (typeof e.data.findingId === "string") resolvedIds.add(`${e.data.reviewId}/${e.data.findingId}`); }
  return events.filter(e => e.type === "review.added" && plain(e.data.review)).map(e => {
    const review = e.data.review as Record<string, unknown>, findings = Array.isArray(review.findings) ? review.findings as Record<string, unknown>[] : [];
    const reviewer = plain(review.reviewer) ? review.reviewer : {}, kinds: Record<string, number> = {}, repairs: Record<string, number> = {};
    for (const f of findings) { const kind = typeof f.kind === "string" && TOKEN.test(f.kind) ? f.kind : "other"; kinds[kind] = (kinds[kind] ?? 0) + 1; }
    for (const f of findings) { const repair = f.repair === "paragraph" || f.repair === "section" ? f.repair : "edit"; repairs[repair] = (repairs[repair] ?? 0) + 1; }
    const id = typeof e.data.id === "string" ? e.data.id : "";
    // Section names are reviewer text: export only their hashes with open-at-build markers, never the names.
    const sections = [...new Set(findings.flatMap(f => typeof f.section === "string" && f.section.trim() ? [f.section.trim()] : []))];
    const openSections = [...new Set(findings.flatMap(f => typeof f.section === "string" && f.section.trim() && typeof f.id === "string" && !resolvedIds.has(`${id}/${f.id}`) ? [f.section.trim()] : []))];
    return { idSha256: sha256(id), at: isoAt(e.at), modelFamily: exportedFamily(reviewer.modelFamily), familyAttestation: familyAttestation(e.data), ...gradingFields(review), buildSha256: typeof review.buildSha256 === "string" && HEX.test(review.buildSha256) ? review.buildSha256 : null, findings: findings.length, blocking: findings.filter(f => f.blocking === true).length, kinds, repairs, resolved: resolved.get(id) ?? 0, sections, openSections };
  });
}
/** Content-free per-section rounds and pass at the latest built evidence hash, plus the repair-scope histogram. */
function reviewSections(rows: ReturnType<typeof reviews>, events: LedgerEvent[]) {
  const latest = events.filter(e => paperEventFor(e, "paper.built") && typeof e.data.evidenceSha256 === "string").at(-1)?.data.evidenceSha256 ?? null;
  const rounds = new Map<string, number>(), open = new Set<string>(), repairs: Record<string, number> = { edit: 0, paragraph: 0, section: 0 };
  for (const row of rows) {
    for (const section of row.sections) rounds.set(section, (rounds.get(section) ?? 0) + 1);
    if (row.buildSha256 !== null && row.buildSha256 === latest) for (const section of row.openSections) open.add(section);
    for (const [repair, n] of Object.entries(row.repairs)) repairs[repair] = (repairs[repair] ?? 0) + n;
  }
  return { sections: [...rounds].map(([section, n]) => ({ sectionSha256: sha256(section), rounds: n, pass: !open.has(section) })).sort((a, b) => a.sectionSha256 < b.sectionSha256 ? -1 : 1), repairs };
}
function evidence(dir: string) {
  const path = paperBuildPaths(dir).evidence;
  if (!existsSync(path)) return null;
  let raw: unknown;
  try { raw = JSON.parse(readTextBounded(path, PAPER_EVIDENCE_BYTES)); } catch { throw new Error("study export: paper/build/evidence.json is unreadable, invalid JSON or oversized; rebuild the paper before exporting"); }
  paperEvidenceVersion(raw);
  if (!plain(raw) || !Array.isArray(raw.placeholders)) throw new Error("study export: paper/build/evidence.json has an unsupported shape; rebuild the paper before exporting");
  return {
    v: 1, manuscriptSha256: typeof raw.manuscriptSha256 === "string" && SHA256.test(raw.manuscriptSha256) ? raw.manuscriptSha256 : null,
    ...((raw.v === 2 || raw.v === 3 || raw.v === 4) ? {planSha256: raw.planSha256} : {}),
    placeholders: (raw.placeholders as Record<string, unknown>[]).filter(p => p.kind === "number").map(p => {
      const ref = typeof p.ref === "string" ? p.ref : "", attempt = /^(?:attempt|posthoc):([a-f0-9]{16})\./.exec(ref)?.[1];
      const source = plain(p.source) ? p.source : {};
      return { refSha256: sha256(ref), family: ((f: string | undefined) => f && EVIDENCE_FAMILIES.has(f) ? f : "other")(/^[a-z]+/.exec(ref)?.[0]), ...(attempt ? { attempt } : {}), sourceSha256: typeof source.sha256 === "string" && SHA256.test(source.sha256) ? source.sha256 : null };
    }),
  };
}

/** Every key and string value of a JSON document, or of each JSONL line; text that is not JSON is scanned as one string. */
function* decodedStrings(text: string): Generator<string> {
  const walk = function* (value: unknown): Generator<string> {
    if (typeof value === "string") yield value;
    else if (Array.isArray(value)) for (const item of value) yield* walk(item);
    else if (value && typeof value === "object") for (const [key, item] of Object.entries(value)) { yield key; yield* walk(item); }
  };
  let whole: unknown, parsed = false;
  try { whole = JSON.parse(text); parsed = true; } catch { /* JSONL or plain text */ }
  if (parsed) { yield* walk(whole); return; }
  for (const line of text.split("\n")) {
    if (!line) continue;
    try { yield* walk(JSON.parse(line)); } catch { yield line; }
  }
}
/** Refuse the whole bundle if any file carries a path, URL, env assignment or key-like token. */
export function scanBundle(files: Record<string, string>): void {
  const refuse = (name: string, kind: string): never => { throw new Error(`study export: refused; ${name} would contain a ${kind}. Remove it from the study record (for example an attempt label or ledger field) and retry; nothing was written`); };
  for (const [name, text] of Object.entries(files)) {
    for (const value of decodedStrings(text)) {
      if (PATH_SCANS.some(pattern => pattern.test(value))) refuse(name, "absolute path");
      const marker = urlOrKeyLike(value);
      if (marker) refuse(name, marker);
      if (ENV_VALUE.test(value)) refuse(name, "env value");
    }
  }
}

function emptyDir(path: string): void {
  if (existsSync(path)) { if (!lstatSync(path).isDirectory()) throw new Error("study export: --bundle exists and is not a directory; choose a new or empty directory"); if (readdirSync(path).length) throw new Error("study export: --bundle directory is not empty; choose a new or empty directory"); }
  else mkdirSync(path, { recursive: true });
}

/** Real path of the nearest existing ancestor with the missing tail re-appended, so symlinks cannot hide containment. */
function realTarget(path: string): string {
  const tail: string[] = [];
  let current = path;
  while (!existsSync(current)) { const parent = dirname(current); if (parent === current) break; tail.unshift(basename(current)); current = parent; }
  return join(realpathSync(current), ...tail);
}
/** Caller holds the study lock across every bounded source read. */
function readBundle(dirArg: string, maxFileBytes: number) {
  const { dir, study } = openStudy(dirArg);
  const events = readLedger(dir), disposals = retentionDisposalIndex(events);
  const zero = () => Object.fromEntries(STATUSES.map(s => [s, 0])) as Record<AttemptStatus, number>;
  const byStatus = zero(), runCounts = new Map<string, Record<AttemptStatus, number>>(), attemptLines: string[] = [];
  let attemptBytes = 0;
  // One pass; only the projected row and counts outlive each raw record.
  for (const a of study.mode === "experiment" ? readAttemptRecords(dir) : []) {
    const line = JSON.stringify(attemptRow(a, disposals)) + "\n";
    attemptBytes += Buffer.byteLength(line);
    if (attemptBytes > maxFileBytes) throw new Error(`study export: attempts.jsonl would exceed ${maxFileBytes} bytes; nothing was written`);
    attemptLines.push(line);
    byStatus[a.status]++;
    let row = runCounts.get(a.run); if (!row) runCounts.set(a.run, row = zero()); row[a.status]++;
  }
  const byRun: Record<string, Record<AttemptStatus, number>> = Object.create(null);
  for (const [run, row] of [...runCounts].sort(([x], [y]) => x < y ? -1 : 1)) byRun[run] = row;
  const experiment = study.mode === "experiment", current = experiment ? readProtocol(dir) : undefined, rule = current ? readSelection(dir, current) : undefined;
  const investigate: Record<string, unknown> = {};
  if (rule && existsSync(join(dir, "runs", rule.run, "investigate.json"))) investigate[rule.run] = closedResult("investigate", () => readClosedInvestigation(dir));
  const reviewRows = reviews(events), judgeRows = judgments(events), protocol = study.mode === "experiment" ? readProtocol(dir) : undefined;
  const lines = (rows: unknown[]) => rows.map(r => JSON.stringify(r)).join("\n") + (rows.length ? "\n" : "");
  const paperEvidence = evidence(dir);
  const surveyEvidence = experiment ? [] : loadSurveyEvidence(dir).map(({ key, sha256 }) => ({ key, sha256 }));
  const files: Record<string, string> = {
    "ledger.jsonl": lines(events.map(reduceEvent)),
    "attempts.jsonl": attemptLines.join(""),
    "results.json": JSON.stringify({
      investigate,
      ...(judgeRows.length ? { judgments: judgeRows } : {}),
      ablate: experiment && existsSync(ablateResultPath(dir)) ? closedResult("ablate", () => readClosedAblate(dir)) : null,
      final: experiment && existsSync(finalResultPath(dir)) ? closedResult("final", () => readClosedFinal(dir)) : null,
    }, null, 2) + "\n",
    "reviews.jsonl": lines(reviewRows.map(({ sections: _s, openSections: _o, ...row }) => row)),
    "evidence.json": JSON.stringify(surveyEvidence.length ? { ...(paperEvidence ?? { kind: "survey-evidence-only" }), surveyEvidence } : paperEvidence, null, 2) + "\n",
  };
  const manifest: BundleManifest = {
    bundle: 1, formats: { ...FORMAT_VERSIONS }, studyIdSha256: sha256(study.id), mode: study.mode,
    protocolHash: protocol ? protocolHash(protocol) : null, sealBinding: study.mode === "experiment" ? designBinding(dir) ?? null : null,
    window: (() => { const ats = events.map(e => isoAt(e.at)).filter((v): v is string => v !== null); return { from: ats[0] ?? null, to: ats.at(-1) ?? null }; })(),
    counts: { attempts: attemptLines.length, byStatus, byRun, ledgerEvents: events.length, reviews: reviewRows.length, reviewSections: reviewSections(reviewRows, events), litQueries: intentSummary(events, loadCandidates(dir)) },
    files: Object.fromEntries(Object.entries(files).map(([name, text]) => [name, sha256(text)])),
  };
  files["manifest.json"] = JSON.stringify(manifest, null, 2) + "\n";
  return { files, manifest };
}

/** Read one locked study snapshot, then validate and publish without holding the study lock. */
export async function exportBundle(dirArg: string, options: { bundle: string; list?: boolean }, maxFileBytes = BUNDLE_FILE_BYTES): Promise<BundleManifest | BundleListing> {
  const dir = resolve(dirArg), target = resolve(options.bundle), inside = relative(realpathSync(dir), realTarget(target));
  if (inside === "" || (!(inside === ".." || inside.startsWith(".." + sep)) && !isAbsolute(inside))) throw new Error("study export: --bundle is inside the study directory; choose a directory outside the study");
  if (options.list) {
    await withLock(dir, () => openStudy(dir));
    return { bundle: options.bundle, files: [...BUNDLE_FILES], wouldWrite: true };
  }
  const { files, manifest } = await withLock(dir, () => readBundle(dir, maxFileBytes));
  scanBundle(files);
  for (const name of BUNDLE_FILES) assertWritable(files[name]!, maxFileBytes, `study export: ${name}; nothing was written`);
  emptyDir(target);
  for (const name of BUNDLE_FILES) writeAtomic(join(target, name), files[name]!, maxFileBytes);
  return manifest;
}

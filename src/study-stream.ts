import { readAttemptRecords, type AttemptStatus } from "./exp/attempts.ts";
import { loadCandidates } from "./lit/candidates.ts";
import { documentDecisions, referenceEligibility } from "./lit/documents.ts";
import { readStreamSettings } from "./paper/hygiene.ts";
import { readPaperPlanCheckSnapshot } from "./paper/plan.ts";
import { resolveClaimPassage, resolvePointEvidence } from "./paper/point-evidence.ts";
import { persistedTextMarker } from "./privacy.ts";
import { isoAt, reasonClass } from "./study-export.ts";
import { openStudy, parseLedger, readLedgerBytes, sha256, type LedgerEvent, type Mode } from "./study.ts";

const schema = "agent-research.study-stream/v1" as const;
const SNAPSHOT_TRIES = 3;
type Data =
  | { type: "study"; studyId: string; mode: Mode; question?: string }
  | { type: "attempt"; attemptId: string; run: string; state: AttemptStatus; startedAt: string | null; endedAt: string | null; outcome: string | null }
  | { type: "claim"; claimId: string; claimSha256: string; status: "planned" | "evidenced" | "unresolved" }
  | { type: "edge"; from: string; to: string; kind: "claim-evidence" | "claim-attempt" | "claim-reference" }
  | { type: "reference"; key: string; verified: boolean; grade?: "identifier" | "document"; verifiedAt?: string };
export type StreamRow = Data & { schema: typeof schema; private: boolean };
export type StreamTrailer = { type: "trailer"; schema: typeof schema; exported: number; nextCursor: string | null; incomplete: boolean; unchanged?: true };
export interface StudyStream { rows: StreamRow[]; trailer: StreamTrailer }

function screen(rows: StreamRow[]): void {
  for (const row of rows) {
    for (const [field, value] of Object.entries(row)) {
      const marker = persistedTextMarker(field) ?? (typeof value === "string" ? persistedTextMarker(value) : undefined);
      if (marker) throw new Error(`study stream: ${row.type}.${field} contains a ${marker}; remove the unsafe value before exporting`);
    }
  }
}

function snapshot(dirArg: string, events: LedgerEvent[]): StreamRow[] {
  const { dir, study } = openStudy(dirArg);
  const settings = readStreamSettings(dir);
  const rows: StreamRow[] = [];
  const add = (data: Data) => rows.push({ ...data, schema, private: settings.private });
  add({ type: "study", studyId: study.id, mode: study.mode, ...(settings.private ? {} : { question: study.question }) });
  if (study.mode === "experiment") {
    for (const attempt of readAttemptRecords(dir)) {
      if (attempt.studyId !== study.id) {
        const run = persistedTextMarker(attempt.run) ? "(name withheld)" : attempt.run;
        throw new Error(`study stream: attempt ${attempt.id} in run ${run} belongs to a different study; archive or remove that attempt record and retry`);
      }
      add({ type: "attempt", attemptId: attempt.id, run: attempt.run, state: attempt.status, startedAt: isoAt(attempt.startedAt),
        endedAt: isoAt(attempt.endedAt), outcome: reasonClass(attempt.reason, attempt.status) ?? null });
    }
  }

  const candidates = loadCandidates(dir), decisions = documentDecisions(events), eligible = referenceEligibility(events, decisions);
  const plan = readPaperPlanCheckSnapshot(dir, candidates, events)?.plan;
  const evidenceResolves = new Map<string, boolean>();
  for (const section of plan?.sections ?? []) {
    for (const point of section.points ?? []) {
      const evidence = new Set(point.evidence), passages = point.evidencePassages ?? [];
      const unresolved = [...evidence].some(ref => {
        if (!evidenceResolves.has(ref)) evidenceResolves.set(ref, resolvePointEvidence(dir, ref).resolved);
        return !evidenceResolves.get(ref);
      }) || passages.some(passage => !resolveClaimPassage(dir, candidates, passage.citekey, passage.passageId).resolved);
      const status = unresolved ? "unresolved" : evidence.size || passages.length ? "evidenced" : "planned";
      const from = point.id;
      add({ type: "claim", claimId: from, claimSha256: sha256(point.claim), status });
      for (const to of evidence) add({ type: "edge", from, to, kind: to.startsWith("attempt:") ? "claim-attempt" : "claim-evidence" });
      for (const key of new Set([...point.requires, ...passages.map(passage => passage.citekey)]))
        add({ type: "edge", from, to: `ref:${key}`, kind: "claim-reference" });
    }
  }
  for (const candidate of candidates) {
    const key = candidate.citekey;
    if (candidate.status !== "included" || typeof key !== "string" || !key) continue;
    const verified = eligible(candidate);
    const verifiedAt = verified ? isoAt(candidate.document ? decisions.get(candidate.id)?.at : candidate.verify?.checkedAt) : null;
    add({ type: "reference", key, verified, ...(verified ? { grade: candidate.document ? "document" : "identifier" } : {}),
      ...(verifiedAt === null ? {} : { verifiedAt }) });
  }
  return rows;
}

/** Compare the ledger around each bounded read without acquiring the study write lock.
 * Ponytail: file renames before a writer's ledger append can produce a mixed snapshot under the old cursor.
 * Readers that need transaction isolation would need a writer marker that brackets those renames and the append.
 */
export async function streamStudy(dir: string, options: { cursor?: string; signal?: AbortSignal } = {}): Promise<StudyStream> {
  const { cursor, signal } = options;
  if (cursor !== undefined && !/^v1:(?:0|[1-9][0-9]{0,7}):[0-9a-f]{64}$/.test(cursor))
    throw new Error("study stream: malformed --cursor; pass nextCursor from a complete study stream");
  const result = (rows: StreamRow[], nextCursor: string | null, incomplete: boolean, unchanged?: true): StudyStream => {
    screen(rows);
    return { rows, trailer: { type: "trailer", schema, exported: rows.length, nextCursor, incomplete, ...(unchanged ? { unchanged } : {}) } };
  };

  let last: StreamRow[] = [];
  for (let attempt = 0; attempt < SNAPSHOT_TRIES && !signal?.aborted; attempt++) {
    const before = readLedgerBytes(dir), hash = sha256(before);
    let events: LedgerEvent[], rows: StreamRow[];
    try {
      events = parseLedger(new TextDecoder("utf-8", { fatal: true }).decode(before));
      rows = snapshot(dir, events);
    } catch (error) {
      if (sha256(readLedgerBytes(dir)) !== hash) continue;
      throw error;
    }
    last = rows;
    // Yield to the CLI's signal handlers before validating and acknowledging the read.
    if (signal) await new Promise<void>(done => setImmediate(done));
    if (signal?.aborted) break;
    const after = readLedgerBytes(dir);
    if (before.length !== after.length || hash !== sha256(after)) continue;
    const nextCursor = `v1:${events.length}:${hash}`;
    if (cursor === nextCursor) {
      screen(rows);
      return result([], nextCursor, false, true);
    }
    return result(rows, nextCursor, false);
  }
  return result(last, null, true);
}

import { passageHash, readCard } from "../lit/cards.ts";
import { isVerified, type Candidate } from "../lit/candidates.ts";
import { ATTEMPT_BYTES, validateAttemptRecord, type Attempt } from "../exp/attempts.ts";
import { lstatSync, opendirSync } from "node:fs";
import { join } from "node:path";
import { openStudy, plain, readTextBounded } from "../study.ts";

interface EvidenceArtifact { sha256: string; bytes: number; retained?: { attemptId: string; stage: string; sha256: string } }
export interface PointEvidenceResolution { resolved: boolean; reason?: string; code?: "run-limit"; artifacts?: EvidenceArtifact[] }
/** Only typed local failure classes may become advice; never propagate a source's free-text error. */
export function pointEvidenceAdvice(resolution: PointEvidenceResolution): string {
  return resolution.code === "run-limit" ? "more than 4096 run directories; archive the study before checking point evidence" : "restore the referenced card or attempt record, or revise the point evidence";
}
class PointEvidenceBound extends Error {}
function physicalDirectory(file: string): boolean {
  try { const stat = lstatSync(file); if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("unsafe attempt directory"); return true; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return false; throw error; }
}
/** Read only the addressed payload; unrelated attempts never enter point planning or checking. */
function existingAttempt(dir: string, wanted: string): Attempt | undefined {
  const {study} = openStudy(dir), runs = join(dir, "runs");
  if (study.mode !== "experiment" || !physicalDirectory(runs)) return undefined;
  const directory = opendirSync(runs); let count = 0, found: Attempt | undefined;
  try {
    for (let entry = directory.readSync(); entry; entry = directory.readSync()) {
      if (++count > 4096) throw new PointEvidenceBound("point evidence: more than 4096 run directories; archive the study before checking point evidence");
      if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(entry.name)) throw new Error("unsafe run name");
      const run = join(runs, entry.name), attempts = join(run, "attempts");
      if (!physicalDirectory(run) || !physicalDirectory(attempts)) continue;
      const file = join(attempts, `${wanted}.json`);
      let raw: string;
      try {
        const stat = lstatSync(file);
        if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("unsafe attempt record");
        if (found) return undefined; // The address has no run component; duplicate matches are ambiguous.
        raw = readTextBounded(file, ATTEMPT_BYTES, {noFollow: true});
      }
      catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") continue; throw error; }
      found = validateAttemptRecord(JSON.parse(raw), entry.name, wanted);
      if (found.studyId !== study.id) return undefined;
    }
    return found;
  } finally { directory.closeSync(); }
}
function attemptArtifacts(attempt: Attempt): EvidenceArtifact[] {
  const files = (raw: unknown, retained?: EvidenceArtifact["retained"]): EvidenceArtifact[] => {
    if (!Array.isArray(raw)) return [];
    return raw.flatMap(output => plain(output) && typeof output.sha256 === "string" && /^[a-f0-9]{64}$/.test(output.sha256)
      && typeof output.bytes === "number" && Number.isSafeInteger(output.bytes) && output.bytes >= 0
      ? [{sha256: output.sha256, bytes: output.bytes, ...(retained ? {retained} : {})}] : []);
  };
  if (!attempt.pipeline) return files(attempt.outputs);
  return [
    ...files(attempt.stages.evaluator?.evidence?.outputs),
    ...attempt.pipeline.completed.flatMap(stage => files(stage.record.evidence?.outputs, stage.ref)),
  ];
}
/** Existence and record integrity only, never support, correctness or a successful outcome. */
export function resolvePointEvidence(dir: string, reference: string, includeArtifacts = false): PointEvidenceResolution {
  if (typeof reference !== "string" || Buffer.byteLength(reference) > 4096 || reference.includes("\0")) return {resolved: false, reason: "invalid local evidence address; use card:<paper-id> or attempt:<16-hex-id>"};
  try {
    if (reference.startsWith("card:")) {
      const id = reference.slice(5);
      if (!id || !readCard(dir, id)) return {resolved: false, reason: "extraction card is missing; record it with ares lit card before setting the plan"};
      return {resolved: true};
    }
    if (reference.startsWith("attempt:")) {
      const id = reference.slice(8);
      if (!/^[a-f0-9]{16}$/.test(id)) return {resolved: false, reason: "attempt address is invalid; select an id from ares attempt list"};
      const attempt = existingAttempt(dir, id);
      if (!attempt) return {resolved: false, reason: "attempt is missing, ambiguous or belongs to another source; select a current-study record from ares attempt list"};
      return {resolved: true, ...(includeArtifacts ? {artifacts: attemptArtifacts(attempt)} : {})};
    }
  } catch (error) {
    if (error instanceof PointEvidenceBound) return {resolved: false, code: "run-limit", reason: error.message};
    return {resolved: false, reason: "local evidence is missing, malformed or unsupported; restore its last valid card/attempt record and rerun ares paper check"};
  }
  return {resolved: false, reason: "unsupported evidence address; use only current-study card:<paper-id> or attempt:<16-hex-id>"};
}

export interface PassageResolution { resolved: boolean; reason?: string; cardId?: string; sha256?: string }
/**
 * A declared claim passage resolves only to a unique included, identifier-verified candidate whose study-owned card
 * holds that passage with a hash matching its whitespace-normalized quote. This is record integrity, never entailment.
 */
export function resolveClaimPassage(dir: string, candidates: readonly Candidate[], citekey: string, passageId: string): PassageResolution {
  const matches = candidates.filter(candidate => candidate.citekey === citekey);
  if (matches.length !== 1) return {resolved: false, reason: matches.length ? "its citation key is ambiguous; restore unique bibliography keys" : "its citation key names no candidate; add and verify the reference or revise evidencePassages"};
  const candidate = matches[0]!;
  if (candidate.status !== "included" || !isVerified(candidate)) return {resolved: false, reason: "its reference is not included and identifier-verified; run ares lit screen and ares lit verify, or revise evidencePassages"};
  let card: ReturnType<typeof readCard>;
  try { card = readCard(dir, candidate.id); }
  catch { return {resolved: false, reason: "its extraction card is unreadable or a passage hash does not match its quote; record the card again with ares lit card"}; }
  if (!card) return {resolved: false, reason: "its reference has no extraction card; record one with passages using ares lit card"};
  if (card.reused) return {resolved: false, reason: "its card was reused from the vault and reused cards never count as support; record a study-owned card with ares lit card"};
  const passage = card.passages?.find(entry => entry.id === passageId);
  if (!passage) return {resolved: false, reason: "the card has no passage with that id; add it to the card with ares lit card or revise evidencePassages"};
  if (passageHash(passage.quote) !== passage.sha256) return {resolved: false, reason: "the recorded passage hash does not match its quote; record the card again with ares lit card"};
  return {resolved: true, cardId: candidate.id, sha256: passage.sha256};
}

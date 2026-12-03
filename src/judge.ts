import { boundedText, commit, onlyKeys, openStudy, plain, type Actor } from "./study.ts";
import { parseArevExchange, type ArevProvenance } from "./paper/arev-receipt.ts";
import { parseRubricContrast, parseRubricScores, readRubric, rubricBlockingFailures, validateActiveScores, type RubricScores } from "./rubric.ts";

interface JudgeSubject { kind: "attempt" | "dataset"; sha256: string }
export interface JudgeRecord extends RubricScores {
  v: 1;
  subject: JudgeSubject;
  reviewerId: string;
  modelFamily: string;
  familyAttestation: "runner-recorded" | "self-reported";
  arev?: ArevProvenance;
  blockingFailures: string[];
}

function invalid(reason: string): never {
  throw new Error(`judge record: ${reason}. Correct the grading form and rerun ares judge record`);
}
function object(raw: unknown, keys: readonly string[], field: string): Record<string, unknown> {
  if (!plain(raw)) invalid(`${field} must be an object`);
  try { onlyKeys(raw, keys, field); }
  catch (error) { invalid(error instanceof Error ? error.message : `${field} has unknown fields`); }
  return raw;
}
function subject(raw: unknown): JudgeSubject {
  const { kind, sha256 } = object(raw, ["kind", "sha256"], "subject");
  if (kind !== "attempt" && kind !== "dataset") invalid("subject.kind must be attempt or dataset");
  if (typeof sha256 !== "string" || !/^[a-f0-9]{64}$/.test(sha256)) invalid("subject.sha256 must be a lowercase SHA-256 digest");
  return { kind, sha256 };
}
function reviewer(raw: unknown) {
  const value = object(raw, ["id", "modelFamily"], "reviewer");
  try {
    return { reviewerId: boundedText(value.id, "reviewer.id", 128), modelFamily: boundedText(value.modelFamily, "reviewer.modelFamily", 128).toLowerCase() };
  } catch { return invalid("reviewer.id and reviewer.modelFamily must be nonblank text of at most 128 characters"); }
}

/** Caller holds the study lock. The envelope describes the runner's record and is not a signature. */
export function recordJudge(dirArg: string, raw: unknown, actor: Actor): JudgeRecord {
  const fromArev = plain(raw) && Object.hasOwn(raw, "arev");
  const form = object(raw, fromArev
    ? ["v", "subject", "arev", "contrast"]
    : ["v", "subject", "reviewer", "rubricSha256", "rubricScores", "contrast"], "form");
  if (form.v !== 1) invalid("expected form version 1");
  const graded = subject(form.subject);
  let scores: RubricScores | undefined;
  let identity: ReturnType<typeof reviewer>;
  let familyAttestation: JudgeRecord["familyAttestation"] = "self-reported";
  let arev: ArevProvenance | undefined;
  if (fromArev) {
    const exchange = parseArevExchange(form.arev, "rubric");
    const contrast = Object.hasOwn(form, "contrast") ? parseRubricContrast(form.contrast) : undefined;
    const contracts = exchange.subjects.filter(entry => entry.role === "contract");
    const artifacts = exchange.subjects.filter(entry => entry.role === "artifact");
    const expected = new Set(contrast ? [contrast.baselineSha256, contrast.armSha256] : [graded.sha256]);
    if (contracts.length !== 1) invalid("arev receipt needs exactly one rubric contract subject");
    if (artifacts.length !== expected.size || new Set(artifacts.map(entry => entry.sha256)).size !== expected.size ||
        artifacts.some(entry => !expected.has(entry.sha256))) invalid("arev artifact subjects must match exactly the graded artifact digests");
    scores = parseRubricScores({ rubricSha256: contracts[0]!.sha256, rubricScores: exchange.rubricScores, ...(contrast ? { contrast } : {}) });
    identity = reviewer({ id: exchange.reviewer.id, modelFamily: exchange.reviewer.modelFamily });
    familyAttestation = exchange.familyAttestation;
    arev = exchange.provenance;
  } else {
    scores = parseRubricScores(form);
    identity = reviewer(form.reviewer);
  }
  if (scores?.contrast && scores.contrast.armSha256 !== graded.sha256) invalid("contrast.armSha256 must match subject.sha256");
  const { dir } = openStudy(dirArg), active = readRubric(dir);
  if (!active || !scores) invalid("an active rubric and complete scores are required. Set the rubric with ares rubric set and submit its scores");
  validateActiveScores(active, scores);
  const record: JudgeRecord = {
    v: 1, subject: graded, ...identity, familyAttestation, ...scores,
    ...(arev ? { arev } : {}), blockingFailures: rubricBlockingFailures(active, scores),
  };
  commit(dir, [], [{ actor, type: "judge.recorded", data: { ...record } }]);
  return record;
}

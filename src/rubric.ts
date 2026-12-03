import { join } from "node:path";
import { boundedText, commit, onlyKeys, openStudy, physicalDirectory, plain, readBytesBounded, readLedger, sha256, type Actor, type LedgerEvent } from "./study.ts";

export const RUBRIC_BYTES = 65_536;
const RUBRIC_LIMIT = 20;
type Scale = "binary" | "ordinal-1-5";
interface Criterion { id: string; description: string; scale: Scale; blocking?: boolean }
export interface Rubric { v: 1; criteria: Criterion[] }
export interface RubricScore { id: string; score: boolean | number }
type Side = "baseline" | "arm";
type Verdict = "first" | "second" | "tie";
interface Presentation { first: Side; verdict: Verdict }
export interface RubricContrast {
  basis: "blinded-judgment";
  baselineSha256: string;
  armSha256: string;
  outcome: "improved" | "regressed" | "unchanged" | "inconclusive";
  presentations: Presentation[];
}
export interface RubricScores { rubricSha256: string; rubricScores: RubricScore[]; contrast?: RubricContrast }
interface ActiveRubric { rubric: Rubric; sha256: string }

function invalid(reason: string): never {
  throw new Error(`rubric: ${reason}. Correct the rubric or grading input and retry`);
}
function object(raw: unknown, keys: readonly string[], field: string): Record<string, unknown> {
  if (!plain(raw)) invalid(`${field} must be an object`);
  try { onlyKeys(raw, keys, field); }
  catch (error) { invalid(error instanceof Error ? error.message : `${field} has unknown fields`); }
  return raw;
}
function criterionId(value: unknown): string {
  if (typeof value !== "string" || value.length > 64 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value)) invalid("criterion id must be a 1..64 character lowercase hyphenated slug");
  return value;
}
function hash(value: unknown, field: string): string {
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value)) invalid(`${field} must be a lowercase SHA-256 digest`);
  return value;
}
function list(raw: unknown, field: string): unknown[] {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > RUBRIC_LIMIT) invalid(`${field} must contain 1..${RUBRIC_LIMIT} entries`);
  return raw;
}
function uniqueId(value: unknown, seen: Set<string>): string {
  const id = criterionId(value);
  if (seen.has(id)) invalid(`duplicate criterion ${id}`);
  seen.add(id);
  return id;
}

export function validateRubric(raw: unknown): Rubric {
  const row = object(raw, ["v", "criteria"], "rubric");
  if (row.v !== 1) invalid("unsupported version. Use a reader supporting the stored rubric version");
  const seen = new Set<string>();
  const criteria = list(row.criteria, "criteria").map((entry): Criterion => {
    const value = object(entry, ["id", "description", "scale", "blocking"], "criterion");
    const id = uniqueId(value.id, seen);
    let description: string;
    try { description = boundedText(value.description, "criterion.description", 500); }
    catch { return invalid("criterion description must be nonblank text of at most 500 characters"); }
    const { scale, blocking } = value;
    if (scale !== "binary" && scale !== "ordinal-1-5") invalid("criterion scale must be binary or ordinal-1-5");
    if (blocking !== undefined && typeof blocking !== "boolean") invalid("criterion blocking must be boolean");
    return { id, description, scale, ...(blocking === undefined ? {} : { blocking }) };
  });
  return { v: 1, criteria };
}

const unreadable = () => new Error("rubric: design/rubric.json is unreadable, unsafe or inconsistent with rubric.set. Restore the last committed regular rubric file before retrying");
export function readRubric(dir: string, events?: LedgerEvent[]): ActiveRubric | undefined {
  const receipt = (events ?? readLedger(dir)).findLast(event => event.type === "rubric.set");
  const design = join(dir, "design");
  let bytes: Buffer;
  try {
    if (!physicalDirectory(design, unreadable)) {
      if (!receipt) return undefined;
      throw unreadable();
    }
    bytes = readBytesBounded(join(design, "rubric.json"), RUBRIC_BYTES, { noFollow: true });
  } catch (error) {
    if (!receipt && (error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw unreadable();
  }
  const digest = sha256(bytes);
  if (receipt?.data.sha256 !== digest) throw unreadable();
  let raw: unknown;
  try { raw = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); } catch { throw unreadable(); }
  return { rubric: validateRubric(raw), sha256: digest };
}

/** Caller holds the study lock. Identical rules keep the current assessment binding. */
export function setRubric(dirArg: string, raw: unknown, actor: Actor): ActiveRubric & { changed: boolean } {
  const { dir } = openStudy(dirArg);
  const rubric = validateRubric(raw);
  const previous = readRubric(dir);
  const text = JSON.stringify(rubric, null, 2) + "\n", digest = sha256(text);
  const changed = previous?.sha256 !== digest;
  if (changed) commit(dir, [[join(dir, "design", "rubric.json"), text, RUBRIC_BYTES]], [{ actor, type: "rubric.set", data: { sha256: digest } }]);
  return { rubric, sha256: digest, changed };
}

export function parseRubricContrast(raw: unknown): RubricContrast {
  const value = object(raw, ["basis", "baselineSha256", "armSha256", "outcome", "presentations"], "contrast");
  if (value.basis !== "blinded-judgment") invalid("contrast needs basis: blinded-judgment");
  const baselineSha256 = hash(value.baselineSha256, "contrast.baselineSha256"), armSha256 = hash(value.armSha256, "contrast.armSha256");
  if (baselineSha256 === armSha256) invalid("contrast requires two different artifact digests");
  if (!Array.isArray(value.presentations) || value.presentations.length !== 2) invalid("contrast requires two swapped presentations");
  const presentations = value.presentations.map((item): Presentation => {
    const { first, verdict } = object(item, ["first", "verdict"], "presentation");
    if (first !== "baseline" && first !== "arm") invalid("presentation first must be baseline or arm");
    if (verdict !== "first" && verdict !== "second" && verdict !== "tie") invalid("presentation verdict must be first, second or tie");
    return { first, verdict };
  });
  if (presentations[0]!.first === presentations[1]!.first) invalid("presentations must alternate which artifact is first");
  const [first, second] = presentations.map(({ first, verdict }) =>
    verdict === "tie" ? "tie" : verdict === "first" ? first : first === "baseline" ? "arm" : "baseline");
  const outcome = first !== second ? "inconclusive" : first === "arm" ? "improved" : first === "baseline" ? "regressed" : "unchanged";
  if (value.outcome !== outcome) invalid(`swapped presentations require outcome: ${outcome}`);
  return { basis: "blinded-judgment", baselineSha256, armSha256, outcome, presentations };
}

export function parseRubricScores(raw: Record<string, unknown>): RubricScores | undefined {
  if (!["rubricSha256", "rubricScores", "contrast"].some(field => Object.hasOwn(raw, field))) return undefined;
  const rubricSha256 = hash(raw.rubricSha256, "rubricSha256");
  const seen = new Set<string>();
  const rubricScores = list(raw.rubricScores, "rubricScores").map((entry): RubricScore => {
    const value = object(entry, ["id", "score"], "rubric score");
    const id = uniqueId(value.id, seen), score = value.score;
    if (typeof score !== "boolean" && (typeof score !== "number" || !Number.isInteger(score) || score < 1 || score > 5)) invalid(`score for ${id} must be boolean or an integer from 1 to 5`);
    return { id, score };
  });
  return { rubricSha256, rubricScores, ...(Object.hasOwn(raw, "contrast") ? { contrast: parseRubricContrast(raw.contrast) } : {}) };
}

export function validateActiveScores(active: ActiveRubric | undefined, scores: RubricScores | undefined): void {
  if (!active && !scores) return;
  if (!active) invalid("no active rubric. Run ares rubric set before submitting scores");
  if (!scores || scores.rubricSha256 !== active.sha256) invalid("scores must bind the active rubricSha256. Run ares rubric show and score the current criteria");
  const byId = new Map(scores.rubricScores.map(row => [row.id, row.score]));
  for (const criterion of active.rubric.criteria) {
    const score = byId.get(criterion.id);
    if (score === undefined) invalid(`missing score for criterion ${criterion.id}`);
    if (criterion.scale === "binary" ? typeof score !== "boolean" : typeof score !== "number" || !Number.isInteger(score) || score < 1 || score > 5) {
      invalid(`score for ${criterion.id} must use its ${criterion.scale} scale`);
    }
  }
  if (byId.size !== active.rubric.criteria.length || byId.size !== scores.rubricScores.length) invalid("scores must contain exactly the active rubric's criterion ids");
}

export function rubricBlockingFailures(active: ActiveRubric, scores: RubricScores): string[] {
  const byId = new Map(scores.rubricScores.map(row => [row.id, row.score]));
  return active.rubric.criteria.filter(criterion => {
    if (!criterion.blocking) return false;
    const score = byId.get(criterion.id);
    return !(score === true || typeof score === "number" && score >= 3);
  }).map(criterion => criterion.id);
}

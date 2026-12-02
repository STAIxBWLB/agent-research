import { lstatSync } from "node:fs";
import { join } from "node:path";
import { commit, openStudy, physicalDirectory, plain, readTextBounded, type Actor } from "../study.ts";
import { markdownHeadings } from "./headings.ts";

export const EVIDENCE_TYPES = ["interview", "document", "case-record", "observation"] as const;
export const EVIDENCE_GRADES = ["direct-interview", "indirect-statement", "literature", "practitioner-experience"] as const;
type Grade = typeof EVIDENCE_GRADES[number];
export interface SurveyEvidenceRecord {
  key: string;
  type: typeof EVIDENCE_TYPES[number];
  grade: Grade;
  sha256: string;
  restricted: boolean;
}
const MAX_RECORDS = 1000, MAX_BYTES = 512 * 1024;
export const SURVEY_EVIDENCE_KEY = /^ev:[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const isSurveyEvidenceKey = (key: string): boolean => key.startsWith("ev:");
const file = (dir: string) => join(dir, "paper", "survey-evidence.json");
const restore = () => new Error("survey evidence registry is invalid, unreadable, linked or oversized; restore a physical bounded v1 paper/survey-evidence.json");

function record(value: unknown, error: () => Error): SurveyEvidenceRecord {
  if (!plain(value) || Object.keys(value).length !== 5 || typeof value.key !== "string" ||
      value.key.length > 51 || !SURVEY_EVIDENCE_KEY.test(value.key) ||
      !EVIDENCE_TYPES.includes(value.type as SurveyEvidenceRecord["type"]) ||
      !EVIDENCE_GRADES.includes(value.grade as Grade) ||
      typeof value.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(value.sha256) ||
      typeof value.restricted !== "boolean") throw error();
  return { key: value.key, type: value.type as SurveyEvidenceRecord["type"], grade: value.grade as Grade, sha256: value.sha256, restricted: value.restricted };
}

/** Missing is empty. Existing entries must be physical, bounded and valid before use. */
export function loadSurveyEvidence(dir: string): SurveyEvidenceRecord[] {
  const path = file(dir);
  try { lstatSync(path); } catch (error) {
    if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return [];
    throw restore();
  }
  if (!physicalDirectory(join(dir, "paper"), restore)) throw restore();
  let input: unknown;
  try { input = JSON.parse(readTextBounded(path, MAX_BYTES, { noFollow: true })); } catch { throw restore(); }
  if (!plain(input) || Object.keys(input).length !== 2 || input.v !== 1 ||
      !Array.isArray(input.records) || input.records.length > MAX_RECORDS) throw restore();
  const records = input.records.map(row => record(row, restore));
  if (new Set(records.map(row => row.key)).size !== records.length) throw restore();
  return records;
}

export function requireSurveyEvidence(dir: string): void {
  if (openStudy(dir).study.mode !== "survey")
    throw new Error("evidence registry requires survey mode; use a survey study with ares evidence");
}

/** Caller holds the study lock. */
export function addSurveyEvidence(dir: string, input: unknown, actor: Actor): SurveyEvidenceRecord {
  requireSurveyEvidence(dir);
  const item = record(input, () => new Error("invalid survey evidence record; supply key (ev:slug), type, grade, a lowercase SHA-256 and boolean restricted"));
  physicalDirectory(join(dir, "paper"), restore);
  const records = loadSurveyEvidence(dir);
  if (records.some(row => row.key === item.key)) throw new Error("survey evidence key already exists; choose a new ev:slug for another record");
  if (records.length >= MAX_RECORDS) throw new Error("survey evidence registry reached 1,000 records; register additional records in another survey study");
  records.push(item);
  const { key, sha256 } = item;
  commit(dir, [[file(dir), JSON.stringify({ v: 1, records }, null, 2) + "\n", MAX_BYTES]], [{ actor, type: "survey.evidence.added", data: { key, sha256 } }]);
  return item;
}

export function evidenceGradeMix(manuscript: string, headingHidden: Uint8Array, citations: readonly { start: number; key: string }[], evidence: ReadonlyMap<string, SurveyEvidenceRecord>) {
  if (!evidence.size) return [];
  const headings = markdownHeadings(manuscript, headingHidden);
  const sections = new Map<number, { section: string[]; counts: Record<Grade, number>; keys: Set<string> }>();
  let index = -1;
  for (const citation of citations) {
    while (headings[index + 1] && headings[index + 1]!.start <= citation.start) index++;
    const item = evidence.get(citation.key);
    if (!item) continue;
    let row = sections.get(index);
    if (!row) {
      row = { section: headings[index]?.path ?? [], counts: { "direct-interview": 0, "indirect-statement": 0, literature: 0, "practitioner-experience": 0 }, keys: new Set() };
      sections.set(index, row);
    }
    if (!row.keys.has(citation.key)) {
      row.keys.add(citation.key);
      row.counts[item.grade]++;
    }
  }
  return [...sections.values()].map(({section, counts}) => ({ section, counts }));
}

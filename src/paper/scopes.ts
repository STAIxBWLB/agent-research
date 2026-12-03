import { citationOccurrences } from "../lit/cite.ts";
import { isVerified, type Candidate } from "../lit/candidates.ts";
import { markdownHeadings } from "./headings.ts";
import { candidateKeys, paperCitationIssue, type PaperPlan } from "./plan.ts";

export const SCOPE_CODES = ["out-of-scope-citation", "unplanned-section", "unrouted-reference", "ineligible-plan-citation"] as const;
export type ScopeFindingCode = typeof SCOPE_CODES[number];
export interface PaperPlanHit {
  code: ScopeFindingCode;
  severity: "blocking" | "warning";
  section?: string[];
  sectionId?: string;
  pointId?: string;
  citekey?: string;
  start: number;
  end: number;
  message: string;
}

/** Check literal routing and current eligibility. citationText must preserve the original manuscript's UTF-16 offsets. */
export function paperPlanFindings(manuscript: string, headingHidden: Uint8Array, citationText: string, plan: PaperPlan, candidates: Candidate[], eligible = isVerified, evidenceKeys?: ReadonlySet<string>): PaperPlanHit[] {
  if (citationText.length !== manuscript.length) throw new Error("paper citation scopes: masked citation text changed source offsets; pass offset-preserving citationText before checking the plan");
  const headings = markdownHeadings(manuscript, headingHidden), hits: PaperPlanHit[] = [];
  const sections = new Map(plan.sections.map(section => [section.heading, {id: section.id, cites: new Set(section.cites)}]));
  const routed = new Set(plan.sections.flatMap(section => section.cites));
  for (const heading of headings) if (heading.level === 2 && !sections.has(heading.rawText)) hits.push({
    code: "unplanned-section", severity: "warning", section: heading.path, start: heading.start, end: heading.end,
    message: "level-2 heading is not declared in the paper plan; add its intended section with paper plan set or revise the manuscript heading",
  });
  let cursor = 0, scope: {id: string; cites: Set<string>} | undefined, section: string[] = [];
  for (const citation of citationOccurrences(citationText)) {
    while (cursor < headings.length && headings[cursor]!.start <= citation.start) {
      const heading = headings[cursor++]!;
      section = heading.path;
      const boundary = sections.get(heading.rawText);
      if (boundary) scope = boundary;
    }
    if (scope && !scope.cites.has(citation.key)) hits.push({
      code: "out-of-scope-citation", severity: "blocking", section, sectionId: scope.id, start: citation.start, end: citation.end,
      message: `citation @${citation.key.slice(0, 80)} is outside section ${scope.id}'s declared scope; route the ${evidenceKeys?.has(citation.key) ? "registered evidence" : "verified reference"} explicitly with paper plan set or revise this citation`,
    });
  }
  const byKey = candidateKeys(candidates), byHeading = new Map(headings.map(heading => [heading.rawText, heading]));
  const eligibility = new Map<string, string | undefined>();
  for (const section of plan.sections) {
    const heading = byHeading.get(section.heading);
    const pointsByKey = new Map<string, string[]>();
    for (const point of section.points ?? []) for (const key of point.requires) {
      const pointIds = pointsByKey.get(key);
      if (pointIds) pointIds.push(point.id);
      else pointsByKey.set(key, [point.id]);
    }
    for (const citekey of section.cites) {
      if (!eligibility.has(citekey)) eligibility.set(citekey, paperCitationIssue(citekey, byKey, eligible, evidenceKeys));
      const issue = eligibility.get(citekey);
      if (!issue) continue;
      for (const pointId of pointsByKey.get(citekey) ?? [undefined]) hits.push({
        code: "ineligible-plan-citation", severity: "blocking", sectionId: section.id, citekey,
        ...(pointId ? { pointId } : {}), ...(heading ? { section: heading.path } : {}),
        start: heading?.start ?? 0, end: heading?.end ?? 0,
        message: `section ${section.id}${pointId ? ` point ${pointId}` : ""} has an ineligible plan key @${citekey.slice(0, 80)}: ${issue}`,
      });
    }
  }
  const seen = new Set<string>();
  for (const candidate of candidates) {
    if (candidate.status !== "included" || seen.has(candidate.id)) continue;
    seen.add(candidate.id);
    const key = typeof candidate.citekey === "string" ? candidate.citekey : undefined;
    if (key && routed.has(key) && eligible(candidate)) continue;
    hits.push({code: "unrouted-reference", severity: "warning", start: 0, end: 0,
      message: `included reference ${(key ?? candidate.id).slice(0, 80)} has no valid section routing; verify it and assign its key explicitly with paper plan set`});
  }
  return hits.sort((a, b) => a.start - b.start || a.code.localeCompare(b.code));
}

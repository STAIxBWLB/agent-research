import { onlyKeys, plain } from "../study.ts";
import { REVIEW_KINDS, validateReview, type ReviewReport } from "./review.ts";

export const AREV_INPUT_BYTES = 1024 * 1024;
export interface ArevProvenance { packetId: string; ledgerEntrySha256: string }
interface ArevFinding { id: string; severity: string; kind?: string; text?: string }
interface ArevAttestation { packetSha256: string; host: string; model: string; started: "run" }
export type FamilyAttestation = "runner-recorded" | "self-reported";
interface ArevExchange {
  provenance: ArevProvenance;
  subjects: { path: string; role: string; sha256: string }[];
  reviewer: { id: string; modelFamily: string; model?: string; started: string; sameFamilyFallback: boolean };
  findings: ArevFinding[];
  familyAttestation: FamilyAttestation;
  rubricScores?: { id: string; score: boolean | number }[];
}
export interface ArevReceipt extends ArevExchange { buildSha256: string }

function bad(reason: string): never {
  throw new Error(`review arev: ${reason}; re-export the record with arev export --to ares --record ID or correct the sidecar, then retry`);
}
function object(value: unknown, keys: readonly string[], field: string): Record<string, unknown> {
  if (!plain(value)) bad(`${field} must be an object`);
  try { onlyKeys(value, keys, field); }
  catch (error) { bad(error instanceof Error ? error.message : `${field} has unknown fields`); }
  return value;
}
function string(value: unknown, field: string, max = 4096): string {
  if (typeof value !== "string" || !value.trim() || Buffer.byteLength(value) > max) bad(`${field} must be nonblank text of at most ${max} bytes`);
  return value;
}
function hash(value: unknown, field: string): string {
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value)) bad(`${field} must be a lowercase SHA-256 hash`);
  return value;
}
function choice<T extends string>(value: unknown, choices: readonly T[], field: string): T {
  if (!choices.includes(value as T)) bad(`${field} must be one of ${choices.join(", ")}`);
  return value as T;
}
function array(value: unknown, field: string, max: number): unknown[] {
  if (!Array.isArray(value) || value.length > max) bad(`${field} must be an array of at most ${max} entries`);
  return value;
}

const SELECTOR_FIELDS: Record<string, readonly string[]> = {
  lineRange: ["startLine", "endLine"], textQuote: ["exact", "prefix", "suffix"], diffHunk: ["hunkHeader"],
  structural: ["scheme", "ref"], region: ["x", "y", "width", "height", "page"], page: ["page", "rect"],
};
function validateAnchor(value: unknown) {
  const anchor = object(value, ["path", "side", "contentHash", "projection", "selectors"], "finding.anchor");
  string(anchor.path, "anchor.path");
  if (anchor.side !== undefined) choice(anchor.side, ["base", "head"], "anchor.side");
  if (anchor.contentHash !== undefined) hash(anchor.contentHash, "anchor.contentHash");
  if (anchor.projection !== undefined) {
    const projection = object(anchor.projection, ["name", "version"], "anchor.projection");
    string(projection.name, "projection.name");
    string(projection.version, "projection.version");
  }
  const selectors = array(anchor.selectors, "anchor.selectors", 4);
  if (!selectors.length) bad("anchor.selectors must contain at least one selector");
  for (const value of selectors) {
    const raw = plain(value) ? value : {};
    const kind = choice(raw.kind, Object.keys(SELECTOR_FIELDS), "selector.kind");
    const keys = SELECTOR_FIELDS[kind]!;
    const selector = object(value, ["kind", ...keys], "anchor.selector");
    for (const key of keys) {
      const field = selector[key];
      if (kind === "textQuote" || kind === "diffHunk" || kind === "structural") {
        if (typeof field !== "string") bad(`selector.${key} must be text`);
      } else if (key === "rect") {
        if (field !== undefined && (!Array.isArray(field) || field.length !== 4 || !field.every(Number.isFinite))) bad("selector.rect must contain four numbers");
      } else if (!(kind === "region" && key === "page" && field === undefined) && !Number.isFinite(field)) {
        bad(`selector.${key} must be a number`);
      }
    }
  }
}

function parseFinding(value: unknown): ArevFinding {
  const finding = object(value, ["id", "pass", "severity", "path", "disposition", "rationale", "reopen_reason", "anchor", "state", "boundary", "blocker", "origin", "kind", "text", "evidence"], "finding");
  const id = string(finding.id, "finding.id", 128);
  const severity = choice(finding.severity, ["blocking", "important", "advisory", "nit"], "finding.severity");
  choice(finding.pass, ["bugs", "security", "compliance"], "finding.pass");
  choice(finding.disposition, ["open", "fixed", "false_positive", "accepted"], "finding.disposition");
  if (finding.state !== undefined) choice(finding.state, ["confirmed", "needs_validation"], "finding.state");
  if (finding.origin !== undefined) choice(finding.origin, ["introduced", "pre_existing"], "finding.origin");
  for (const key of ["path", "rationale", "reopen_reason", "blocker"]) {
    if (finding[key] !== undefined && typeof finding[key] !== "string") bad(`finding.${key} must be text`);
  }
  if (finding.evidence !== undefined && !array(finding.evidence, "finding.evidence", 200).every(item => typeof item === "string")) bad("finding.evidence must contain text");
  if (finding.boundary !== undefined) {
    const keys = ["principal", "control", "resource", "result"];
    const boundary = object(finding.boundary, keys, "finding.boundary");
    for (const key of keys) string(boundary[key], `boundary.${key}`);
  }
  if (finding.anchor !== undefined) validateAnchor(finding.anchor);
  const kind = finding.kind === undefined ? undefined : string(finding.kind, "finding.kind", 128);
  const text = finding.text === undefined ? undefined : string(finding.text, "finding.text");
  return { id, severity, ...(kind === undefined ? {} : { kind }), ...(text === undefined ? {} : { text }) };
}

/** Validate arev's v1 single-record exchange and project the fields consumed by paper review. */
export function parseArevExchange(raw: unknown, profile: "paper" | "rubric"): ArevExchange {
  const receipt = object(raw, ["v", "packetId", "profile", "subjectHashes", "reviewer", "attestation", "findings", "rubricScores", "ledgerEntrySha256"], "receipt");
  if (receipt.v !== 1) bad("unsupported receipt version, expected 1");
  choice(receipt.profile, [profile], "receipt.profile");
  const provenance = { packetId: hash(receipt.packetId, "packetId"), ledgerEntrySha256: hash(receipt.ledgerEntrySha256, "ledgerEntrySha256") };
  const subjects = array(receipt.subjectHashes, "subjectHashes", 500).map(value => {
    const row = object(value, ["path", "role", "sha256"], "subjectHashes entry");
    return { path: string(row.path, "subject path"), role: choice(row.role, ["artifact", "evidence", "contract", "source:material", "source:vault", "source:instructions"], "subject role"), sha256: hash(row.sha256, "subject sha256") };
  });
  const reviewer = object(receipt.reviewer, ["id", "modelFamily", "model", "started", "sameFamilyFallback"], "reviewer");
  const model = reviewer.model === undefined ? undefined : string(reviewer.model, "reviewer.model");
  const started = choice(reviewer.started, ["self", "manual", "run"], "reviewer.started");
  if (typeof reviewer.sameFamilyFallback !== "boolean") bad("reviewer.sameFamilyFallback must be a boolean");
  const id = string(reviewer.id, "reviewer.id", 128), modelFamily = string(reviewer.modelFamily, "reviewer.modelFamily", 128);
  let attestation: ArevAttestation | undefined;
  if (receipt.attestation !== undefined) {
    const value = object(receipt.attestation, ["packetSha256", "host", "model", "started"], "attestation");
    attestation = { packetSha256: hash(value.packetSha256, "attestation.packetSha256"), host: string(value.host, "attestation.host"), model: string(value.model, "attestation.model"), started: choice(value.started, ["run"], "attestation.started") };
  }
  if (attestation && (started !== attestation.started || id !== attestation.host || model !== attestation.model || modelFamily !== attestation.host)) {
    bad("attestation host, model or run status disagrees with the runner reviewer fields");
  }
  const rubricScores = receipt.rubricScores === undefined ? undefined : array(receipt.rubricScores, "rubricScores", 500).map(value => {
    const score = object(value, ["id", "score"], "rubric score");
    const id = string(score.id, "rubric score id");
    if (typeof score.score !== "boolean" && (typeof score.score !== "number" || !Number.isInteger(score.score) || score.score < 1 || score.score > 5)) bad("rubric score must be boolean or an integer from 1 to 5");
    return { id, score: score.score };
  });
  return { provenance, subjects,
    reviewer: { id, modelFamily, ...(model === undefined ? {} : { model }), started, sameFamilyFallback: reviewer.sameFamilyFallback },
    findings: array(receipt.findings, "findings", 200).map(parseFinding), familyAttestation: attestation ? "runner-recorded" : "self-reported",
    ...(rubricScores === undefined ? {} : { rubricScores }) };
}
export function parseArevReceipt(raw: unknown): ArevReceipt {
  const exchange = parseArevExchange(raw, "paper");
  const evidence = exchange.subjects.filter(row => row.role === "evidence" && row.path === "paper/build/evidence.json");
  if (evidence.length !== 1) bad("subjectHashes must contain exactly one evidence entry for paper/build/evidence.json");
  return { ...exchange, buildSha256: evidence[0]!.sha256 };
}

export function convertArevReview(receipt: ArevReceipt, rawSidecar: unknown, checklist: unknown): ReviewReport {
  const sidecar = rawSidecar === undefined ? {} : object(rawSidecar, ["checklist", "readback", "findings", "rubricSha256", "rubricScores", "contrast"], "sidecar");
  if (sidecar.checklist !== undefined && checklist !== undefined) bad("pass the checklist once, in the sidecar or with --checklist");
  const selectedChecklist = checklist === undefined ? sidecar.checklist : checklist;
  if (selectedChecklist === undefined) bad("checklist is required, in the sidecar or with --checklist PATH");
  const byId = new Map(receipt.findings.map(item => [item.id, item]));
  const details = new Map<string, Record<string, unknown>>();
  if (sidecar.findings !== undefined) {
    if (!plain(sidecar.findings)) bad("sidecar.findings must be an object keyed by original finding id");
    for (const [id, raw] of Object.entries(sidecar.findings)) {
      if (!byId.has(id)) bad("sidecar.findings contains an id absent from the receipt");
      const item = object(raw, ["kind", "location"], "sidecar finding");
      if (item.kind !== undefined) choice(item.kind, REVIEW_KINDS, "sidecar finding kind");
      if (item.location !== undefined) string(item.location, "sidecar finding location", 4000);
      details.set(id, item);
    }
  }
  const ids = new Set<string>();
  const findings = receipt.findings.map(finding => {
    const id = finding.id.replaceAll(":", "-"), item = details.get(finding.id);
    if (ids.has(id)) bad("finding ids collide after replacing colons with hyphens");
    ids.add(id);
    if (finding.text === undefined) bad("finding has no text to import");
    return { id, kind: finding.kind === "unsupported-claim" ? finding.kind : item?.kind ?? "other",
      location: item?.location ?? "manuscript", text: finding.text, blocking: finding.severity === "blocking" || finding.severity === "important" };
  });
  return validateReview({ v: 1, reviewer: { id: receipt.reviewer.id, modelFamily: receipt.reviewer.modelFamily }, buildSha256: receipt.buildSha256,
    checklist: selectedChecklist, findings,
    ...(sidecar.rubricSha256 === undefined ? {} : { rubricSha256: sidecar.rubricSha256 }),
    ...(sidecar.rubricScores === undefined ? {} : { rubricScores: sidecar.rubricScores }),
    ...(sidecar.contrast === undefined ? {} : { contrast: sidecar.contrast }),
    ...(sidecar.readback === undefined ? {} : { readback: sidecar.readback }) });
}

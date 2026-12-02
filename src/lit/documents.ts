import { boundedText, isDocumentGate, sha256, type LedgerEvent } from "../study.ts";
import { isVerified, type Candidate } from "./candidates.ts";

export interface DocumentDeclaration {
  url: string;
  title: string;
  publisher: string;
  type: "misc" | "techreport";
  year: number;
  issueDate?: string;
  version?: string;
}

export interface DocumentRecord extends DocumentDeclaration {
  pin?: { sha256: string; mediaType: "application/pdf" | "text/html" };
  accessedAt?: string;
  check?: { state: "current" | "changed" | "unknown"; at: string; error?: string };
}

export function documentUrl(input: string): URL {
  const invalid = () => new Error("document URL must be public HTTPS without credentials, a query, fragment or custom port; supply the direct static file URL");
  let url: URL;
  try { url = new URL(input); } catch { throw invalid(); }
  if (url.protocol !== "https:" || url.username || url.password || url.port || url.href.includes("?") || url.href.includes("#")) throw invalid();
  return url;
}

export function documentDeclaration(value: unknown): DocumentDeclaration {
  const invalid = () => new Error("invalid document declaration; supply url, title, publisher, type (misc or techreport), and issueDate (YYYY-MM-DD) or version with year");
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid();
  const d = value as Record<string, unknown>;
  if (Object.keys(d).some(k => !["url", "title", "publisher", "type", "year", "issueDate", "version"].includes(k))) throw invalid();
  if (d.type !== "misc" && d.type !== "techreport") throw invalid();
  const url = documentUrl(boundedText(d.url, "document URL", 2048)).href;
  const title = boundedText(d.title, "document title", 500);
  const publisher = boundedText(d.publisher, "document publisher", 300);
  if (typeof d.issueDate === "string" && d.version === undefined && d.year === undefined) {
    const date = new Date(d.issueDate);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d.issueDate) || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== d.issueDate) throw invalid();
    return { url, title, publisher, type: d.type, year: Number(d.issueDate.slice(0, 4)), issueDate: d.issueDate };
  }
  if (d.issueDate !== undefined || typeof d.year !== "number" || !Number.isInteger(d.year) || d.year < 1000 || d.year > 9999) throw invalid();
  return { url, title, publisher, type: d.type, year: d.year, version: boundedText(d.version, "document version", 200) };
}

export function documentBinding(d: DocumentRecord | undefined): string | undefined {
  return d?.pin && sha256(JSON.stringify([d.url, d.title, d.publisher, d.type, d.year, d.issueDate, d.version, d.pin.sha256, d.pin.mediaType]));
}

export function documentDecisions(events: LedgerEvent[]): Map<string, LedgerEvent> {
  const decisions = new Map<string, LedgerEvent>();
  for (const event of events) {
    const { type, data } = event;
    if ((type === "gate.approve" || type === "gate.reject") && typeof data.gate === "string" && isDocumentGate(data.gate) && typeof data.binding === "string")
      decisions.set(data.gate, event);
  }
  return decisions;
}

export function referenceEligibility(events: LedgerEvent[], decisions = documentDecisions(events)): (candidate: Candidate) => boolean {
  return candidate => {
    if (!candidate.document) return isVerified(candidate);
    const binding = documentBinding(candidate.document), approval = decisions.get(candidate.id);
    return !!binding && typeof candidate.document.accessedAt === "string" && candidate.document.check?.state === "current"
      && approval?.type === "gate.approve" && approval.actor.kind !== "auto" && approval.data.binding === binding;
  };
}

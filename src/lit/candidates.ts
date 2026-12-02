import { join } from "node:path";
import { plain, readLiteratureFile, sha256, writeAtomic, type Actor, type FileWrite } from "../study.ts";
import type { DocumentRecord } from "./documents.ts";

export interface Registry { title: string; authors: string[]; corporateAuthor?: string; authorOrganizations?: number[]; year?: number; venue?: string; type?: string }
export type VerificationReason = "no-identifier" | "invalid-identifier" | "not-found" | "registry-error" | "invalid-metadata" | "title-mismatch" | "year-missing" | "year-mismatch";
export interface Verification {
  syntax: "ok" | "none" | "bad"; exists: "yes" | "no" | "unknown"; match: "yes" | "partial" | "no" | "unknown";
  via?: "crossref" | "doi.org" | "datacite" | "arxiv"; reason?: VerificationReason; checkedAt: string; error?: string; registry?: Registry;
  /** Hash of the identifiers, title and year that were checked; see verifySubject. */
  subject?: string;
}
export interface RawCandidate { title: string; authors: string[]; corporateAuthor?: string; authorOrganizations?: number[]; year?: number; venue?: string; doi?: string; arxivId?: string; isbn?: string; url?: string; abstract?: string; source: string }
export interface Candidate extends Omit<RawCandidate, "source"> {
  id: string; sources: string[]; addedAt: string;
  status: "new" | "included" | "excluded"; reason?: string; decidedBy?: Actor; decidedAt?: string;
  citekey?: string; verify?: Verification; document?: DocumentRecord;
  sq?: { id: string; sha256: string }[];
  /** Other candidates that a record linked to this one but could not be absorbed (screened or keyed). */
  duplicates?: string[];
  /** Id (search-<n>) of the lit.search event that created this candidate; absent for candidates created before #103. */
  firstQuery?: string;
  /** Declared scope exclusion code recorded with --exclude --code; absent for uncoded exclusions. */
  exclusionCode?: string;
}

const ABSTRACT_MAX = 2000, TITLE_MAX = 1000, AUTHORS_MAX = 100, AUTHOR_MAX = 300;
export const CANDIDATES_BYTES = 64 * 1024 * 1024;
const ARXIV_DOI = /^10\.48550\/arxiv\.(.+)$/i;

export function normTitle(title: string): string {
  return title.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}
export function normDoi(doi: string | undefined): string | undefined {
  if (!doi) return undefined;
  const value = doi.trim().replace(/^https?:\/\/(dx\.)?doi\.org\//i, "").replace(/^doi:/i, "").toLowerCase();
  return value || undefined;
}
export function normArxiv(id: string | undefined): string | undefined {
  if (!id) return undefined;
  const value = id.trim().replace(/^https?:\/\/arxiv\.org\/abs\//i, "").replace(/^arxiv:/i, "").replace(/v\d+$/, "");
  return value || undefined;
}

export function arxivIdFromDoi(doi: string | undefined): string | undefined {
  return normArxiv(doi ? ARXIV_DOI.exec(doi)?.[1] : undefined);
}

export function normalizeIsbn(value: string): string | undefined {
  const raw = value.toUpperCase().replace(/[\s-]+/g, "");
  const weighted = (digits: string) => [...digits].reduce((sum, digit, index) => sum + Number(digit) * (index % 2 ? 3 : 1), 0);
  if (/^97[89][0-9]{10}$/.test(raw)) return weighted(raw) % 10 === 0 ? raw : undefined;
  if (!/^[0-9]{9}[0-9X]$/.test(raw)) return undefined;
  const check = [...raw].reduce((sum, digit, index) => sum + (digit === "X" ? 10 : Number(digit)) * (10 - index), 0);
  if (check % 11 !== 0) return undefined;
  const stem = "978" + raw.slice(0, 9);
  return stem + (10 - weighted(stem) % 10) % 10;
}

/** Clean one source record: bounded fields, arXiv DOIs mapped to the arXiv id. */
export function cleanRaw(raw: RawCandidate): RawCandidate | undefined {
  const title = raw.title.replace(/\s+/g, " ").trim().slice(0, TITLE_MAX);
  if (!title) return undefined;
  let doi = normDoi(raw.doi), arxivId = normArxiv(raw.arxivId);
  const arxivDoi = arxivIdFromDoi(doi);
  if (arxivDoi) { arxivId ??= arxivDoi; doi = undefined; }
  const cleanAuthor = (name: string) => name.replace(/\s+/g, " ").trim().slice(0, AUTHOR_MAX);
  const byline = raw.authors.map((author, index) => ({ name: cleanAuthor(author), organizational: raw.authorOrganizations?.includes(index) === true }))
    .filter(author => author.name).slice(0, AUTHORS_MAX);
  const authorOrganizations = byline.flatMap((author, index) => author.organizational ? [index] : []);
  const corporateAuthor = raw.corporateAuthor ? cleanAuthor(raw.corporateAuthor) : undefined;
  return {
    title, ...(corporateAuthor ? { corporateAuthor } : {}), authors: byline.map(author => author.name), source: raw.source,
    ...(authorOrganizations.length ? { authorOrganizations } : {}),
    ...(raw.year !== undefined && Number.isSafeInteger(raw.year) ? { year: raw.year } : {}),
    ...(raw.venue?.trim() ? { venue: raw.venue.trim().slice(0, 500) } : {}),
    ...(doi ? { doi } : {}), ...(arxivId ? { arxivId } : {}),
    ...(raw.isbn ? { isbn: raw.isbn } : {}),
    ...(raw.url?.trim() ? { url: raw.url.trim().slice(0, 2000) } : {}),
    ...(raw.abstract?.trim() ? { abstract: raw.abstract.replace(/\s+/g, " ").trim().slice(0, ABSTRACT_MAX) } : {}),
  };
}

export function candidateId(raw: RawCandidate): string {
  if (raw.doi) return `doi:${raw.doi}`;
  if (raw.arxivId) return `arxiv:${raw.arxivId}`;
  if (raw.isbn) return `isbn:${raw.isbn}`;
  return `title:${sha256(`${normTitle(raw.title)}|${raw.year ?? ""}`).slice(0, 12)}`;
}

const titleKey = (c: { title: string; year?: number }) => `${normTitle(c.title)}|${c.year ?? ""}`;

/** Groups of candidates that are the same work by DOI, arXiv id, title plus year, or a recorded duplicate link. */
export function sameWork(list: Candidate[]): string[][] {
  const parent = new Map(list.map(c => [c.id, c.id]));
  const root = (id: string): string => { const p = parent.get(id)!; return p === id ? id : root(p); };
  const join = (a: string, b: string) => { if (parent.has(a) && parent.has(b)) parent.set(root(a), root(b)); };
  const seen = new Map<string, string>();
  for (const c of list) {
    for (const key of [c.doi && `doi:${c.doi}`, c.arxivId && `arxiv:${c.arxivId}`, `title:${titleKey(c)}`]) {
      if (!key) continue;
      const first = seen.get(key);
      if (first) join(first, c.id); else seen.set(key, c.id);
    }
    for (const d of c.duplicates ?? []) join(c.id, d);
  }
  const groups = new Map<string, string[]>();
  for (const c of list) { const r = root(c.id); groups.set(r, [...(groups.get(r) ?? []), c.id]); }
  return [...groups.values()].filter(g => g.length > 1);
}

/**
 * Merge source records into the list. A record joins an existing candidate on DOI, arXiv id or normalized
 * title plus year; the candidate keeps its first id so screening decisions and citekeys stay attached.
 */
function absorb(into: Candidate, from: Omit<RawCandidate, "source"> & { sources?: string[]; source?: string }): void {
  for (const source of from.sources ?? (from.source ? [from.source] : [])) if (!into.sources.includes(source)) into.sources.push(source);
  for (const key of ["doi", "arxivId", "isbn", "year", "venue", "url", "abstract"] as const) if (into[key] === undefined && from[key] !== undefined) (into as unknown as Record<string, unknown>)[key] = from[key];
  if (!into.authors.length && from.authors.length) into.authors = from.authors;
  if (into.authors.length === from.authors.length && into.authors.every((name, index) => from.authors[index] === name)) {
    if (into.corporateAuthor === undefined && from.corporateAuthor !== undefined) into.corporateAuthor = from.corporateAuthor;
    if (into.authorOrganizations === undefined && from.authorOrganizations !== undefined) into.authorOrganizations = from.authorOrganizations;
  }
}
function link(a: Candidate, b: Candidate): void {
  a.duplicates = [...new Set([...(a.duplicates ?? []), b.id])];
  b.duplicates = [...new Set([...(b.duplicates ?? []), a.id])];
}

export function mergeCandidates(list: Candidate[], incoming: RawCandidate[], limit: number, now = new Date().toISOString(), firstQuery?: string): { added: number; merged: number; dropped: number; linked: number; absorbed?: number } {
  let added = 0, merged = 0, dropped = 0, linked = 0, absorbed = 0;
  for (const raw of incoming) {
    const clean = cleanRaw(raw);
    if (!clean) { dropped++; continue; }
    const matches = list.filter(c => !c.document && ((clean.doi && c.doi === clean.doi) || (clean.arxivId && c.arxivId === clean.arxivId) || titleKey(c) === titleKey(clean)));
    const [primary, ...others] = matches;
    if (primary) {
      // A record that links several candidates folds the unscreened, unkeyed ones into the first; the rest are flagged.
      for (const other of others) {
        if (other.status === "new" && !other.citekey) {
          absorb(primary, other);
          for (const twin of other.duplicates ?? []) { const t = list.find(c => c.id === twin); if (t && t !== primary) { t.duplicates = t.duplicates!.filter(d => d !== other.id); link(primary, t); } }
          list.splice(list.indexOf(other), 1);
          absorbed++;
        }
        else { link(primary, other); linked++; }
      }
      absorb(primary, clean);
      merged++;
      continue;
    }
    if (list.length >= limit) { dropped++; continue; }
    const { source, ...rest } = clean;
    // firstQuery is set only here, when this search creates the candidate; later merges never overwrite it.
    list.push({ ...rest, id: candidateId(clean), sources: [source], addedAt: now, status: "new", ...(firstQuery ? { firstQuery } : {}) });
    added++;
  }
  // absorbed counts existing candidates folded away by a bridging record; it is reported only when nonzero, so ordinary searches keep their event shape.
  return { added, merged, dropped, linked, ...(absorbed ? { absorbed } : {}) };
}

/** Exact intake never merges merely because two titles happen to match. */
export function mergeExactCandidate(list: Candidate[], raw: RawCandidate, kind: "doi" | "arxiv" | "isbn", value: string, limit: number): { id: string; added: number; merged: number } {
  const clean = cleanRaw(raw);
  if (!clean) throw new Error("lit add: missing registry title; check the identifier and retry with ares lit add");
  const id = `${kind}:${value}`;
  const key = kind === "arxiv" ? "arxivId" : kind;
  const metadata = { ...clean, [key]: value };
  const current = list.find(candidate => candidate.id === id) ?? list.find(candidate => candidate[key] === value);
  if (current) {
    absorb(current, metadata);
    return { id: current.id, added: 0, merged: 1 };
  }
  if (list.length >= limit) throw new Error("lit add: study candidate limit reached; raise maxCandidates in the scope or use another study");
  const { source, ...fields } = metadata;
  list.push({ ...fields, id, sources: [source], addedAt: new Date().toISOString(), status: "new" });
  return { id, added: 1, merged: 0 };
}

export function candidatesPath(dir: string): string { return join(dir, "literature", "candidates.json"); }
export function loadCandidates(dir: string): Candidate[] {
  const path = candidatesPath(dir);
  const bytes = readLiteratureFile(dir, "candidates.json", CANDIDATES_BYTES);
  if (bytes === undefined) return [];
  let text: string, raw: unknown;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { throw new Error(`${path}: not valid UTF-8`); }
  try { raw = JSON.parse(text); } catch { throw new Error(`${path}: not valid JSON`); }
  if (!Array.isArray(raw) || !raw.every(c => plain(c) && typeof c.id === "string" && typeof c.title === "string" && Array.isArray(c.sources)))
    throw new Error("literature/candidates.json: malformed");
  return raw as Candidate[];
}
export function candidatesFile(dir: string, list: Candidate[]): FileWrite { return [candidatesPath(dir), JSON.stringify(list, null, 1) + "\n", CANDIDATES_BYTES]; }
export function saveCandidates(dir: string, list: Candidate[]): void { writeAtomic(...candidatesFile(dir, list)); }

/** The fields a verification checked. A later merge that adds a DOI, arXiv id or year makes an older verification stale. */
export function verifySubject(c: Pick<Candidate, "doi" | "arxivId" | "title" | "year">): string {
  return sha256(JSON.stringify([c.doi ?? null, c.arxivId ?? null, normTitle(c.title), c.year ?? null]));
}
export function isVerified(c: Candidate): boolean {
  return !c.document && c.verify?.syntax === "ok" && c.verify.exists === "yes" && c.verify.match === "yes" && c.verify.subject === verifySubject(c);
}
/** The screen gate binds to the included set. */
export function includedHash(list: Candidate[]): string | undefined {
  const ids = list.filter(c => c.status === "included").map(c => c.id).sort();
  return ids.length ? sha256(ids.join("\n")) : undefined;
}

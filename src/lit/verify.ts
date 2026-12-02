import { HttpError, type Http } from "../http.ts";
import { normDoi, normTitle, verifySubject, type Candidate, type Registry, type Verification } from "./candidates.ts";
import { parseArxiv } from "./sources.ts";

export const DOI = /^10\.\d{4,9}\/\S+$/;
export const ARXIV_NEW = /^\d{4}\.\d{4,5}$/;
export const ARXIV_OLD = /^[a-z][a-z-]*(\.[a-z]{2})?\/\d{7}$/i;
const ARXIV_BATCH = 50;

const record = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {});
const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);

export function syntax(c: Pick<Candidate, "doi" | "arxivId">): Verification["syntax"] {
  if (c.doi) return DOI.test(c.doi) ? "ok" : "bad";
  if (c.arxivId) return ARXIV_NEW.test(c.arxivId) || ARXIV_OLD.test(c.arxivId) ? "ok" : "bad";
  return "none";
}

function tokens(title: string): Set<string> { return new Set(normTitle(title).split(" ").filter(Boolean)); }
export function titleSimilarity(a: string, b: string): number {
  const x = tokens(a), y = tokens(b);
  if (!x.size || !y.size) return 0;
  let common = 0;
  for (const t of x) if (y.has(t)) common++;
  return common / (x.size + y.size - common);
}

function mainTitlePair(a: string, b: string): boolean {
  const split = (title: string) => {
    const value = title.normalize("NFKC"), colon = value.indexOf(":");
    return colon >= 0 && normTitle(value.slice(colon + 1))
      ? { main: normTitle(value.slice(0, colon)), subtitle: true } : { main: normTitle(value), subtitle: false };
  };
  const left = split(a), right = split(b);
  return left.subtitle !== right.subtitle && left.main === right.main && left.main.includes(" ");
}
function compareRegistry(c: Pick<Candidate, "title" | "year">, r: Registry): Pick<Verification, "match" | "reason"> {
  const similarity = titleSimilarity(c.title, r.title);
  if (similarity < 0.85 && !mainTitlePair(c.title, r.title))
    return { match: similarity >= 0.5 ? "partial" : "no", reason: "title-mismatch" };
  if (c.year === undefined || r.year === undefined) return { match: "partial", reason: "year-missing" };
  return Math.abs(c.year - r.year) <= 1 ? { match: "yes" } : { match: "partial", reason: "year-mismatch" };
}
export function matchRegistry(c: Pick<Candidate, "title" | "year">, r: Registry): Verification["match"] {
  return compareRegistry(c, r).match;
}

function registryByline(entries: Record<string, unknown>[], nameOf: (entry: Record<string, unknown>) => string | undefined,
  organizationOf: (entry: Record<string, unknown>) => string | undefined): Pick<Registry, "authors" | "corporateAuthor" | "authorOrganizations"> {
  const authors: string[] = [], authorOrganizations: number[] = [];
  for (const entry of entries) {
    const organization = organizationOf(entry)?.slice(0, 300);
    const name = organization ?? nameOf(entry);
    if (!name) continue;
    if (organization) authorOrganizations.push(authors.length);
    authors.push(name);
  }
  return { authors, ...(authorOrganizations.length ? { authorOrganizations } : {}),
    ...(authorOrganizations[0] === 0 ? { corporateAuthor: authors[0]! } : {}) };
}

export function parseCrossref(body: unknown): Registry {
  const m = record(record(body).message);
  const title = Array.isArray(m.title) ? str(m.title[0]) : str(m.title);
  if (!title) throw new Error("crossref: record without title");
  const people = Array.isArray(m.author) ? m.author.map(record) : [];
  const byline = registryByline(people, author => {
    const family = str(author.family), given = str(author.given);
    return family ? (given ? `${family}, ${given}` : family) : str(author.name) ?? given;
  }, author => str(author.literal) ?? (!str(author.family) && !str(author.given) ? str(author.name) : undefined));
  const dates = [m.issued, m["published-print"], m["published-online"], m.created].map(d => record(d)["date-parts"]);
  let year: number | undefined;
  for (const parts of dates) { const y = Array.isArray(parts) && Array.isArray(parts[0]) ? parts[0][0] : undefined; if (Number.isSafeInteger(y)) { year = y as number; break; } }
  const venue = Array.isArray(m["container-title"]) ? str(m["container-title"][0]) : undefined;
  return { title, ...byline, ...(year !== undefined ? { year } : {}), ...(venue ? { venue } : {}), ...(str(m.type) ? { type: str(m.type)! } : {}) };
}

export function parseDatacite(body: unknown): Registry {
  const a = record(record(record(body).data).attributes);
  const title = Array.isArray(a.titles) ? str(record(a.titles[0]).title) : undefined;
  if (!title) throw new Error("datacite: record without title");
  const creators = Array.isArray(a.creators) ? a.creators.map(record) : [];
  const byline = registryByline(creators, creator => {
    const family = str(creator.familyName), given = str(creator.givenName);
    return family ? (given ? `${family}, ${given}` : family) : str(creator.name);
  }, creator => creator.nameType === "Organizational" ? str(creator.name) : undefined);
  const year = Number.isSafeInteger(a.publicationYear) ? a.publicationYear as number : typeof a.publicationYear === "string" && /^\d{4}$/.test(a.publicationYear) ? Number(a.publicationYear) : undefined;
  const venue = str(a.publisher) ?? str(record(a.publisher).name);
  return { title, ...byline, ...(year !== undefined ? { year } : {}), ...(venue ? { venue } : {}), type: `datacite:${str(record(a.types).resourceTypeGeneral) ?? "other"}` };
}

const DOI_METADATA_HOSTS = ["doi.org", "api.crossref.org", "data.crossref.org", "api.datacite.org", "data.datacite.org", "www.medra.org"];
export const REGISTRY_HOST = { crossref: "api.crossref.org", "doi.org": "doi.org", datacite: "api.datacite.org", arxiv: "export.arxiv.org" };
type RegistryVia = NonNullable<Verification["via"]>;
const unknown = (via: RegistryVia, checkedAt: string, error: unknown, responseStatus?: number): Verification => {
  const kind = error instanceof HttpError ? error.kind : "format";
  const status = error instanceof HttpError ? error.status : responseStatus;
  return { syntax: "ok", exists: "unknown", match: "unknown", via, checkedAt,
    reason: kind === "format" ? "invalid-metadata" : "registry-error",
    error: `${REGISTRY_HOST[via]}: ${kind}${status === undefined ? "" : ` ${status}`}` };
};
const found = (via: RegistryVia, registry: Registry, checkedAt: string): Verification =>
  ({ syntax: "ok", exists: "yes", match: "unknown", via, registry, checkedAt });

function parseDoiMetadata(body: unknown, doi: string): Registry {
  const item = record(body);
  if (normDoi(str(item.DOI)) !== normDoi(doi)) throw new Error("DOI metadata identity mismatch");
  // CSL uses the same title, author and issued fields as Crossref. Creation date is not an issued year for this response.
  return parseCrossref({ message: { ...item, created: undefined } });
}

async function lookupDoi(http: Http, identifier: string, now: string): Promise<Verification> {
  const doi = encodeURIComponent(identifier).replace(/%2F/gi, "/");
  let via: RegistryVia = "crossref", resolverFailure: Verification | undefined, responseStatus: number | undefined;
  try {
    const crossref = await http.json(`https://api.crossref.org/works/${doi}`);
    responseStatus = crossref.status;
    if (crossref.body !== undefined) return found(via, parseCrossref(crossref.body), now);
    via = "doi.org";
    responseStatus = undefined;
    try {
      const resolver = await http.json(`https://doi.org/${doi}`, { accept: "application/vnd.citationstyles.csl+json" }, DOI_METADATA_HOSTS);
      responseStatus = resolver.status;
      if (resolver.body !== undefined) return found(via, parseDoiMetadata(resolver.body, identifier), now);
    } catch (error) {
      resolverFailure = unknown(via, now, error, responseStatus);
    }
    via = "datacite";
    responseStatus = undefined;
    const datacite = await http.json(`https://api.datacite.org/dois/${doi}`);
    responseStatus = datacite.status;
    if (datacite.body !== undefined) return found(via, parseDatacite(datacite.body), now);
    if (resolverFailure) return resolverFailure;
    return { syntax: "ok", exists: "no", match: "unknown", via, checkedAt: now, reason: "not-found" };
  } catch (error) { return unknown(via, now, error, responseStatus); }
}

/** One arXiv request per batch of up to 50 ids. A missing id is `no` only when arXiv answered with a valid feed. */
async function lookupArxiv(http: Http, batch: Pick<Candidate, "id" | "arxivId">[], now: string, sleep: (ms: number) => Promise<void>): Promise<Map<string, Verification>> {
  const out = new Map<string, Verification>();
  for (let i = 0; i < batch.length; i += ARXIV_BATCH) {
    if (i) await sleep(3000); // arXiv asks for three seconds between requests
    const slice = batch.slice(i, i + ARXIV_BATCH);
    try {
      const result = await http.text(`https://export.arxiv.org/api/query?id_list=${slice.map(c => encodeURIComponent(c.arxivId!)).join(",")}&max_results=${slice.length}`);
      const feed = result.body === undefined ? undefined : parseArxiv(result.body);
      if (!feed || feed.total === undefined || feed.errors || !feed.complete || feed.entries.length !== feed.total)
        throw new HttpError("format", REGISTRY_HOST.arxiv, result.status);
      for (const c of slice) {
        const entry = feed.entries.find(e => e.arxivId === c.arxivId);
        out.set(c.id, entry
          ? found("arxiv", { title: entry.title, authors: entry.authors, ...(entry.year !== undefined ? { year: entry.year } : {}), type: "arxiv" }, now)
          : { syntax: "ok", exists: "no", match: "unknown", via: "arxiv", checkedAt: now, reason: "not-found" });
      }
    } catch (error) {
      for (const c of slice) out.set(c.id, unknown("arxiv", now, error));
    }
  }
  return out;
}

/** Lookup only. Verification separately compares observed metadata to the stored candidate. */
export async function lookupIdentifier(http: Http, kind: "doi" | "arxiv", value: string): Promise<Verification> {
  const now = new Date().toISOString();
  if (kind === "doi") return lookupDoi(http, value, now);
  return (await lookupArxiv(http, [{ id: value, arxivId: value }], now, async () => {})).get(value)!;
}

export async function verifyCandidates(http: Http, list: Candidate[], options: { now?: string; sleep?: (ms: number) => Promise<void> } = {}): Promise<Map<string, Verification>> {
  const now = options.now ?? new Date().toISOString(), sleep = options.sleep ?? (ms => new Promise(r => setTimeout(r, ms)));
  const out = new Map<string, Verification>(), arxiv: Candidate[] = [];
  for (const c of list) {
    const s = syntax(c);
    if (s !== "ok") { out.set(c.id, { syntax: s, exists: "unknown", match: "unknown", checkedAt: now, reason: s === "none" ? "no-identifier" : "invalid-identifier" }); continue; }
    if (c.doi) out.set(c.id, await lookupDoi(http, c.doi, now));
    else arxiv.push(c);
  }
  for (const [id, v] of await lookupArxiv(http, arxiv, now, sleep)) out.set(id, v);
  for (const c of list) { const v = out.get(c.id); if (v) {
    if (v.registry) Object.assign(v, compareRegistry(c, v.registry));
    v.subject = verifySubject(c);
  } }
  return out;
}

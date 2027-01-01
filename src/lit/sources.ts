import { HttpError, type Http } from "../http.ts";
import type { RawCandidate } from "./candidates.ts";

export type SourceName = "openalex" | "s2" | "arxiv";
export const SOURCES: readonly SourceName[] = ["openalex", "s2", "arxiv"];
/** Opt-in sources: never part of "all", scope defaults or watch queries. */
export type SearchSource = SourceName | "kci";
export const OPT_IN_SOURCES = ["kci"] as const;
export const KCI_KEY_HELP = "KCI_API_KEY is not set; apply for a KCI Open API key at https://www.kci.go.kr (KCI Open API) and export KCI_API_KEY";
/** Records asked of each selected source, not of the whole query. */
export const DEFAULT_SEARCH_LIMIT = 20;
export interface SearchOptions { limit: number; yearFrom?: number; yearTo?: number; retry?: { sleep(ms: number): Promise<void>; now(): number } }
export interface SourceResult { source: SearchSource; ok: boolean; records: RawCandidate[]; error?: string; attempts?: number; warning?: "rate-limit" | "source-failed" }

const record = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {});
const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v : undefined);
const int = (v: unknown): number | undefined => (Number.isSafeInteger(v) ? v as number : typeof v === "string" && /^\d{4}$/.test(v) ? Number(v) : undefined);

/** OpenAlex returns abstracts as an inverted index: word -> positions. */
export function invertedAbstract(index: unknown): string | undefined {
  const words: string[] = [];
  for (const [word, positions] of Object.entries(record(index))) {
    if (!Array.isArray(positions)) continue;
    for (const p of positions) if (Number.isSafeInteger(p) && p >= 0 && p < 5000) words[p] = word;
  }
  const text = words.filter(Boolean).join(" ");
  return text || undefined;
}

export function parseOpenAlex(body: unknown): RawCandidate[] {
  const results = record(body).results;
  if (!Array.isArray(results)) throw new Error("openalex: unexpected response");
  return results.map(raw => {
    const r = record(raw), ids = record(r.ids), location = record(r.primary_location), source = record(location.source);
    const doi = str(r.doi), title = str(r.title) ?? str(r.display_name) ?? "";
    const authors = Array.isArray(r.authorships) ? r.authorships.map(a => str(record(record(a).author).display_name)).filter((a): a is string => !!a) : [];
    const arxiv = str(ids.arxiv);
    return {
      source: "openalex", title, authors, year: int(r.publication_year), venue: str(source.display_name), doi, arxivId: arxiv,
      url: str(location.landing_page_url) ?? str(r.id), abstract: invertedAbstract(r.abstract_inverted_index),
    };
  });
}

export function parseS2(body: unknown): RawCandidate[] {
  const data = record(body).data;
  if (!Array.isArray(data)) throw new Error("s2: unexpected response");
  return data.map(raw => {
    const r = record(raw), ext = record(r.externalIds);
    return {
      source: "s2", title: str(r.title) ?? "", authors: Array.isArray(r.authors) ? r.authors.map(a => str(record(a).name)).filter((a): a is string => !!a) : [],
      year: int(r.year), venue: str(r.venue), doi: str(ext.DOI), arxivId: str(ext.ArXiv), url: str(r.url), abstract: str(r.abstract),
    };
  });
}

const ENTITY: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
export function xmlText(text: string): string {
  return text.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] === "#") { const code = name[1]?.toLowerCase() === "x" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10); return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole; }
    return ENTITY[name.toLowerCase()] ?? whole;
  }).replace(/\s+/g, " ").trim();
}
const tag = (xml: string, name: string) => { const m = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`).exec(xml); return m ? xmlText(m[1]!) : undefined; };

export interface ArxivEntry extends RawCandidate { arxivId: string }
/**
 * Parse an arXiv Atom feed. `complete` means the feed closed and every entry closed; `errors` counts the error
 * entries arXiv reports under /api/errors. Absence may be concluded only from a complete, error-free feed.
 */
export function parseArxiv(xml: string): { total: number | undefined; entries: ArxivEntry[]; errors: number; complete: boolean } {
  if (!/<feed[\s>]/.test(xml)) throw new Error("arxiv: unexpected response");
  const totalText = /<opensearch:totalResults[^>]*>(\d+)</.exec(xml)?.[1];
  const entries: ArxivEntry[] = [];
  let errors = 0;
  for (const m of xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
    const body = m[1]!, idUrl = tag(body, "id") ?? "";
    const id = /arxiv\.org\/abs\/(.+?)(v\d+)?$/.exec(idUrl)?.[1];
    if (!id) { errors++; continue; }
    const authors = [...body.matchAll(/<author>[\s\S]*?<name>([\s\S]*?)<\/name>[\s\S]*?<\/author>/g)].map(a => xmlText(a[1]!));
    entries.push({
      source: "arxiv", arxivId: id, title: tag(body, "title") ?? "", authors, year: int(tag(body, "published")?.slice(0, 4)),
      venue: tag(body, "arxiv:journal_ref"), doi: tag(body, "arxiv:doi"), url: `https://arxiv.org/abs/${id}`, abstract: tag(body, "summary"),
    });
  }
  const opened = xml.match(/<entry>/g)?.length ?? 0, closed = xml.match(/<\/entry>/g)?.length ?? 0;
  const complete = /<\/feed>\s*$/.test(xml) && opened === closed;
  return { total: totalText === undefined ? undefined : Number(totalText), entries, errors, complete };
}

/** KCI reported a refusal (HTTP 200 with resultMsg): bad key, quota or parameter. The message text is never kept. */
export class KciRejected extends Error {
  constructor() { super("open.kci.go.kr: rejected; check that KCI_API_KEY is registered for articleSearch and within its quota, then retry ares lit search <dir> <query> --source kci"); }
}
/**
 * Parse a KCI Open API articleSearch response (open.kci.go.kr/po/openapi/openApiSearch.kci). Bibliographic fields only:
 * abstracts are never read. The KCI article id is kept only inside the landing URL; it is not a verification identifier.
 * KCI reports failures as HTTP 200 with a resultMsg, which is thrown as a format error.
 */
export function parseKci(xml: string): { total: number | undefined; records: RawCandidate[] } {
  if (!/<MetaData[\s>]/.test(xml) || !/<\/MetaData>\s*$/.test(xml)) throw new Error("kci: unexpected response");
  const result = /<result>([\s\S]*?)<\/result>/.exec(xml)?.[1] ?? "";
  const totalText = /<total>\s*(\d+)\s*</.exec(result)?.[1];
  if (totalText === undefined && /<resultMsg>/.test(xml)) throw new KciRejected();
  const records: RawCandidate[] = [];
  for (const m of xml.matchAll(/<record>([\s\S]*?)<\/record>/g)) {
    const body = m[1]!;
    const journal = /<journalInfo>([\s\S]*?)<\/journalInfo>/.exec(body)?.[1] ?? "";
    const article = /<articleInfo(\s[^>]*)?>([\s\S]*?)<\/articleInfo>/.exec(body);
    const attrs = article?.[1] ?? "", info = article?.[2] ?? "";
    const titles = [...info.matchAll(/<article-title(\s[^>]*)?>([\s\S]*?)<\/article-title>/g)].map(t => ({ lang: /lang="([^"]*)"/.exec(t[1] ?? "")?.[1], text: xmlText(t[2]!) }));
    const original = titles.find(t => t.lang === "original")?.text, english = titles.find(t => t.lang === "english")?.text;
    const id = /article-id="(ART\d{6,12})"/.exec(attrs)?.[1];
    const authors = [...info.matchAll(/<author(?:\s[^>]*)?>([\s\S]*?)<\/author>/g)].map(a => xmlText(a[1]!).replace(/\([^)]*\)\s*$/, "").trim()).filter(Boolean);
    records.push({
      source: "kci", title: original || english || titles[0]?.text || "", authors, year: int(tag(journal, "pub-year")), venue: tag(journal, "journal-name"),
      doi: tag(info, "doi"), ...(id ? { url: `https://www.kci.go.kr/kciportal/ci/sereArticleSearch/ciSereArtiView.kci?sereArticleSearchBean.artiId=${id}` } : {}),
    });
  }
  return { total: totalText === undefined ? undefined : Number(totalText), records };
}

function terms(query: string): string[] { return query.split(/\s+/).map(t => t.replace(/[^\p{L}\p{N}-]/gu, "")).filter(Boolean).slice(0, 20); }

export function sourceUrl(source: SearchSource, query: string, options: SearchOptions, env: NodeJS.ProcessEnv): string {
  const q = encodeURIComponent(query);
  if (source === "openalex") {
    const filters = [options.yearFrom ? `from_publication_date:${options.yearFrom}-01-01` : "", options.yearTo ? `to_publication_date:${options.yearTo}-12-31` : ""].filter(Boolean);
    const key = env.OPENALEX_API_KEY?.trim();
    return `https://api.openalex.org/works?search=${q}&per-page=${options.limit}${filters.length ? `&filter=${filters.join(",")}` : ""}${key ? `&api_key=${encodeURIComponent(key)}` : ""}`;
  }
  if (source === "kci") {
    const key = env.KCI_API_KEY?.trim() ?? "";
    const dates = `${options.yearFrom ? `&dateFrom=${options.yearFrom}01` : ""}${options.yearTo ? `&dateTo=${options.yearTo}12` : ""}`;
    return `https://open.kci.go.kr/po/openapi/openApiSearch.kci?apiCode=articleSearch&key=${encodeURIComponent(key)}&title=${q}&displayCount=${options.limit}${dates}`;
  }
  if (source === "s2") {
    const years = options.yearFrom || options.yearTo ? `&year=${options.yearFrom ?? ""}-${options.yearTo ?? ""}` : "";
    return `https://api.semanticscholar.org/graph/v1/paper/search?query=${q}&limit=${options.limit}&fields=title,year,authors,venue,externalIds,abstract,url${years}`;
  }
  const parts = terms(query).map(t => `all:${t}`);
  if (options.yearFrom || options.yearTo) parts.push(`submittedDate:[${options.yearFrom ?? 1991}01010000 TO ${options.yearTo ?? 2100}12312359]`);
  return `https://export.arxiv.org/api/query?search_query=${encodeURIComponent(parts.join(" AND "))}&max_results=${options.limit}`;
}

const SEARCH_HOST: Record<SearchSource, string> = { kci: "open.kci.go.kr", openalex: "api.openalex.org", s2: "api.semanticscholar.org", arxiv: "export.arxiv.org" };
function retryDelay(header: string | undefined, now: number, fallback: number): number {
  const value = header?.trim() ?? "";
  if (/^\d+$/.test(value)) return Math.max(fallback, Number(value) * 1000);
  if (/^[A-Za-z]{3}, .* GMT$/.test(value)) {
    const at = Date.parse(value);
    if (Number.isFinite(at)) return Math.max(fallback, at - now);
  }
  return fallback;
}

/** Search one source. Ad hoc calls opt into bounded 429 retries; watch calls keep one attempt. */
export async function searchSource(http: Http, source: SearchSource, query: string, options: SearchOptions): Promise<SourceResult> {
  if (source === "kci" && !http.env.KCI_API_KEY?.trim()) throw new Error(KCI_KEY_HELP);
  const url = sourceUrl(source, query, options, http.env);
  const retry = options.retry;
  const request = async (): Promise<RawCandidate[]> => {
    if (source === "arxiv") {
      const result = await http.text(url);
      const feed = result.body === undefined ? undefined : parseArxiv(result.body);
      if (feed?.errors) {
        if (retry) throw new HttpError("format", SEARCH_HOST.arxiv);
        throw new Error("arxiv: query error");
      }
      if (feed && !feed.complete) {
        if (retry) throw new HttpError("format", SEARCH_HOST.arxiv);
        throw new Error("arxiv: incomplete response");
      }
      return feed?.entries ?? [];
    }
    if (source === "kci") {
      const result = await http.text(url);
      if (result.body === undefined) return [];
      try { return parseKci(result.body).records; }
      catch (error) { if (error instanceof KciRejected) throw error; if (retry) throw new HttpError("format", SEARCH_HOST.kci); throw new Error("kci: unexpected response"); }
    }
    const key = http.env.S2_API_KEY?.trim();
    const result = await http.json(url, source === "s2" && key ? { "x-api-key": key } : {});
    if (result.body === undefined) return [];
    return source === "openalex" ? parseOpenAlex(result.body) : parseS2(result.body);
  };
  for (let attempts = 1; ; attempts++) {
    try { return { source, ok: true, records: await request(), ...(retry ? { attempts } : {}) }; }
    catch (error) {
      const rate = error instanceof HttpError && error.status === 429;
      if (retry && rate && attempts <= 2) {
        const delay = retryDelay(error.retryAfter, retry.now(), attempts * 1000);
        if (delay <= 2500) { await retry.sleep(delay); continue; }
      }
      const message = error instanceof HttpError || error instanceof KciRejected ? error.message
        : retry ? `${SEARCH_HOST[source]}: format` : error instanceof Error ? error.message.slice(0, 200) : "failed";
      return { source, ok: false, records: [], error: message, ...(retry ? { attempts, warning: rate ? "rate-limit" : "source-failed" } : {}) };
    }
  }
}

/** Open Library looks up an edition by exact response key and requires no API credential. */
export async function lookupIsbn(http: Http, isbn: string): Promise<RawCandidate> {
  const host = "openlibrary.org", key = `ISBN:${isbn}`;
  let result;
  try { result = await http.json(`https://${host}/api/books?bibkeys=${key}&jscmd=data&format=json`, {}, [host]); }
  catch (error) { throw new Error(`${host}: ${error instanceof HttpError ? error.kind + (error.status ? ` ${error.status}` : "") : "network"}; check the registry and retry ares lit add`); }
  const records = record(result.body), edition = record(records[key]), title = str(edition.title);
  if (result.status === 404 || (result.body !== null && typeof result.body === "object" && !Array.isArray(result.body) && Object.keys(records).length === 0))
    throw new Error(`${host}: no record (${result.status}); check the ISBN and retry ares lit add`);
  if (!title) throw new Error(`${host}: format ${result.status}; check the registry and retry ares lit add`);
  const authors = Array.isArray(edition.authors) ? edition.authors.flatMap(value => str(record(value).name) ?? []) : [];
  const date = str(edition.publish_date), years = date?.match(/\b[1-2][0-9]{3}\b/g);
  const year = years?.length === 1 ? Number(years[0]) : undefined;
  const venue = Array.isArray(edition.publishers) ? str(record(edition.publishers[0]).name) : undefined;
  return { isbn, title, authors, source: "openlibrary", ...(year === undefined ? {} : { year }), ...(venue ? { venue } : {}) };
}

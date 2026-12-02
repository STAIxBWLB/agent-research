import { lstatSync, readdirSync, type Stats } from "node:fs";
import { basename, join } from "node:path";
import { boundedText, onlyKeys, physicalDirectory, plain, readBytesBounded, readTextBounded, sha256, type FileWrite } from "../study.ts";

/** A bounded verbatim quote recorded by the extractor; its hash proves only that this card holds these bytes, never support. */
export interface CardPassage { id: string; locator?: string; quote: string; sha256: string }
export interface Card { summary: string; claims: string[]; methods?: string; findings?: string; limitations?: string; relevance?: string; datasets?: string; results?: string; motivation?: string; passages?: CardPassage[]; evidenceLevel?: typeof EVIDENCE_LEVELS[number]; followUps?: string[] }
const HEX64 = /^[a-f0-9]{64}$/;
const OPTIONAL = ["methods", "findings", "limitations", "relevance", "datasets", "results", "motivation"] as const;
export const EVIDENCE_LEVELS = ["full-text", "abstract", "secondary"] as const;
export const CARD_FIELDS = ["summary", "claims", ...OPTIONAL, "passages", "evidenceLevel", "followUps"] as const;
export const CARD_PASSAGES = 20, PASSAGE_QUOTE_MIN = 10, PASSAGE_QUOTE_MAX = 1000, PASSAGE_LOCATOR_MAX = 200;
/** Whitespace runs collapse to one space and the ends are trimmed, so line wrapping never changes the hash. */
export function normalizePassage(quote: string): string { return quote.replace(/\s+/gu, " ").trim(); }
export function passageHash(quote: string): string { return sha256(normalizePassage(quote)); }
const PASSAGE_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
function passages(raw: unknown): CardPassage[] {
  const fix = "fix the passage or drop it, then record the card again with ares lit card";
  if (!Array.isArray(raw) || raw.length > CARD_PASSAGES) throw new Error(`card.passages: list of at most ${CARD_PASSAGES} passages; ${fix}`);
  const ids = new Set<string>();
  return raw.map((value, i): CardPassage => {
    const what = `card.passages[${i}]`;
    if (!plain(value)) throw new Error(`${what}: object with id, quote and sha256 required; ${fix}`);
    onlyKeys(value, ["id", "locator", "quote", "sha256"], what);
    if (typeof value.id !== "string" || value.id.length > 64 || !PASSAGE_ID.test(value.id)) throw new Error(`${what}.id: lowercase alphanumeric hyphenated slug of 1..64 characters; ${fix}`);
    if (ids.has(value.id)) throw new Error(`${what}.id: passage ids must be unique within the card; ${fix}`); ids.add(value.id);
    if (typeof value.quote !== "string" || value.quote.includes("\0")) throw new Error(`${what}.quote: text required; ${fix}`);
    // The stored quote is the raw text, so the bound applies to it; normalization only feeds the hash.
    const length = Array.from(value.quote).length;
    if (length < PASSAGE_QUOTE_MIN || length > PASSAGE_QUOTE_MAX || Array.from(normalizePassage(value.quote)).length < PASSAGE_QUOTE_MIN) throw new Error(`${what}.quote: ${PASSAGE_QUOTE_MIN}..${PASSAGE_QUOTE_MAX} characters, at least ${PASSAGE_QUOTE_MIN} of them after whitespace normalization; ${fix}`);
    if (typeof value.sha256 !== "string" || !HEX64.test(value.sha256)) throw new Error(`${what}.sha256: 64 lowercase hex digits required; ${fix}`);
    if (value.sha256 !== passageHash(value.quote)) throw new Error(`${what}.sha256: does not match the whitespace-normalized UTF-8 quote; recompute sha256 over the quote with whitespace runs collapsed to one space and the ends trimmed, then record the card again`);
    if (value.locator === undefined) return { id: value.id, quote: value.quote, sha256: value.sha256 };
    if (typeof value.locator !== "string" || /[\r\n]|\p{Cc}/u.test(value.locator)) throw new Error(`${what}.locator: single-line text required; ${fix}`);
    return { id: value.id, locator: boundedText(value.locator, `${what}.locator`, PASSAGE_LOCATOR_MAX), quote: value.quote, sha256: value.sha256 };
  });
}
export const CARD_BYTES = 65_536;

/** Who extracted a card, carried with it when it travels through the vault. */
export interface CardProvenance { studySha256: string; extractedAt: string; extractor: { kind: "person" | "agent" | "auto"; modelFamily?: string } }
/** Stored only by `lit card import`: a planning aid copied from a vault note, never verification, screening or support evidence. */
export interface CardReuse { from: "vault"; vault: string; note: string; at: string; provenance: CardProvenance }
export interface StoredCard extends Card { id: string; reused?: CardReuse }

/** User card input: the original closed field set plus the optional datasets/results/motivation. `reused` is never accepted here. */
export function validateCard(raw: unknown): Card {
  if (!plain(raw)) throw new Error("card: JSON object required");
  onlyKeys(raw, CARD_FIELDS, "card");
  const claims = raw.claims ?? [];
  if (!Array.isArray(claims) || claims.length > 50) throw new Error("card.claims: list of at most 50");
  const card: Card = { summary: boundedText(raw.summary, "card.summary", 4000), claims: claims.map((c, i) => boundedText(c, `card.claims[${i}]`, 1000)) };
  for (const key of OPTIONAL) if (raw[key] !== undefined) card[key] = boundedText(raw[key], `card.${key}`, 4000);
  if (raw.passages !== undefined) card.passages = passages(raw.passages);
  if (Object.hasOwn(raw, "evidenceLevel")) {
    if (!EVIDENCE_LEVELS.includes(raw.evidenceLevel as typeof EVIDENCE_LEVELS[number])) throw new Error("card.evidenceLevel: use full-text, abstract or secondary");
    card.evidenceLevel = raw.evidenceLevel as NonNullable<Card["evidenceLevel"]>;
  }
  if (Object.hasOwn(raw, "followUps")) {
    if (!Array.isArray(raw.followUps) || raw.followUps.length > 20) throw new Error("card.followUps: use a list of at most 20 follow-up questions");
    card.followUps = raw.followUps.map((question, index) => boundedText(question, `card.followUps[${index}]`, 1000));
  }
  return card;
}

const FAMILY = /^[a-z0-9][a-z0-9 ._-]{0,47}$/;
export function validateProvenance(raw: unknown, what: string): CardProvenance {
  if (!plain(raw)) throw new Error(`${what}: object required`);
  onlyKeys(raw, ["studySha256", "extractedAt", "extractor"], what);
  if (typeof raw.studySha256 !== "string" || !HEX64.test(raw.studySha256)) throw new Error(`${what}.studySha256: 64-hex study hash required`);
  if (typeof raw.extractedAt !== "string" || !Number.isFinite(Date.parse(raw.extractedAt))) throw new Error(`${what}.extractedAt: ISO time required`);
  if (!plain(raw.extractor)) throw new Error(`${what}.extractor: object required`);
  onlyKeys(raw.extractor, ["kind", "modelFamily"], `${what}.extractor`);
  const kind = raw.extractor.kind;
  if (kind !== "person" && kind !== "agent" && kind !== "auto") throw new Error(`${what}.extractor.kind: person, agent or auto`);
  const family = raw.extractor.modelFamily;
  if (family !== undefined && (typeof family !== "string" || !FAMILY.test(family))) throw new Error(`${what}.extractor.modelFamily: lower-case label of at most 48 characters`);
  return { studySha256: raw.studySha256, extractedAt: raw.extractedAt, extractor: { kind, ...(family !== undefined ? { modelFamily: family as string } : {}) } };
}

const CARDS_DIR = join("literature", "cards");
// Undefined means absent; null means both directories are physical.
function unsafeCardDirectory(dir: string): string | null | undefined {
  for (const component of ["literature", CARDS_DIR]) {
    try {
      if (!physicalDirectory(join(dir, component), () => new Error("unsafe card directory"))) return undefined;
    } catch {
      return component;
    }
  }
  return null;
}

/** Count physical card files without reading their payloads. Unsafe directories contribute no cards. */
export function countCards(dir: string, ids?: readonly string[]): number {
  if (unsafeCardDirectory(dir) !== null) return 0;
  const cards = join(dir, CARDS_DIR);
  const paths = ids === undefined ? readdirSync(cards).filter(name => name.endsWith(".json")).map(name => join(cards, name))
    : ids.map(id => cardPath(dir, id));
  return paths.filter(path => {
    try { return lstatSync(path).isFile(); }
    catch { return false; }
  }).length;
}

function readCardBytes(dir: string, id: string): Buffer | undefined {
  const path = cardPath(dir, id), where = CARDS_DIR;
  const notRegular = () => new Error(`card ${id}: ${where} holds a link or special file; a card must be a regular physical file, so remove the link and restore the card from the ledger's lit.card hash or record the card again`);
  const unsafe = unsafeCardDirectory(dir);
  if (unsafe === undefined) return undefined;
  if (unsafe !== null) throw new Error(`card ${id}: ${unsafe} must be a readable physical directory and cannot be a link or special file; restore physical directories and record the card again with ares lit card`);
  let stat: Stats;
  try { stat = lstatSync(path); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw new Error(`card ${id}: unreadable card path; restore ${where} from the ledger's lit.card hash or record the card again`); }
  if (!stat.isFile() || stat.isSymbolicLink()) throw notRegular();
  try { return readBytesBounded(path, CARD_BYTES, { noFollow: true }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ELOOP") throw notRegular();
    throw unreadableCard(id);
  }
}
function unreadableCard(id: string): Error {
  return new Error(`card ${id}: unreadable, invalid JSON or larger than 64 KiB; restore ${CARDS_DIR} from the ledger's lit.card hash or record the card again`);
}

/** A stored card file: the user fields plus id and, for imported cards, the reuse record. */
export function readCard(dir: string, id: string): StoredCard | undefined {
  const bytes = readCardBytes(dir, id);
  if (bytes === undefined) return undefined;
  let raw: unknown;
  try { raw = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
  catch { throw unreadableCard(id); }
  if (!plain(raw) || raw.id !== id) throw new Error(`card ${id}: malformed or belongs to another candidate; record the card again with ares lit card`);
  const { id: _id, reused, ...fields } = raw;
  const card: StoredCard = { id, ...validateCard(fields) };
  if (reused !== undefined) {
    if (!plain(reused)) throw new Error(`card ${id}.reused: object required`);
    onlyKeys(reused, ["from", "vault", "note", "at", "provenance"], `card ${id}.reused`);
    if (reused.from !== "vault" || typeof reused.vault !== "string" || typeof reused.note !== "string" || typeof reused.at !== "string") throw new Error(`card ${id}.reused: from, vault, note and at required; re-import the card`);
    card.reused = { from: "vault", vault: boundedText(reused.vault, "reused.vault", 64), note: boundedText(reused.note, "reused.note", 200), at: reused.at, provenance: validateProvenance(reused.provenance, `card ${id}.reused.provenance`) };
  }
  return card;
}

/** A readable, collision-free file name for a candidate id such as `doi:10.1/x`. */
export function cardPath(dir: string, id: string): string {
  const readable = id.toLowerCase().replace(/[^a-z0-9.-]+/g, "_").slice(0, 80);
  return join(dir, CARDS_DIR, `${readable}-${sha256(id).slice(0, 8)}.json`);
}


const HISTORY_BYTES = 1024 * 1024;
interface CardHistoryEntry { at: string; sha256: string; reason: string; prior: string }
export function cardHistoryPath(dir: string, id: string): string {
  return join(dir, "literature", "card-history", basename(cardPath(dir, id)));
}

/** Prepare both writes under the study lock. An existing card is never overwritten silently. */
export function cardWriteFiles(dir: string, id: string, text: string, reason?: string): { files: FileWrite[]; previousSha256?: string } {
  const path = cardPath(dir, id), files: FileWrite[] = [[path, text, CARD_BYTES]];
  const prior = readCardBytes(dir, id);
  if (prior === undefined || prior.equals(Buffer.from(text))) return { files };
  if (!reason) throw new Error("lit card: overwriting an existing card requires a reason; pass --reason TEXT and retry");
  const historyFile = cardHistoryPath(dir, id), historyDir = join(dir, "literature", "card-history");
  const invalid = () => new Error("lit card: card history is linked, unreadable or malformed; restore the physical history before retrying");
  let history: CardHistoryEntry[] = [];
  try {
    if (physicalDirectory(historyDir, invalid)) {
      let raw: unknown;
      try { raw = JSON.parse(readTextBounded(historyFile, HISTORY_BYTES, { noFollow: true })); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
      if (raw !== undefined) {
        if (!Array.isArray(raw) || raw.length > 8 || !raw.every(row => plain(row) &&
          Object.keys(row).length === 4 && typeof row.at === "string" && Number.isFinite(Date.parse(row.at)) &&
          typeof row.reason === "string" && row.reason.trim() && row.reason.length <= 500 &&
          typeof row.prior === "string" && Buffer.byteLength(row.prior) <= CARD_BYTES && row.sha256 === sha256(row.prior))) throw invalid();
        history = raw as CardHistoryEntry[];
      }
    }
  } catch { throw invalid(); }
  let previous: string;
  try { previous = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(prior); }
  catch { throw unreadableCard(id); }
  const previousSha256 = sha256(prior), entry = { at: new Date().toISOString(), sha256: previousSha256, reason, prior: previous };
  const kept = [...history.slice(-7), entry];
  let next = JSON.stringify(kept) + "\n";
  while (Buffer.byteLength(next) > HISTORY_BYTES && kept.length > 1) {
    kept.shift();
    next = JSON.stringify(kept) + "\n";
  }
  if (Buffer.byteLength(next) > HISTORY_BYTES)
    throw new Error("lit card: even the newest history entry exceeds 1 MiB; restore the prior card as bounded UTF-8 JSON and retry");
  files.unshift([historyFile, next, HISTORY_BYTES]);
  return { files, previousSha256 };
}

import { sessionEnv } from "../session.ts";
import { PROCESS_CONTEXT_ENV_KEYS, spawnRunner, type ProcessRunner } from "../exp/executor.ts";
import { isVerified, loadCandidates, type Candidate } from "../lit/candidates.ts";
import { CARD_BYTES, CARD_FIELDS, cardPath, cardWriteFiles, readCard, validateCard, validateProvenance, type Card, type CardProvenance, type StoredCard } from "../lit/cards.ts";
import { boundedText, commit, onlyKeys, openStudy, plain, prepareCommit, readLedger, sha256, withLock, type Actor, type PendingEvent } from "../study.ts";

/**
 * Cross-study card reuse through vault-mem reference notes (#101). A reused card is a planning aid only:
 * nothing here touches verification, screening, gates or the bibliography.
 */
export const VAULT_OUTPUT_BYTES = 262_144, CARD_SECTION = "ares card", MAX_CARD_IDS = 50, REFERENCE_DOMAIN = "research", REFERENCE_TOPIC = "references";
const VAULT_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/, NOTE = /^[a-z0-9][a-z0-9._-]{0,199}$/, SHA = /^[a-f0-9]{64}$/;
/** vault-mem accepts only `notes/[a-z0-9][a-z0-9-]*.md` paths and descriptions of 1..200 Unicode characters. */
const VMEM_STEM = /^[a-z0-9][a-z0-9-]*$/, DESCRIPTION_MAX = 200, SEARCH_LIMIT = 500;
export interface VaultNoteRef { path: string; doi?: string; arxivId?: string; citekey?: string }
/** Frontmatter for a new `type: reference` note; `source` carries the hashed-study provenance. */
export interface ReferenceNote { stem: string; title: string; description: string; extra: { citekey?: string; doi?: string; arxiv_id?: string; year?: number; authors?: string[] }; source: string }
/** A write vmem applied; `logFailed` when its vault log append failed afterwards (vmem then exits 1 with applied: true). */
export interface Applied { logFailed?: true }
export interface VaultClient {
  /** Reference notes whose frontmatter doi/arxiv_id equals the identifier exactly. */
  findReference(identifier: { doi?: string; arxivId?: string; citekey?: string; title?: string; matchCitekey?: boolean }): Promise<VaultNoteRef[]>;
  /** Create a validated reference note; vmem refuses an existing stem. Returns the written note path and hash. */
  createReference?(note: ReferenceNote): Promise<{ path: string; sha256: string } & Applied>;
  /** The note's current hash and the ares card block, or undefined when the note has no card section. */
  readCard(path: string): Promise<{ hash: string; block?: string }>;
  /** Append the card section, guarded by the hash just read. Returns the post-write hash vmem reports, when it reports one. */
  appendCard(path: string, expectedSha: string, markdown: string): Promise<{ sha256?: string } & Applied>;
  /** Replace an existing card section's block, guarded by the hash just read. */
  replaceCard(path: string, expectedSha: string, oldBlock: string, newBlock: string): Promise<Applied>;
  /** The directory the vault id is registered to, so a re-registration between preview and confirm refuses. */
  root?(): Promise<string>;
}

function fail(what: string): never { throw new Error(`vault-mem ${what}; check vmem --version and vmem status, then retry`); }
/** The process boundary returns projections only; raw output and note bodies never reach errors or the study. */
/** `beforeCall` runs before every vmem subprocess and may throw to stop the operation (the export-refs time bound). */
export function createVaultClient(vault: string, cwd: string, runner: ProcessRunner = spawnRunner, env: NodeJS.ProcessEnv = sessionEnv(), beforeCall?: () => void): VaultClient {
  if (!VAULT_ID.test(vault)) throw new Error("--vault: registered vault id (lower-case letters, digits, - or _); list them with vmem vaults list");
  const context = Object.fromEntries([...PROCESS_CONTEXT_ENV_KEYS, "HOME", "PATH", "VMEM_HOME"].flatMap(key => env[key] === undefined ? [] : [[key, env[key]!]]));
  const call = async (args: string[], stdin?: string): Promise<{ code: number; json: unknown; unknownSection: boolean }> => {
    beforeCall?.();
    let result;
    try { result = await runner({ command: "vmem", args: [...args, "--json"], cwd, env: context, ...(stdin === undefined ? {} : { stdin: Buffer.from(stdin, "utf8") }), maxOutputBytes: VAULT_OUTPUT_BYTES, timeoutMs: 30_000 }); }
    catch { fail("spawn failure (is vmem on PATH?)"); }
    if (result.truncated || Buffer.byteLength(result.stdout) > VAULT_OUTPUT_BYTES) fail("over-bound output");
    if (result.timedOut) fail("timeout");
    let json: unknown;
    try { json = result.stdout.trim() ? JSON.parse(result.stdout) : undefined; } catch { fail("bad JSON"); }
    // Only this exact diagnostic is classified; stderr is never copied into errors or the study.
    return { code: result.exitCode, json, unknownSection: result.exitCode !== 0 && /section: unknown H2 heading/.test(result.stderr) };
  };
  // An applied write counts from vmem's structured result, even when only its log append failed afterwards.
  const applied = (code: number, json: unknown): Applied | undefined => plain(json) && json.ok === true && json.applied === true ? (code === 0 ? {} : { logFailed: true }) : undefined;
  const notePath = (path: string) => { if (!NOTE.test(path)) fail("returned an invalid note path"); return path; };
  // vmem parses any argument that starts with "-" as an option and has no "--" separator, so such terms are never sent.
  const term = (value: string) => value && !value.startsWith("-") && Buffer.byteLength(value) <= 1024 && !/[\r\n]/.test(value) ? value : undefined;
  return {
    async findReference(identifier) {
      // vault-mem indexes a reference note's doi and citekey for search, not arxiv_id. An arXiv-only candidate is found
      // through its arXiv DOI, its citekey, the bare id or its title in the note text; every hit is then matched on
      // frontmatter exactly, so a broad title search can never select the wrong note.
      const title = identifier.title?.replace(/[^\p{L}\p{N}\s]+/gu, " ").trim().split(/\s+/).slice(0, 12).join(" ");
      const terms = [...new Set([identifier.doi, identifier.arxivId ? `10.48550/arxiv.${identifier.arxivId.replace(/v\d+$/, "")}` : undefined, identifier.citekey, identifier.arxivId?.replace(/v\d+$/, ""), identifier.arxivId ? title : undefined].flatMap(v => v && term(v) ? [v] : []))];
      const paths = new Set<string>();
      for (const query of terms) {
        const { code, json } = await call(["search", vault, query, "--type", "reference", "--limit", String(SEARCH_LIMIT)]);
        if (code !== 0 || !Array.isArray(json)) fail("search failed");
        // A full page may hide a match, so it is refused rather than read as every note with that identifier.
        if (json.length >= SEARCH_LIMIT) throw new Error(`lit export-refs: vault-mem search for one identifier returned ${SEARCH_LIMIT} notes, the most ares reads, so a matching note could be missed; remove or merge duplicate reference notes in vault ${vault}, then retry`);
        for (const row of json) { if (!plain(row) || typeof row.path !== "string") fail("search returned an invalid row"); paths.add(notePath(row.path)); }
      }
      const found: VaultNoteRef[] = [], wantDoi = identifier.doi?.toLowerCase(), wantArxiv = identifier.arxivId?.replace(/v\d+$/, "");
      for (const path of paths) {
        const shown = await call(["show", vault, path, "--max-bytes", "65536"]);
        if (shown.code !== 0 || !plain(shown.json) || typeof shown.json.content !== "string") fail("show failed");
        const head = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(shown.json.content)?.[1];
        // A frontmatter block that does not close within the read bound is refused, never read as "no identifier".
        if (head === undefined) fail(`note ${path} has no complete frontmatter within 64 KiB`);
        // A key is read only as one top-level line, bare or quoted as vmem itself writes it ("doi": "10.1/x"), with a plain,
        // single- or double-quoted single-line value. Any other line naming the key (block scalar, anchor, comment, flow or
        // explicit key, repeat) refuses rather than reads as absent.
        const scalar = (key: string) => {
          const mentions = head.split("\n").filter(line => new RegExp(`(?:^|[\\s{,?"'])${key}["']?\\s*(?::|$)`).test(line));
          if (!mentions.length) return undefined;
          const cannot = () => { throw new Error(`vault-mem reference note ${path} has a ${key} value ares cannot read; write it once as a single-line value (${key}: <value>), then preview again`); };
          const line = mentions.length === 1 ? new RegExp(`^(?:${key}|"${key}"|'${key}')\\s*:\\s*(?:("(?:[^"\\\\]|\\\\.)+")|'((?:[^']|'')+)'|([A-Za-z0-9][^\\s#]*))\\s*$`).exec(mentions[0]!) : null;
          if (!line) return cannot();
          let value = line[3] ?? line[2]?.replaceAll("''", "'");
          if (line[1]) { try { value = JSON.parse(line[1]) as string; } catch { return cannot(); } }
          return value && !/\s/.test(value) ? value : cannot();
        };
        const doi = scalar("doi")?.toLowerCase(), arxivId = scalar("arxiv_id")?.replace(/v\d+$/, "");
        const arxivDoi = doi && /^10\.48550\/arxiv\.(.+)$/.exec(doi)?.[1], citekey = scalar("citekey");
        // A citekey is only a fallback: a note whose own doi/arxiv_id differs from the candidate's is a conflict, never a match.
        const sameCitekey = identifier.matchCitekey === true && !!identifier.citekey && citekey === identifier.citekey;
        const conflicting = (!!doi || !!arxivId) && !(wantDoi && doi === wantDoi) && !(wantArxiv && (arxivId === wantArxiv || arxivDoi === wantArxiv.toLowerCase()));
        if (sameCitekey && conflicting) throw new Error(`lit export-refs: reference note ${path} has citekey ${identifier.citekey} but a different doi or arxiv_id; rename the citekey in one of them, then preview again`);
        const byCitekey = sameCitekey && !conflicting;
        if ((wantDoi && doi === wantDoi) || (wantArxiv && (arxivId === wantArxiv || arxivDoi === wantArxiv.toLowerCase())) || byCitekey) found.push({ path, ...(doi ? { doi } : {}), ...(arxivId ? { arxivId } : {}), ...(citekey ? { citekey } : {}) });
      }
      return found;
    },
    async readCard(path) {
      const whole = await call(["show", vault, notePath(path), "--max-bytes", "1"]);
      if (whole.code !== 0 || !plain(whole.json) || typeof whole.json.hash !== "string" || !SHA.test(whole.json.hash)) fail("show failed");
      const section = await call(["show", vault, path, "--section", CARD_SECTION, "--max-bytes", "65536"]);
      if (section.code !== 0) { if (section.unknownSection) return { hash: whole.json.hash }; fail(`could not read the ${CARD_SECTION} section (it may be duplicated)`); }
      if (!plain(section.json) || typeof section.json.content !== "string" || section.json.hash !== whole.json.hash) fail("show changed during the read");
      // A section over the bound is refused rather than read as absent, so export never appends a second card section.
      if (section.json.truncated === true) fail(`the ${CARD_SECTION} section of ${path} exceeds 64 KiB; shorten it in the vault note`);
      const blocks = [...section.json.content.matchAll(/```json\n([\s\S]*?)\n```/g)];
      if (blocks.length > 1) fail(`the ${CARD_SECTION} section of ${path} holds more than one json block; keep one`);
      if (!blocks.length) fail(`the ${CARD_SECTION} section of ${path} has no json block; restore it or remove the section`);
      return { hash: whole.json.hash, block: blocks[0]![1]! };
    },
    async appendCard(path, expectedSha, markdown) {
      const { code, json } = await call(["append", vault, notePath(path), "--section", CARD_SECTION, "--markdown", markdown, "--expected-sha", expectedSha]);
      const done = applied(code, json);
      if (!done || !plain(json)) fail("append refused (the note may have changed or failed validation)");
      const change = Array.isArray(json.changes) && plain(json.changes[0]) ? json.changes[0] : undefined;
      return { ...done, ...(change && typeof change.sha256 === "string" && SHA.test(change.sha256) ? { sha256: change.sha256 } : {}) };
    },
    async createReference(note) {
      if (!VMEM_STEM.test(note.stem) || [...note.description].length > DESCRIPTION_MAX || [note.stem, note.title, note.description, note.source].some(value => !term(value))) fail("refused a reference note field that is empty, multi-line, starts with -, or outside vmem's stem or description limits");
      const { code, json } = await call(["new", vault, note.stem, "--type", "reference", "--domain", REFERENCE_DOMAIN, "--topics", REFERENCE_TOPIC, "--description", note.description, "--title", note.title, "--source", note.source, "--extra", JSON.stringify(note.extra)]);
      const done = applied(code, json), change = plain(json) && Array.isArray(json.changes) && plain(json.changes[0]) ? json.changes[0] : undefined;
      if (done && change && typeof change.sha256 === "string" && SHA.test(change.sha256)) return { path: `${note.stem}.md`, sha256: change.sha256, ...done };
      const codes = plain(json) && Array.isArray(json.issues) ? [...new Set(json.issues.flatMap(issue => plain(issue) && typeof issue.code === "string" && /^V\d{2}$/.test(issue.code) ? [issue.code] : []))].join(", ") : "";
      throw new Error(`vault-mem refused to create reference note ${note.stem}${codes ? ` (${codes})` : ""}; the note may already exist (V08) or the vault needs a "${REFERENCE_TOPIC}" MOC note (V02/V03); fix the vault, then preview again`);
    },
    async replaceCard(path, expectedSha, oldBlock, newBlock) {
      const { code, json } = await call(["patch", vault, notePath(path), "--old", oldBlock, "--new", newBlock, "--expected-sha", expectedSha]);
      return applied(code, json) ?? fail("patch refused (the note may have changed or failed validation)");
    },
    async root() {
      const { code, json } = await call(["vaults", "list"]);
      if (code !== 0 || !Array.isArray(json)) fail("vaults list failed");
      const row = json.find(item => plain(item) && item.id === vault);
      if (!plain(row) || typeof row.path !== "string" || !row.path) throw new Error(`--vault: ${vault} is not a registered vault; list them with vmem vaults list`);
      return row.path;
    },
  };
}

/** The vault payload: card fields plus provenance, the study hashed and nothing else from the study. */
interface VaultCardPayload { v: 1; card: Card; provenance: CardProvenance }
function payloadText(payload: VaultCardPayload): string { return JSON.stringify(payload, null, 2); }
function parsePayload(text: string, where: string): VaultCardPayload {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { throw new Error(`${where}: the ares card block is not valid JSON; fix or re-export the card in the vault note`); }
  if (!plain(raw)) throw new Error(`${where}: card block must be an object`);
  onlyKeys(raw, ["v", "card", "provenance"], where);
  if (raw.v !== 1) throw new Error(`${where}: unsupported card block version; use an ares version that supports it`);
  return { v: 1, card: validateCard(raw.card), provenance: validateProvenance(raw.provenance, `${where}.provenance`) };
}
function receipt(actor: Actor, vault: string, fingerprint: string, cards: { id: string; note: string; sha256: string }[]): PendingEvent {
  return { actor, type: "lit.card.exported", data: { vault, fingerprint, cards } };
}
/** `lit verify` checks the DOI when a candidate has one and the arXiv id only otherwise, so only that identifier is matched or written. */
const identifierOf = (c: Candidate) => ({ ...(c.doi ? { doi: c.doi } : c.arxivId ? { arxivId: c.arxivId } : {}), ...(c.citekey ? { citekey: c.citekey } : {}), title: c.title });
/** Vault-log failures after applied writes: the writes are receipted, the log gap is reported. */
const logWarnings = (notes: string[]) => notes.length ? { warnings: [{ code: "vault-log", cause: `vault-mem applied ${notes.join(", ")} but could not append its vault log entry`, nextStep: "check vmem status, then record the missing entry with vmem log append" }] } : {};

function cardIds(values: string[]): string[] {
  if (!values.length || values.length > MAX_CARD_IDS) throw new Error(`lit card: give 1..${MAX_CARD_IDS} candidate ids`);
  const ids = values.map((v, i) => boundedText(v, `id[${i}]`, 300));
  if (new Set(ids).size !== ids.length) throw new Error("lit card: duplicate candidate id; list each id once");
  return ids;
}
function ownCard(dir: string, candidates: Candidate[], id: string): { candidate: Candidate; card: StoredCard } {
  const candidate = candidates.find(c => c.id === id);
  if (!candidate) throw new Error(`lit card export: unknown candidate ${id}; check ares lit list`);
  if (!isVerified(candidate) || !(candidate.doi || candidate.arxivId)) throw new Error(`lit card export: ${id} has no identifier verified in this study; run ares lit verify first`);
  const card = readCard(dir, id);
  if (!card) throw new Error(`lit card export: ${id} has no card; record one with ares lit card`);
  if (card.reused) throw new Error(`lit card export: ${id} holds a card reused from the vault; only cards extracted in this study are exported`);
  return { candidate, card };
}

/** Read-only preview: the exact payloads, keyed by candidate, and a fingerprint binding them and the target vault. */
export function previewCardExport(dirArg: string, vault: string, values: string[], modelFamily?: string) {
  const { dir, study } = openStudy(dirArg), ids = cardIds(values), candidates = loadCandidates(dir), events = readLedger(dir);
  if (!VAULT_ID.test(vault)) throw new Error("--vault: registered vault id (lower-case letters, digits, - or _); list them with vmem vaults list");
  const family = modelFamily?.trim().toLowerCase();
  const cards = ids.map(id => {
    const { candidate, card } = ownCard(dir, candidates, id);
    // extractedAt and extractor.kind come from the lit.card event that recorded these bytes, never from the exporter.
    const recorded = events.filter(e => e.type === "lit.card" && e.data.id === id).at(-1);
    if (!recorded) throw new Error(`lit card export: ${id} has no lit.card event recording its card; record the card again with ares lit card`);
    const { id: _id, reused: _r, ...fields } = card;
    const payload: VaultCardPayload = { v: 1, card: fields, provenance: { studySha256: sha256(study.id), extractedAt: recorded.at, extractor: { kind: recorded.actor.kind, ...(family ? { modelFamily: family } : {}) } } };
    validateProvenance(payload.provenance, "card provenance");
    return { id, identifier: identifierOf(candidate), payload };
  });
  const fingerprint = sha256(JSON.stringify([vault, cards.map(c => [c.id, c.identifier, payloadText(c.payload)])]));
  return { vault, fingerprint, cards: cards.map(c => ({ id: c.id, identifier: c.identifier, fields: CARD_FIELDS.filter(f => (c.payload.card as unknown as Record<string, unknown>)[f] !== undefined), provenance: c.payload.provenance })), payloads: cards };
}

/** Returns the scope-gate approval events to carry in the command's commit, or throws when the gate refuses. */
export type GateCheck = () => PendingEvent[];
const NOTE_PATH_MAX = 200;
/** Every vmem call starts inside this budget and ends within 30 s, so the receipt commit lands by about 8.5 minutes, before the 10-minute lock reclaim. */
export const EXPORT_BUDGET_MS = 8 * 60_000;
/** The `beforeCall` guard for an export-refs confirm: refuses any vmem subprocess that would start after EXPORT_BUDGET_MS. */
export function exportDeadline(started = Date.now()) {
  return () => {
    if (Date.now() - started > EXPORT_BUDGET_MS) throw new Error(`lit export-refs: the export reached its ${EXPORT_BUDGET_MS / 60_000}-minute bound before every note was written; the written notes are receipted, so preview again to finish the rest, or pass fewer ids`);
  };
}
/**
 * Writes each card to the single matching reference note. The study lock is held only to check the gate, the fingerprint
 * and the receipt capacity, and to commit the receipt, never across vmem calls; each vault write is guarded by the note
 * hash it just read. The largest possible receipt is preflighted before any vault write, so a full ledger changes nothing.
 */
export async function exportCards(dirArg: string, vault: string, values: string[], fingerprint: string, actor: Actor, client: VaultClient, gate: GateCheck, modelFamily?: string) {
  const { dir } = openStudy(dirArg);
  const { preview, approval } = await withLock(dir, () => {
    const preview = previewCardExport(dir, vault, values, modelFamily);
    if (fingerprint !== preview.fingerprint) throw new Error("lit card export: stale fingerprint; run ares lit card export again without --confirm and confirm its current fingerprint");
    const approval = gate();
    prepareCommit(dir, [], [...approval, receipt(actor, vault, fingerprint, preview.payloads.map(p => ({ id: p.id, note: "x".repeat(NOTE_PATH_MAX), sha256: "0".repeat(64) })))]);
    return { preview, approval };
  });
  const written: { id: string; note: string; sha256: string }[] = [], unlogged: string[] = [];
  let ok = false;
  try {
    for (const item of preview.payloads) {
      const notes = await client.findReference(item.identifier);
      if (notes.length !== 1) throw new Error(`lit card export: ${item.id} matches ${notes.length} reference notes by identifier in vault ${vault}; create exactly one reference note with this doi/arxiv_id (vmem new ... --type reference) and retry`);
      const note = notes[0]!.path, text = payloadText(item.payload), current = await client.readCard(note);
      const done = current.block === undefined ? await client.appendCard(note, current.hash, "```json\n" + text + "\n```")
        : current.block !== text ? await client.replaceCard(note, current.hash, current.block, text) : {};
      written.push({ id: item.id, note, sha256: sha256(text) });
      if (done.logFailed) unlogged.push(note);
    }
    ok = true;
  } finally {
    // Receipt what reached the vault even when a later card fails, so the next run can tell; a failed run records no approval.
    if (written.length) await withLock(dir, () => commit(dir, [], [...(ok ? approval : []), receipt(actor, vault, fingerprint, written)]));
  }
  return { vault, fingerprint, written, ...logWarnings(unlogged) };
}

function importPlan(dir: string, ids: string[]) {
  const candidates = loadCandidates(dir);
  return ids.map(id => {
    const candidate = candidates.find(c => c.id === id);
    if (!candidate) throw new Error(`lit card import: unknown candidate ${id}; check ares lit list`);
    if (!isVerified(candidate) || !(candidate.doi || candidate.arxivId)) throw new Error(`lit card import: ${id} has no identifier verified in this study; run ares lit verify first`);
    if (candidate.status !== "included") throw new Error(`lit card import: ${id} is not included; cards are recorded for included candidates only`);
    const existing = readCard(dir, id);
    if (existing && !existing.reused) throw new Error(`lit card import: ${id} already has a card extracted in this study; keep it, or remove it before importing`);
    return { id, candidate, key: JSON.stringify([candidate.status, candidate.verify, identifierOf(candidate), existing ?? null]) };
  });
}
/**
 * Imports only for included candidates whose identifier is verified in this study. Eligibility is checked under the
 * lock, vault reads run unlocked, and the commit re-checks eligibility under the lock so nothing changed in between.
 */
export async function importCards(dirArg: string, vault: string, values: string[], actor: Actor, client: VaultClient, gate: GateCheck) {
  const { dir } = openStudy(dirArg), ids = cardIds(values), at = new Date().toISOString();
  // Import reads the vault only; the gate is checked up front, then checked again with the commit so a scope change
  // during the vault reads refuses instead of committing under an outdated approval.
  const plan = await withLock(dir, () => { gate(); return importPlan(dir, ids); });
  const files: [string, string, number][] = [], rows: { id: string; note: string; sha256: string }[] = [];
  for (const { id, candidate } of plan) {
    const notes = await client.findReference(identifierOf(candidate));
    if (notes.length !== 1) throw new Error(`lit card import: ${id} matches ${notes.length} reference notes by identifier in vault ${vault}; resolve the duplicates or export a card first`);
    const note = notes[0]!.path, read = await client.readCard(note);
    if (read.block === undefined) throw new Error(`lit card import: reference note ${note} has no ares card section; export a card to it first`);
    const payload = parsePayload(read.block, `vault note ${note}`);
    const stored: StoredCard = { id, ...payload.card, reused: { from: "vault", vault, note, at, provenance: payload.provenance } };
    const text = JSON.stringify(stored, null, 2) + "\n";
    if (Buffer.byteLength(text) > CARD_BYTES) throw new Error(`lit card import: card for ${id} exceeds 64 KiB; shorten it in the vault note`);
    files.push([cardPath(dir, id), text, CARD_BYTES]); rows.push({ id, note, sha256: sha256(text) });
  }
  // One commit for every imported card; the candidate file, verification and gates are not written.
  await withLock(dir, () => {
    if (JSON.stringify(importPlan(dir, ids).map(p => p.key)) !== JSON.stringify(plan.map(p => p.key))) throw new Error("lit card import: a candidate or its card changed during the vault read; nothing was written, run the import again");
    const staged = files.flatMap(([, text], index) => cardWriteFiles(dir, ids[index]!, text, "Re-imported a planning card from vault").files);
    commit(dir, staged, [...gate(), { actor, type: "lit.card.imported", data: { vault, cards: rows } }]);
  });
  return { vault, imported: rows };
}

/** Every stored card with its reuse record, for review before citing. */
export function listCards(dirArg: string) {
  const { dir } = openStudy(dirArg);
  return { cards: loadCandidates(dir).flatMap(c => {
    const card = readCard(dir, c.id);
    return card ? [{ id: c.id, status: c.status, fields: CARD_FIELDS.filter(f => (card as unknown as Record<string, unknown>)[f] !== undefined), reused: card.reused ?? null }] : [];
  }) };
}

/**
 * Reference-note export (#205 T2). Only included, identifier-verified candidates qualify. The plan reads the vault and
 * binds every matched note hash into the fingerprint, so any vault change between preview and confirm refuses.
 */
type RefAction = "create" | "card" | "none";
interface RefRow { id: string; action: RefAction; note: string; noteSha256: string | null; identifier: ReturnType<typeof identifierOf>; reference?: ReferenceNote; card?: { text: string; block?: string } }
const stemOf = (c: Candidate) => {
  const base = (c.citekey ?? c.id).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+/, "").slice(0, 150).replace(/-+$/, "");
  return `${base || "ref"}-${sha256(c.id).slice(0, 8)}`;
};
function referenceNote(c: Candidate, studyId: string): ReferenceNote {
  const title = c.title.replace(/\s+/g, " ").trim().slice(0, 300).replace(/^-+/, "").trim() || "Untitled reference";
  const lead = c.authors[0] ? `${c.authors[0].slice(0, 100)}${c.authors.length > 1 ? " et al." : ""}` : "Unknown author";
  const description = [...`Reference: ${lead}${c.year ? `, ${c.year}` : ""}${c.doi ? `, doi ${c.doi}` : c.arxivId ? `, arXiv ${c.arxivId}` : ""}`].slice(0, DESCRIPTION_MAX).join("").trim();
  // vmem keeps a source only as a path, mem id or URL, so the hashed provenance is one bounded ares: URI.
  return { stem: stemOf(c), title, description, source: `ares:study/${sha256(studyId)}/candidate/${sha256(c.id)}`,
    extra: { ...(c.citekey ? { citekey: c.citekey } : {}), ...(c.doi ? { doi: c.doi } : c.arxivId ? { arxiv_id: c.arxivId.replace(/v\d+$/, "") } : {}), ...(c.year !== undefined ? { year: c.year } : {}), ...(c.authors.length ? { authors: c.authors.slice(0, 100) } : {}) } };
}
function refCandidates(dir: string, values: string[]): Candidate[] {
  const candidates = loadCandidates(dir);
  if (!values.length) {
    const all = candidates.filter(c => c.status === "included" && isVerified(c) && (c.doi || c.arxivId));
    if (!all.length) throw new Error("lit export-refs: no included, identifier-verified candidates; run ares lit screen and ares lit verify first");
    if (all.length > MAX_CARD_IDS) throw new Error(`lit export-refs: ${all.length} candidates qualify; pass at most ${MAX_CARD_IDS} ids per run`);
    return all;
  }
  return cardIds(values).map(id => {
    const c = candidates.find(candidate => candidate.id === id);
    if (!c) throw new Error(`lit export-refs: unknown candidate ${id}; check ares lit list`);
    if (c.status !== "included") throw new Error(`lit export-refs: ${id} is ${c.status}; pass only ids shown as included by ares lit list --status included, or rescreen it with ares lit screen <dir> ${id} --include --reason TEXT`);
    if (!isVerified(c) || !(c.doi || c.arxivId)) throw new Error(`lit export-refs: ${id} has no identifier verified in this study; run ares lit verify first`);
    return c;
  });
}
async function planRefs(dir: string, vault: string, values: string[], withCards: boolean, client: VaultClient) {
  const { study } = openStudy(dir), events = readLedger(dir), rows: RefRow[] = [];
  for (const c of refCandidates(dir, values)) {
    const identifier = identifierOf(c), notes = await client.findReference({ ...identifier, matchCitekey: true });
    if (notes.length > 1) throw new Error(`lit export-refs: ${c.id} matches ${notes.length} reference notes by doi, arxiv_id or citekey in vault ${vault}; merge or disambiguate them in the vault, then preview again`);
    let card: RefRow["card"];
    if (withCards) {
      const own = readCard(dir, c.id), recorded = events.filter(e => e.type === "lit.card" && e.data.id === c.id).at(-1);
      if (own && !own.reused && recorded) {
        const { id: _id, reused: _r, ...fields } = own;
        card = { text: payloadText({ v: 1, card: fields, provenance: { studySha256: sha256(study.id), extractedAt: recorded.at, extractor: { kind: recorded.actor.kind } } }) };
      }
    }
    if (!notes.length) { rows.push({ id: c.id, action: "create", note: `${stemOf(c)}.md`, noteSha256: null, identifier, reference: referenceNote(c, study.id), ...(card ? { card } : {}) }); continue; }
    const note = notes[0]!.path, current = await client.readCard(note);
    // Existing notes only gain a card, and only one that is absent; an existing card section is never overwritten here.
    const action: RefAction = card && current.block === undefined ? "card" : "none";
    rows.push({ id: c.id, action, note, noteSha256: current.hash, identifier, ...(action === "card" ? { card } : {}) });
  }
  const root = client.root ? await client.root() : null;
  const fingerprint = sha256(JSON.stringify([vault, root, withCards, rows.map(r => [r.id, r.identifier, r.action, r.note, r.noteSha256, r.reference ?? null, r.card?.text ?? null])]));
  return { rows, fingerprint, root };
}
const viewOf = (vault: string, fingerprint: string, rows: RefRow[]) => ({ vault, fingerprint, notes: rows.map(r => ({ id: r.id, action: r.action, note: r.note, withCard: r.card !== undefined, ...(r.reference ? { frontmatter: { type: "reference", ...r.reference.extra, source: r.reference.source } } : {}) })) });
/** Write-free preview: the planned creates and card additions with the fingerprint that confirms them. */
export async function previewRefExport(dirArg: string, vault: string, values: string[], withCards: boolean, client: VaultClient) {
  const { dir } = openStudy(dirArg);
  if (!VAULT_ID.test(vault)) throw new Error("--vault: registered vault id (lower-case letters, digits, - or _); list them with vmem vaults list");
  const { rows, fingerprint } = await planRefs(dir, vault, values, withCards, client);
  return { ...viewOf(vault, fingerprint, rows), wouldWrite: rows.some(r => r.action !== "none") };
}
/** The widest receipt entry a row can produce (the longest note path, a card append with no reported hash), for the ledger preflight. */
export const widestRefEntry = (row: { id: string; action: RefAction }) => ({ id: row.id, action: row.action, note: "x".repeat(NOTE_PATH_MAX), sha256: "0".repeat(64), card: true, cardHashUnknown: true });
/**
 * Confirms the previewed plan. The study lock is held for the whole confirm, so no screening, verification or card
 * change can land between planning and the receipt. Under that lock the vault plan is rebuilt, the gate is checked
 * against the current screen binding and the largest receipt is preflighted, all before any vault write.
 * The lock is reclaimable after 10 minutes, so the caller builds `client` with `exportDeadline()` as its `beforeCall`:
 * no vmem subprocess (30 s each) then starts after EXPORT_BUDGET_MS, and the receipt lands before any reclaim.
 */
export async function exportRefs(dirArg: string, vault: string, values: string[], withCards: boolean, fingerprint: string, actor: Actor, client: VaultClient, gate: GateCheck) {
  const { dir } = openStudy(dirArg);
  const create = client.createReference?.bind(client);
  if (!create) throw new Error("lit export-refs: this vault client cannot create reference notes; upgrade vault-mem and retry");
  const receiptOf = (notes: { id: string; action: RefAction; note: string; sha256: string; card?: boolean; cardHashUnknown?: boolean }[]): PendingEvent => ({ actor, type: "lit.refs.exported", data: { vault, fingerprint, notes } });
  return withLock(dir, async () => {
    const { rows, fingerprint: current, root: registered } = await planRefs(dir, vault, values, withCards, client);
    if (current !== fingerprint) throw new Error("lit export-refs: the vault or the study changed since the preview (stale fingerprint); run ares lit export-refs again without --confirm and confirm its current fingerprint");
    const approval = gate();
    prepareCommit(dir, [], [...approval, receiptOf(rows.map(widestRefEntry))]);
    const written: { id: string; action: RefAction; note: string; sha256: string; card?: boolean; cardHashUnknown?: boolean }[] = [], unlogged: string[] = [];
    let ok = false;
    // vmem addresses the vault by id only, so each write re-checks the registered directory before and after it. A write that
    // lands while the vault is re-registered is detected after it, receipted and reported, never silently continued.
    // ponytail: check-write-check narrows but cannot close the race; closing it needs a vault-mem write option that pins the root.
    const sameVault = async () => { if (client.root && await client.root() !== registered) throw new Error(`lit export-refs: vault ${vault} was registered to another directory during the export, so the last receipted write may be in either directory; check vmem vaults list and both directories, then preview again`); };
    try {
      for (const row of rows) {
        if (row.action === "none") continue;
        let note = row.note, hash = row.noteSha256;
        if (row.action === "create") {
          // The study lock does not cover the vault: re-check just before creating, so another writer's note is not duplicated.
          if ((await client.findReference({ ...row.identifier, matchCitekey: true })).length) throw new Error(`lit export-refs: a reference note for ${row.id} appeared in vault ${vault} during the export; preview again`);
          await sameVault();
          const made = await create(row.reference!);
          ({ path: note, sha256: hash } = made);
          if (made.logFailed) unlogged.push(note);
          // A confirmed create is receipted at once, so a later append failure still leaves its record.
          written.push({ id: row.id, action: "create", note, sha256: hash });
          await sameVault();
        }
        if (row.card) {
          const read = await client.readCard(note);
          if (read.hash !== hash || read.block !== undefined) throw new Error(`lit export-refs: reference note ${note} changed during the export; inspect it, then preview again`);
          // The append's own write result carries the post-write hash; it is receipted before any further vault call.
          await sameVault();
          const appended = await client.appendCard(note, read.hash, "```json\n" + row.card.text + "\n```"), reported = appended.sha256, entry = written.find(item => item.id === row.id);
          if (appended.logFailed && !unlogged.includes(note)) unlogged.push(note);
          const record = { sha256: reported ?? read.hash, card: true, ...(reported ? {} : { cardHashUnknown: true }) };
          if (entry) Object.assign(entry, record);
          else written.push({ id: row.id, action: row.action, note, ...record });
          await sameVault();
        }
      }
      ok = true;
    } finally {
      // Receipt what reached the vault even when a later operation fails, so the next preview shows the remaining work.
      // Only a confirm that finished records the gate approval (AGENTS.md: a failed command never records an approval).
      if (written.length) commit(dir, [], [...(ok ? approval : []), receiptOf(written)]);
    }
    return { vault, fingerprint, written, ...logWarnings(unlogged) };
  });
}

import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { persistedTextMarker } from "./privacy.ts";
import { commit, physicalDirectory, plain, readLedger, readTextBounded, sha256, type Actor } from "./study.ts";

/**
 * Regression datasets promoted from screened failures (#206 T1). Each dataset is datasets/<name>.jsonl, one item per
 * line. Items are screened for host paths, URLs, key-like tokens and env assignments before append. A freeze records
 * the file's SHA-256 in the ledger; later reads refuse a file whose bytes no longer match it.
 */
export const DATASET_ITEMS_MAX = 5000;
export const DATASET_BYTES = 16 * 1024 * 1024;
const ITEM_BYTES = 64 * 1024, BATCH_MAX = 500, TAGS_MAX = 20, SOURCE_REF_BYTES = 4096;
const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/, ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/, TAG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ITEM_KEYS = new Set(["id", "sourceRef", "input", "target", "tags"]);

export interface DatasetItem { id: string; sourceRef?: unknown; input: unknown; target?: unknown; tags?: string[]; addedAt: string }
export interface DatasetSummary { name: string; count: number; sha256: string; frozen: boolean }

const datasetsDir = (dir: string) => join(dir, "datasets");
const file = (dir: string, name: string) => join(datasetsDir(dir), `${name}.jsonl`);
const unsafe = () => new Error("datasets must be a physical directory, not a link or special file; restore it and retry ares dataset");
const restore = (name: string, why: string) => new Error(`datasets/${name}.jsonl ${why}; restore the file from version control or the frozen copy, then retry`);

function validName(name: unknown): string {
  if (typeof name !== "string" || name.length > 64 || !NAME.test(name)) throw new Error("dataset name: use a lowercase slug of at most 64 characters (a-z, 0-9, single hyphens)");
  return name;
}

/** Walk every key and string value; refuse the first sensitive marker, naming the item and the marker class. */
function screen(value: unknown, id: string): void {
  const check = (text: string) => {
    const marker = persistedTextMarker(text);
    if (marker) throw new Error(`dataset add: item ${id} refused (${marker}); remove it from the item (replace paths, URLs and secrets with placeholders) and retry; nothing was written`);
  };
  if (typeof value === "string") { check(value); return; }
  if (Array.isArray(value)) { for (const v of value) screen(v, id); return; }
  if (plain(value)) for (const [k, v] of Object.entries(value)) { check(k); screen(v, id); }
}

function jsonValue(value: unknown, field: string, id: string, max: number): void {
  if (value === undefined || (typeof value === "number" && !Number.isFinite(value))) throw new Error(`dataset add: item ${id} ${field} must be a JSON value; supply a string, number, boolean, array or object`);
  const text = JSON.stringify(value);
  if (text === undefined || Buffer.byteLength(text) > max) throw new Error(`dataset add: item ${id} ${field} exceeds ${max} bytes; shorten it and retry`);
}

function validItem(raw: unknown, addedAt: string): DatasetItem {
  if (!plain(raw) || typeof raw.id !== "string" || !ID.test(raw.id))
    throw new Error("dataset add: each item needs an id of 1..128 characters (letters, digits, . _ : -) and an input; fix the item and retry");
  const id = raw.id;
  const extra = Object.keys(raw).find(key => !ITEM_KEYS.has(key));
  if (extra) throw new Error(`dataset add: item ${id} has unknown field ${extra}; use only id, sourceRef, input, target and tags (ares sets addedAt)`);
  if (!Object.hasOwn(raw, "input")) throw new Error(`dataset add: item ${id} has no input; add the failing input and retry`);
  jsonValue(raw.input, "input", id, ITEM_BYTES);
  if (raw.target !== undefined) jsonValue(raw.target, "target", id, ITEM_BYTES);
  if (raw.sourceRef !== undefined) jsonValue(raw.sourceRef, "sourceRef", id, SOURCE_REF_BYTES);
  if (raw.tags !== undefined && (!Array.isArray(raw.tags) || raw.tags.length > TAGS_MAX || raw.tags.some(t => typeof t !== "string" || t.length > 64 || !TAG.test(t)) || new Set(raw.tags).size !== raw.tags.length))
    throw new Error(`dataset add: item ${id} tags must be at most ${TAGS_MAX} unique lowercase slugs; fix the tags and retry`);
  const item: DatasetItem = { id, ...(raw.sourceRef !== undefined ? { sourceRef: raw.sourceRef } : {}), input: raw.input, ...(raw.target !== undefined ? { target: raw.target } : {}), ...(raw.tags ? { tags: raw.tags as string[] } : {}), addedAt };
  screen(item, id);
  if (Buffer.byteLength(JSON.stringify(item)) > ITEM_BYTES + SOURCE_REF_BYTES + ITEM_BYTES) throw new Error(`dataset add: item ${id} is too large; shorten input or target and retry`);
  return item;
}

/** The identity of an item for dedupe: everything except addedAt. */
const content = (item: DatasetItem) => JSON.stringify([item.sourceRef ?? null, item.input, item.target ?? null, item.tags ?? []]);

/** The latest freeze per dataset from the ledger. */
function freezes(dir: string): Map<string, { count: number; sha256: string }> {
  const out = new Map<string, { count: number; sha256: string }>();
  for (const event of readLedger(dir)) {
    if (event.type !== "dataset.frozen" || !plain(event.data)) continue;
    const { name, count, sha256: hash } = event.data;
    if (typeof name === "string" && typeof hash === "string" && Number.isSafeInteger(count)) out.set(name, { count: count as number, sha256: hash });
  }
  return out;
}

/** Read one dataset. Missing is undefined; a present file must be physical, bounded, valid and, if frozen, unchanged. */
function readDataset(dir: string, name: string, frozen = freezes(dir).get(name)): { items: DatasetItem[]; text: string } | undefined {
  if (!physicalDirectory(datasetsDir(dir), unsafe)) { if (frozen) throw restore(name, "is missing but was frozen"); return undefined; }
  const path = file(dir, name);
  try { lstatSync(path); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") { if (frozen) throw restore(name, "is missing but was frozen"); return undefined; }
    throw error;
  }
  let text: string;
  try { text = readTextBounded(path, DATASET_BYTES, { noFollow: true }); }
  catch { throw restore(name, `is unreadable, linked, special or larger than ${DATASET_BYTES} bytes`); }
  if (frozen && sha256(text) !== frozen.sha256) throw restore(name, "changed since dataset freeze (SHA-256 mismatch)");
  const items: DatasetItem[] = [];
  for (const line of text.split("\n")) {
    if (!line) continue;
    let raw: unknown;
    try { raw = JSON.parse(line); } catch { throw restore(name, "has a line that is not JSON"); }
    if (!plain(raw) || typeof raw.addedAt !== "string") throw restore(name, "has a malformed item");
    const { addedAt, ...rest } = raw;
    try { items.push(validItem(rest, addedAt)); } catch { throw restore(name, "has an invalid item"); }
  }
  if (items.length > DATASET_ITEMS_MAX || new Set(items.map(i => i.id)).size !== items.length) throw restore(name, "has too many or duplicate items");
  return { items, text };
}

const serialize = (items: DatasetItem[]) => items.map(i => JSON.stringify(i) + "\n").join("");

/** Caller holds the study lock. Input is one item or an array of at most 500 items. */
export function addDatasetItems(dir: string, nameArg: unknown, input: unknown, actor: Actor, now = new Date().toISOString()) {
  const name = validName(nameArg);
  const batch = Array.isArray(input) ? input : [input];
  if (batch.length < 1 || batch.length > BATCH_MAX) throw new Error(`dataset add: supply 1..${BATCH_MAX} items per call; split the input and retry`);
  const frozen = freezes(dir).get(name);
  if (frozen) throw new Error(`dataset add: ${name} is frozen; promote new items into a new dataset name`);
  const items = readDataset(dir, name, undefined)?.items ?? [];
  const byId = new Map(items.map(i => [i.id, i]));
  let added = 0, skipped = 0;
  for (const raw of batch) {
    const item = validItem(raw, now), prior = byId.get(item.id);
    if (prior) {
      if (content(prior) !== content(item)) throw new Error(`dataset add: item ${item.id} already exists with different content; use a new id or keep the existing item`);
      skipped++; continue;
    }
    byId.set(item.id, item); items.push(item); added++;
  }
  if (items.length > DATASET_ITEMS_MAX) throw new Error(`dataset add: ${name} would exceed ${DATASET_ITEMS_MAX} items; promote the rest into another dataset`);
  const text = serialize(items), hash = sha256(text);
  if (Buffer.byteLength(text) > DATASET_BYTES) throw new Error(`dataset add: ${name} would exceed ${DATASET_BYTES} bytes; promote the rest into another dataset`);
  if (added) commit(dir, [[file(dir, name), text, DATASET_BYTES]], [{ actor, type: "dataset.added", data: { name, added, count: items.length, sha256: hash } }]);
  return { name, added, skipped, count: items.length, sha256: hash };
}

/** Caller holds the study lock. Freezing twice is a no-op; a frozen dataset never changes. */
export function freezeDataset(dir: string, nameArg: unknown, actor: Actor) {
  const name = validName(nameArg);
  const prior = freezes(dir).get(name);
  const data = readDataset(dir, name, prior);
  if (!data) throw new Error(`dataset freeze: ${name} does not exist; add items with ares dataset add first`);
  const hash = sha256(data.text);
  if (prior) return { name, count: prior.count, sha256: prior.sha256, frozen: true, changed: false };
  if (!data.items.length) throw new Error(`dataset freeze: ${name} is empty; add items with ares dataset add first`);
  commit(dir, [], [{ actor, type: "dataset.frozen", data: { name, count: data.items.length, sha256: hash } }]);
  return { name, count: data.items.length, sha256: hash, frozen: true, changed: true };
}

export function showDataset(dir: string, nameArg: unknown): DatasetSummary & { items: DatasetItem[] } {
  const name = validName(nameArg), frozen = freezes(dir).get(name);
  const data = readDataset(dir, name, frozen);
  if (!data) throw new Error(`dataset show: ${name} does not exist; list datasets with ares dataset list`);
  return { name, count: data.items.length, sha256: sha256(data.text), frozen: !!frozen, items: data.items };
}

export function listDatasets(dir: string): { datasets: DatasetSummary[] } {
  const all = freezes(dir);
  const names = new Set(all.keys());
  if (physicalDirectory(datasetsDir(dir), unsafe))
    for (const entry of readdirSync(datasetsDir(dir))) { const m = /^(.+)\.jsonl$/.exec(entry); if (m && NAME.test(m[1]!) && m[1]!.length <= 64) names.add(m[1]!); }
  const datasets = [...names].sort().map(name => {
    const data = readDataset(dir, name, all.get(name))!;
    return { name, count: data.items.length, sha256: sha256(data.text), frozen: all.has(name) };
  });
  return { datasets };
}

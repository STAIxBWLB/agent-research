import { expect, spyOn, test } from "bun:test";
import { EXPORT_BUDGET_MS, widestRefEntry } from "../src/memory/vault-cards.ts";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as ops from "../src/commands.ts";
import { run } from "../src/cli.ts";
import { ARES_TOOLS } from "../src/mcp-tools.ts";
import { validArguments } from "../src/mcp.ts";
import { COMMANDS } from "../src/commands-table.ts";
import { saveCandidates, verifySubject, type Candidate } from "../src/lit/candidates.ts";
import type { ProcessRequest, ProcessRunner } from "../src/exp/executor.ts";
import { readLedger } from "../src/study.ts";
import { fakeHttp, tempDir } from "./helpers.ts";

const person = { kind: "person" as const }, hash = (text: string) => createHash("sha256").update(text).digest("hex");
const VERIFIED = "doi:10.1234/synthetic.export", ARXIV = "arxiv:2502.04321", EXCLUDED = "doi:10.1234/synthetic.excluded", UNVERIFIED = "doi:10.1234/synthetic.unverified";

/** A fake vmem over in-memory notes: vaults list, search, show (whole and --section), new (refuses an existing stem, V08, and vmem's stem and description limits) and append with --expected-sha. */
function fakeVault(notes: Record<string, string>, registry = { root: "/synthetic/vault" }) {
  const calls: string[][] = [];
  const opt = (args: string[], name: string) => { const i = args.indexOf(name); return i < 0 ? undefined : args[i + 1]; };
  const runner: ProcessRunner = async (request: ProcessRequest) => {
    expect(request.command).toBe("vmem"); const args = request.args; calls.push(args);
    expect(args.slice(2).filter((a, i, all) => a.startsWith("-") && !a.startsWith("--") && !/^--/.test(all[i - 1] ?? ""))).toEqual([]);
    const reply = (exitCode: number, value: unknown) => ({ exitCode, stdout: JSON.stringify(value), stderr: exitCode ? "vmem: refused" : "" });
    const [verb, , target] = args;
    if (verb === "vaults") return reply(0, [{ id: "test-vault", path: registry.root }]);
    if (verb === "search") return reply(0, Object.entries(notes).filter(([, text]) => text.toLowerCase().includes(target!.toLowerCase())).map(([path]) => ({ path, type: "reference" })));
    if (verb === "new") {
      const path = `${target}.md`;
      if (notes[path] !== undefined) return reply(1, { ok: false, applied: false, issues: [{ code: "V08", message: "note already exists" }], changes: [] });
      if (!/^[a-z0-9][a-z0-9-]*$/.test(target!) || [...opt(args, "--description")!].length > 200) return reply(1, { ok: false, applied: false, issues: [{ code: "V01", message: "invalid" }], changes: [] });
      const extra = JSON.parse(opt(args, "--extra")!) as Record<string, unknown>;
      const head = Object.entries({ ...extra, type: opt(args, "--type"), title: opt(args, "--title"), source: opt(args, "--source") }).map(([k, v]) => `${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`).join("\n");
      notes[path] = `---\n${head}\n---\n# ${opt(args, "--title")}\n`;
      return reply(0, { ok: true, applied: true, issues: [], changes: [{ path: `notes/${path}`, beforeSha: null, sha256: hash(notes[path]!) }] });
    }
    const note = notes[target!];
    if (note === undefined) return reply(1, {});
    if (verb === "show") {
      const section = opt(args, "--section");
      if (section === undefined) return { exitCode: 0, stdout: JSON.stringify({ path: target, hash: hash(note), content: note.slice(0, Number(opt(args, "--max-bytes") ?? 65536)) }), stderr: "" };
      const found = new RegExp(`\\n## ${section}\\n([\\s\\S]*?)(?=\\n## |$)`).exec(note);
      if (!found) return { exitCode: 1, stdout: "", stderr: "vmem: section: unknown H2 heading" };
      return reply(0, { path: target, hash: hash(note), content: `## ${section}\n${found[1]}` });
    }
    if (opt(args, "--expected-sha") !== hash(note)) return reply(1, { ok: false });
    if (verb === "append") { notes[target!] = `${note}\n## ${opt(args, "--section")}\n\n${opt(args, "--markdown")}\n`; return reply(0, { ok: true, applied: true, changes: [{ path: `notes/${target}`, beforeSha: hash(note), sha256: hash(notes[target!]!) }] }); }
    return reply(2, {});
  };
  return { runner, notes, calls };
}
function candidate(id: string, citekey: string, status: Candidate["status"] = "included", verified = true): Candidate {
  const doi = id.startsWith("doi:") ? id.slice(4) : undefined, arxivId = id.startsWith("arxiv:") ? id.slice(6) : undefined;
  const value: Candidate = { id, title: `Synthetic ${citekey} title`, authors: ["Synthetic Author", "Second Author"], year: 2026, ...(doi ? { doi } : {}), ...(arxivId ? { arxivId } : {}), sources: ["fixture"], addedAt: "2030-01-01T00:00:00Z", status, citekey,
    ...(verified ? { verify: { syntax: "ok", exists: "yes", match: "yes", checkedAt: "2030-01-01T00:00:00Z", via: "crossref" } } : {}) };
  if (value.verify) value.verify.subject = verifySubject(value);
  return value;
}
async function study(autonomy: "auto" | "gates" = "auto") {
  const dir = tempDir(), ctx = { actor: person, http: fakeHttp([]).http };
  ops.init(dir, { question: "Synthetic export?", autonomy }, ctx);
  await ops.scope(dir, { question: "Synthetic export?" }, ctx);
  saveCandidates(dir, [candidate(VERIFIED, "verified2026"), candidate(ARXIV, "arxiv2026"), candidate(EXCLUDED, "excluded2026", "excluded"), candidate(UNVERIFIED, "unverified2026", "included", false)]);
  return { dir, ctx };
}
const ledgerBytes = (dir: string) => readFileSync(join(dir, "ledger.jsonl"));
const existing = (key: string, value: string) => `---\ntype: reference\n${key}: ${value}\n---\n\n# Existing\n\nOwned prose.\n`;

test("AC1: preview writes nothing, unverified or excluded candidates refuse, and confirm creates notes and records lit.refs.exported", async () => {
  const s = await study(), vault = fakeVault({ "arxiv-ref.md": existing("arxiv_id", "2502.04321") }), ctx = { ...s.ctx, runner: vault.runner };
  for (const id of [EXCLUDED, UNVERIFIED]) await expect(ops.exportReferences(s.dir, [id], { vault: "test-vault" }, ctx)).rejects.toThrow(/lit export-refs: .*(is excluded|no identifier verified)/);
  const before = ledgerBytes(s.dir), notesBefore = JSON.stringify(vault.notes);
  const preview = await ops.exportReferences(s.dir, [], { vault: "test-vault" }, ctx) as { fingerprint: string; notes: { id: string; action: string; note: string; frontmatter?: Record<string, unknown> }[]; wouldWrite: boolean };
  expect(preview.wouldWrite).toBe(true);
  expect(preview.notes.map(n => [n.id, n.action])).toEqual([[VERIFIED, "create"], [ARXIV, "none"]]);
  expect(preview.notes[0]!.frontmatter).toMatchObject({ type: "reference", citekey: "verified2026", doi: "10.1234/synthetic.export", year: 2026, authors: ["Synthetic Author", "Second Author"], source: `ares:study/${hash(JSON.parse(readFileSync(join(s.dir, "study.json"), "utf8")).id)}/candidate/${hash(VERIFIED)}` });
  expect(JSON.stringify(preview)).not.toContain("Synthetic export?");
  expect(ledgerBytes(s.dir)).toEqual(before); expect(JSON.stringify(vault.notes)).toBe(notesBefore);
  expect(vault.calls.some(c => c[0] === "new" || c[0] === "append")).toBe(false);

  const done = await ops.exportReferences(s.dir, [], { vault: "test-vault", confirm: preview.fingerprint }, ctx) as { written: { id: string; note: string; sha256: string }[] };
  expect(done.written).toHaveLength(1);
  const created = vault.notes[done.written[0]!.note]!;
  expect(created).toContain("type: reference"); expect(created).toContain("doi: 10.1234/synthetic.export");
  expect(done.written[0]!.sha256).toBe(hash(created));
  expect(vault.notes["arxiv-ref.md"]).toBe(existing("arxiv_id", "2502.04321"));
  expect(readLedger(s.dir).at(-1)).toMatchObject({ type: "lit.refs.exported", data: { vault: "test-vault", fingerprint: preview.fingerprint, notes: [{ id: VERIFIED, action: "create", note: done.written[0]!.note }] } });
  // Matching by citekey: a re-run now finds the created note and plans nothing.
  const again = await ops.exportReferences(s.dir, [VERIFIED], { vault: "test-vault" }, ctx) as { notes: { action: string }[]; wouldWrite: boolean };
  expect(again.notes.map(n => n.action)).toEqual(["none"]); expect(again.wouldWrite).toBe(false);
});

test("AC1: vault drift and a stale fingerprint refuse with no write; existing notes get a card only with --with-cards", async () => {
  const s = await study(), vault = fakeVault({ "arxiv-ref.md": existing("arxiv_id", "2502.04321") }), ctx = { ...s.ctx, runner: vault.runner };
  await ops.card(s.dir, ARXIV, { summary: "Synthetic summary." }, s.ctx);
  const plain = await ops.exportReferences(s.dir, [ARXIV], { vault: "test-vault" }, ctx) as { notes: { action: string }[] };
  expect(plain.notes.map(n => n.action)).toEqual(["none"]);
  const preview = await ops.exportReferences(s.dir, [ARXIV], { vault: "test-vault", withCards: true }, ctx) as { fingerprint: string; notes: { action: string; withCard: boolean }[] };
  expect(preview.notes).toMatchObject([{ action: "card", withCard: true }]);
  vault.notes["arxiv-ref.md"] += "\nEdited by a person.\n";
  const before = ledgerBytes(s.dir), edited = vault.notes["arxiv-ref.md"];
  await expect(ops.exportReferences(s.dir, [ARXIV], { vault: "test-vault", withCards: true, confirm: preview.fingerprint }, ctx)).rejects.toThrow(/changed since the preview \(stale fingerprint\); run ares lit export-refs again without --confirm/);
  await expect(ops.exportReferences(s.dir, [ARXIV], { vault: "test-vault", withCards: true, confirm: "0".repeat(64) }, ctx)).rejects.toThrow(/stale fingerprint/);
  expect(ledgerBytes(s.dir)).toEqual(before); expect(vault.notes["arxiv-ref.md"]).toBe(edited);
  const fresh = await ops.exportReferences(s.dir, [ARXIV], { vault: "test-vault", withCards: true }, ctx) as { fingerprint: string };
  await ops.exportReferences(s.dir, [ARXIV], { vault: "test-vault", withCards: true, confirm: fresh.fingerprint }, ctx);
  expect(vault.notes["arxiv-ref.md"]!.startsWith(edited!)).toBe(true);
  expect(vault.notes["arxiv-ref.md"]).toContain("## ares card");
  expect(readLedger(s.dir).at(-1)).toMatchObject({ type: "lit.refs.exported", data: { notes: [{ id: ARXIV, action: "card", note: "arxiv-ref.md", sha256: hash(vault.notes["arxiv-ref.md"]!) }] } });
});

test("AC1: gates mode needs the approved screen gate, and two matching notes refuse as ambiguous", async () => {
  const s = await study("gates"), vault = fakeVault({}), ctx = { ...s.ctx, runner: vault.runner };
  const preview = await ops.exportReferences(s.dir, [VERIFIED], { vault: "test-vault" }, ctx) as { fingerprint: string };
  const before = ledgerBytes(s.dir);
  await expect(ops.exportReferences(s.dir, [VERIFIED], { vault: "test-vault", confirm: preview.fingerprint }, ctx)).rejects.toThrow(/gate screen/);
  expect(ledgerBytes(s.dir)).toEqual(before); expect(vault.calls.some(c => c[0] === "new")).toBe(false);
  const dup = fakeVault({ "a.md": existing("doi", "10.1234/synthetic.export"), "b.md": existing("citekey", "verified2026") });
  await expect(ops.exportReferences(s.dir, [VERIFIED], { vault: "test-vault" }, { ...ctx, runner: dup.runner })).rejects.toThrow(/matches 2 reference notes by doi, arxiv_id or citekey/);
});

test("vmem refusals name the issue codes only and record no receipt", async () => {
  const s = await study(), vault = fakeVault({}), ctx = { ...s.ctx, runner: vault.runner };
  const refusing: ProcessRunner = async request => request.args[0] === "new" ? { exitCode: 1, stdout: JSON.stringify({ ok: false, applied: false, issues: [{ code: "V02", message: "secret-ish body text" }], changes: [] }), stderr: "raw stderr body" } : vault.runner(request);
  const preview = await ops.exportReferences(s.dir, [VERIFIED], { vault: "test-vault" }, { ...ctx, runner: refusing }) as { fingerprint: string };
  const error = await ops.exportReferences(s.dir, [VERIFIED], { vault: "test-vault", confirm: preview.fingerprint }, { ...ctx, runner: refusing }).catch(e => e as Error);
  expect((error as Error).message).toMatch(/refused to create reference note .* \(V02\).*preview again/);
  expect((error as Error).message).not.toMatch(/secret-ish|raw stderr/);
  expect(readLedger(s.dir).some(e => e.type === "lit.refs.exported")).toBe(false);
});

test("CLI, MCP and the command table register lit export-refs", async () => {
  expect(COMMANDS.find(c => c.name === "lit export-refs")?.usage).toBe("lit export-refs <dir> [<id>...] --vault ID [--with-cards] [--confirm FINGERPRINT] [--json]");
  const tool = ARES_TOOLS.find(t => t.name === "ares_lit_export_refs")!;
  expect(tool.annotations.readOnlyHint).not.toBe(true);
  expect(validArguments({ study: "/synthetic", vault: "test-vault", withCards: true }, tool.inputSchema)).toBe(true);
  expect(validArguments({ study: "/synthetic", vault: "test-vault", extra: 1 }, tool.inputSchema)).toBe(false);
  const s = await study(), vault = fakeVault({});
  await expect(run(["lit", "export-refs", s.dir, "--json"], {}, { http: s.ctx.http, runner: vault.runner })).rejects.toThrow(/--vault is required/);
});

test("review fixes: confirm holds the study lock, so a rescreen during vault reads cannot land before the writes", async () => {
  const s = await study(), vault = fakeVault({}), ctx = { ...s.ctx, runner: vault.runner };
  const preview = await ops.exportReferences(s.dir, [VERIFIED], { vault: "test-vault" }, ctx) as { fingerprint: string };
  let attempted: Promise<unknown> | undefined;
  const racing: ProcessRunner = async request => {
    if (request.args[0] === "search" && !attempted) attempted = ops.screen(s.dir, [VERIFIED], "exclude", "race", s.ctx).catch(error => error);
    return vault.runner(request);
  };
  await ops.exportReferences(s.dir, [VERIFIED], { vault: "test-vault", confirm: preview.fingerprint }, { ...ctx, runner: racing });
  expect(String(await attempted)).toMatch(/lock/i);
  expect(readLedger(s.dir).some(e => e.type === "lit.screen" && e.data.decision === "exclude")).toBe(false);
});

test("review fixes: a same-citekey note with a different doi is a conflict, never a match", async () => {
  const s = await study(), conflicting = `---\ntype: reference\ndoi: 10.9999/other\ncitekey: verified2026\n---\n\n# Other\n`;
  const vault = fakeVault({ "other.md": conflicting }), ctx = { ...s.ctx, runner: vault.runner };
  await ops.card(s.dir, VERIFIED, { summary: "Synthetic summary." }, s.ctx);
  await expect(ops.exportReferences(s.dir, [VERIFIED], { vault: "test-vault", withCards: true }, ctx)).rejects.toThrow(/other\.md has citekey verified2026 but a different doi or arxiv_id; rename the citekey/);
  expect(vault.notes["other.md"]).toBe(conflicting);
  // A note carrying only the citekey (no comparable identifier) still matches by citekey.
  const keyOnly = fakeVault({ "key.md": `---\ntype: reference\ncitekey: verified2026\n---\n\n# Key\n` });
  const plan = await ops.exportReferences(s.dir, [VERIFIED], { vault: "test-vault" }, { ...ctx, runner: keyOnly.runner }) as { notes: { note: string; action: string }[] };
  expect(plan.notes).toMatchObject([{ note: "key.md", action: "none" }]);
});

test("review fixes: a create followed by a failed card append is still receipted with the created hash", async () => {
  const s = await study(), vault = fakeVault({});
  await ops.card(s.dir, VERIFIED, { summary: "Synthetic summary." }, s.ctx);
  const failingAppend: ProcessRunner = async request => request.args[0] === "append" ? { exitCode: 1, stdout: JSON.stringify({ ok: false }), stderr: "" } : vault.runner(request);
  const ctx = { ...s.ctx, runner: failingAppend };
  const preview = await ops.exportReferences(s.dir, [VERIFIED], { vault: "test-vault", withCards: true }, ctx) as { fingerprint: string; notes: { action: string; withCard: boolean }[] };
  expect(preview.notes).toMatchObject([{ action: "create", withCard: true }]);
  await expect(ops.exportReferences(s.dir, [VERIFIED], { vault: "test-vault", withCards: true, confirm: preview.fingerprint }, ctx)).rejects.toThrow(/append refused/);
  const note = Object.keys(vault.notes)[0]!, last = readLedger(s.dir).at(-1)!;
  expect(last).toMatchObject({ type: "lit.refs.exported", data: { notes: [{ id: VERIFIED, action: "create", note, sha256: hash(vault.notes[note]!) }] } });
  expect((last.data.notes as { card?: boolean }[])[0]!.card).toBeUndefined();
});

test("review fixes: an excluded id names the recovery", async () => {
  const s = await study(), ctx = { ...s.ctx, runner: fakeVault({}).runner };
  await expect(ops.exportReferences(s.dir, [EXCLUDED], { vault: "test-vault" }, ctx)).rejects.toThrow(/is excluded; pass only ids shown as included by ares lit list --status included, or rescreen it with ares lit screen/);
});

test("review fixes: a successful append is receipted from its write result even when the readback fails", async () => {
  const s = await study(), vault = fakeVault({ "arxiv-ref.md": existing("arxiv_id", "2502.04321") });
  await ops.card(s.dir, ARXIV, { summary: "Synthetic summary." }, s.ctx);
  let appended = false;
  const failingShow: ProcessRunner = async request => {
    if (appended && request.args[0] === "show") return { exitCode: 1, stdout: "", stderr: "" };
    const result = await vault.runner(request); if (request.args[0] === "append") appended = true; return result;
  };
  const preview = await ops.exportReferences(s.dir, [ARXIV], { vault: "test-vault", withCards: true }, { ...s.ctx, runner: vault.runner }) as { fingerprint: string };
  await ops.exportReferences(s.dir, [ARXIV], { vault: "test-vault", withCards: true, confirm: preview.fingerprint }, { ...s.ctx, runner: failingShow });
  expect(readLedger(s.dir).at(-1)).toMatchObject({ type: "lit.refs.exported", data: { notes: [{ id: ARXIV, action: "card", note: "arxiv-ref.md", card: true, sha256: hash(vault.notes["arxiv-ref.md"]!) }] } });
});

test("review fixes: confirm stops inside a bound below the 10-minute lock reclaim and receipts what it wrote", async () => {
  // Each vmem call starts only inside the budget and is capped at 30 s, so the last one ends by budget + 30 s, before reclaim.
  expect(EXPORT_BUDGET_MS + 30_000).toBeLessThan(10 * 60_000);
  const s = await study(), vault = fakeVault({}), ctx = { ...s.ctx, runner: vault.runner };
  const preview = await ops.exportReferences(s.dir, [VERIFIED, ARXIV], { vault: "test-vault" }, ctx) as { fingerprint: string };
  const real = Date.now(); let offset = 0;
  const clock = spyOn(Date, "now").mockImplementation(() => real + offset);
  const slow: ProcessRunner = async request => { const result = await vault.runner(request); if (request.args[0] === "new") offset = EXPORT_BUDGET_MS + 1; return result; };
  try {
    await expect(ops.exportReferences(s.dir, [VERIFIED, ARXIV], { vault: "test-vault", confirm: preview.fingerprint }, { ...ctx, runner: slow })).rejects.toThrow(/reached its 8-minute bound.*receipted, so preview again/);
  } finally { clock.mockRestore(); }
  const created = Object.keys(vault.notes);
  expect(created).toHaveLength(1);
  expect(readLedger(s.dir).at(-1)).toMatchObject({ type: "lit.refs.exported", data: { notes: [{ id: VERIFIED, action: "create", note: created[0] }] } });
});

test("review fixes: the bound applies to every vmem subprocess, not only to each client method", async () => {
  const s = await study(), vault = fakeVault({}), ctx = { ...s.ctx, runner: vault.runner };
  const preview = await ops.exportReferences(s.dir, [ARXIV], { vault: "test-vault" }, ctx) as { fingerprint: string };
  const real = Date.now(); let offset = 0, searches = 0;
  const clock = spyOn(Date, "now").mockImplementation(() => real + offset);
  // An arXiv lookup runs several searches inside one findReference; the clock passes the bound after the first.
  const slow: ProcessRunner = async request => { if (request.args[0] === "search" && ++searches === 1) offset = EXPORT_BUDGET_MS + 1; return vault.runner(request); };
  try {
    await expect(ops.exportReferences(s.dir, [ARXIV], { vault: "test-vault", confirm: preview.fingerprint }, { ...ctx, runner: slow })).rejects.toThrow(/reached its 8-minute bound/);
  } finally { clock.mockRestore(); }
  expect(searches).toBe(1);
  expect(Object.keys(vault.notes)).toHaveLength(0);
});

test("review fixes: the ledger preflight covers the widest receipt, an append without a reported hash", async () => {
  const s = await study(), note = `${"a".repeat(197)}.md`, vault = fakeVault({ [note]: existing("arxiv_id", "2502.04321") });
  await ops.card(s.dir, ARXIV, { summary: "Synthetic summary." }, s.ctx);
  const noHash: ProcessRunner = async request => {
    const result = await vault.runner(request);
    return request.args[0] === "append" ? { ...result, stdout: JSON.stringify({ ok: true, applied: true, changes: [] }) } : result;
  };
  const ctx = { ...s.ctx, runner: noHash };
  const preview = await ops.exportReferences(s.dir, [ARXIV], { vault: "test-vault", withCards: true }, ctx) as { fingerprint: string };
  await ops.exportReferences(s.dir, [ARXIV], { vault: "test-vault", withCards: true, confirm: preview.fingerprint }, ctx);
  const receipt = readLedger(s.dir).at(-1)!;
  expect(receipt).toMatchObject({ type: "lit.refs.exported", data: { notes: [{ note, card: true, cardHashUnknown: true }] } });
  // The preflighted receipt (same vault and fingerprint, widest entry per row) is never shorter than what is committed.
  const preflight = { ...receipt.data, notes: [widestRefEntry({ id: ARXIV, action: "card" })] };
  expect(Buffer.byteLength(JSON.stringify(preflight))).toBeGreaterThanOrEqual(Buffer.byteLength(JSON.stringify(receipt.data)));
});

test("paired review: a DOI-verified candidate never matches or writes its unverified arXiv id", async () => {
  const s = await study(), both = { ...candidate(VERIFIED, "verified2026"), arxivId: "2502.04321" };
  both.verify!.subject = verifySubject(both);
  saveCandidates(s.dir, [both]);
  const vault = fakeVault({ "other-paper.md": existing("arxiv_id", "2502.04321") }), ctx = { ...s.ctx, runner: vault.runner };
  const preview = await ops.exportReferences(s.dir, [VERIFIED], { vault: "test-vault" }, ctx) as { fingerprint: string; notes: { action: string; frontmatter?: Record<string, unknown> }[] };
  expect(preview.notes).toMatchObject([{ action: "create" }]);
  expect(preview.notes[0]!.frontmatter!.arxiv_id).toBeUndefined();
  await ops.exportReferences(s.dir, [VERIFIED], { vault: "test-vault", confirm: preview.fingerprint }, ctx);
  expect(vault.notes["other-paper.md"]).toBe(existing("arxiv_id", "2502.04321"));
});

test("paired review: a candidate without a citekey and a long author and DOI still pass vmem's stem and description limits", async () => {
  const s = await study(), doi = `10.1234/${"x".repeat(150)}`, id = `doi:${doi}`;
  const long: Candidate = { ...candidate(id, "unused"), authors: ["A".repeat(100), "B"] };
  delete long.citekey; long.verify!.subject = verifySubject(long);
  saveCandidates(s.dir, [long]);
  const vault = fakeVault({}), ctx = { ...s.ctx, runner: vault.runner };
  const preview = await ops.exportReferences(s.dir, [id], { vault: "test-vault" }, ctx) as { fingerprint: string };
  const done = await ops.exportReferences(s.dir, [id], { vault: "test-vault", confirm: preview.fingerprint }, ctx) as { written: { note: string }[] };
  expect(done.written[0]!.note).toMatch(/^doi-10-1234-x+-[a-f0-9]{8}\.md$/);
});

test("paired review: a create vmem applied but whose log append failed is receipted, with a warning", async () => {
  const s = await study(), vault = fakeVault({});
  const logFails: ProcessRunner = async request => {
    const result = await vault.runner(request);
    return request.args[0] === "new" ? { ...result, exitCode: 1, stdout: JSON.stringify({ ...JSON.parse(result.stdout), log: { ok: false } }) } : result;
  };
  const ctx = { ...s.ctx, runner: logFails };
  const preview = await ops.exportReferences(s.dir, [VERIFIED], { vault: "test-vault" }, ctx) as { fingerprint: string };
  const done = await ops.exportReferences(s.dir, [VERIFIED], { vault: "test-vault", confirm: preview.fingerprint }, ctx) as { written: { note: string }[]; warnings?: { code: string; nextStep: string }[] };
  expect(done.written).toHaveLength(1);
  expect(done.warnings).toMatchObject([{ code: "vault-log", nextStep: expect.stringContaining("vmem log append") }]);
  expect(readLedger(s.dir).at(-1)).toMatchObject({ type: "lit.refs.exported", data: { notes: [{ id: VERIFIED, action: "create" }] } });
});

test("paired review: a partly failed confirm keeps its receipt but records no gate approval", async () => {
  const s = await study(), vault = fakeVault({});
  await ops.card(s.dir, VERIFIED, { summary: "Synthetic summary." }, s.ctx);
  const failingAppend: ProcessRunner = async request => request.args[0] === "append" ? { exitCode: 1, stdout: JSON.stringify({ ok: false }), stderr: "" } : vault.runner(request);
  const ctx = { ...s.ctx, runner: failingAppend };
  const approvals = () => readLedger(s.dir).filter(e => e.type === "gate.approve" && e.data.gate === "screen").length;
  const before = approvals();
  const preview = await ops.exportReferences(s.dir, [VERIFIED], { vault: "test-vault", withCards: true }, ctx) as { fingerprint: string };
  await expect(ops.exportReferences(s.dir, [VERIFIED], { vault: "test-vault", withCards: true, confirm: preview.fingerprint }, ctx)).rejects.toThrow(/append refused/);
  expect(readLedger(s.dir).at(-1)!.type).toBe("lit.refs.exported");
  expect(approvals()).toBe(before);
});

test("paired review: provenance is a vmem-valid source string, a full search page refuses, and a re-registered vault or a raced note refuses", async () => {
  const s = await study(), registry = { root: "/synthetic/vault" }, vault = fakeVault({}, registry), ctx = { ...s.ctx, runner: vault.runner };
  const preview = await ops.exportReferences(s.dir, [VERIFIED], { vault: "test-vault" }, ctx) as { fingerprint: string };
  registry.root = "/synthetic/other";
  await expect(ops.exportReferences(s.dir, [VERIFIED], { vault: "test-vault", confirm: preview.fingerprint }, ctx)).rejects.toThrow(/stale fingerprint/);
  const fresh = await ops.exportReferences(s.dir, [VERIFIED], { vault: "test-vault" }, ctx) as { fingerprint: string };
  let searches = 0;
  const racing: ProcessRunner = async request => {
    // The confirm's plan search finds nothing; a note lands before its pre-create re-check.
    if (request.args[0] === "search" && ++searches === 2) vault.notes["raced.md"] = existing("doi", "10.1234/synthetic.export");
    return vault.runner(request);
  };
  await expect(ops.exportReferences(s.dir, [VERIFIED], { vault: "test-vault", confirm: fresh.fingerprint }, { ...ctx, runner: racing })).rejects.toThrow(/appeared in vault test-vault during the export; preview again/);
  expect(vault.calls.some(c => c[0] === "new")).toBe(false);
  const full: ProcessRunner = async request => request.args[0] === "search" ? { exitCode: 0, stdout: JSON.stringify(Array.from({ length: 500 }, (_, i) => ({ path: `n${i}.md` }))), stderr: "" } : vault.runner(request);
  await expect(ops.exportReferences(s.dir, [VERIFIED], { vault: "test-vault" }, { ...ctx, runner: full })).rejects.toThrow(/returned 500 notes, the most ares reads/);
  const created = fakeVault({}), sources: string[] = [];
  const capture: ProcessRunner = async request => { if (request.args[0] === "new") sources.push(request.args[request.args.indexOf("--source") + 1]!); return created.runner(request); };
  const p = await ops.exportReferences(s.dir, [VERIFIED], { vault: "test-vault" }, { ...ctx, runner: capture }) as { fingerprint: string };
  await ops.exportReferences(s.dir, [VERIFIED], { vault: "test-vault", confirm: p.fingerprint }, { ...ctx, runner: capture });
  expect(sources).toHaveLength(1);
  expect(sources[0]).toMatch(/^ares:study\/[a-f0-9]{64}\/candidate\/[a-f0-9]{64}$/);
});

test("codex review: unreadable YAML forms of doi, arxiv_id or citekey refuse; a re-registration during confirm stops before the write; the manifest lists lit.refs.exported", async () => {
  const s = await study();
  expect(ops.manifest().ledgerEvents).toContain("lit.refs.exported");
  for (const head of ["doi: >-\n  10.9999/other", "doi: 10.9999/other # comment", "doi: &a 10.9999/other", "doi: 10.1/a\ndoi: 10.9999/other", "\"doi\": \"10.1/a\"\ndoi: 10.9999/other", "? doi\n: 10.9999/other", "\"doi\": \"10.9999\\x2fother\"", "doi: \"two words\""]) {
    const vault = fakeVault({ "odd.md": `---\ntype: reference\n${head}\ncitekey: verified2026\n---\n\n# Odd\n` });
    await expect(ops.exportReferences(s.dir, [VERIFIED], { vault: "test-vault" }, { ...s.ctx, runner: vault.runner })).rejects.toThrow(/odd\.md has a doi value ares cannot read; write it once as a single-line value/);
  }
  // vmem itself writes JSON-quoted keys and values ("doi": "10.1/x"); those and the other quoted forms match.
  for (const head of ["doi: '10.1234/synthetic.export'", "doi: \"10.1234/synthetic.export\"", "doi:   10.1234/synthetic.export   ", "\"doi\": \"10.1234/synthetic.export\"", "'doi': 10.1234/synthetic.export", "\"doi\": \"10.1234\\/synthetic.export\""]) {
    const vault = fakeVault({ "quoted.md": `---\ntype: reference\n${head}\n---\n\n# Quoted 10.1234/synthetic.export\n` });
    const plan = await ops.exportReferences(s.dir, [VERIFIED], { vault: "test-vault" }, { ...s.ctx, runner: vault.runner }) as { notes: { note: string; action: string }[] };
    expect(plan.notes).toMatchObject([{ note: "quoted.md", action: "none" }]);
  }
  const registry = { root: "/synthetic/vault" }, vault = fakeVault({}, registry), ctx = { ...s.ctx, runner: vault.runner };
  const preview = await ops.exportReferences(s.dir, [VERIFIED], { vault: "test-vault" }, ctx) as { fingerprint: string };
  let lists = 0;
  const moving: ProcessRunner = async request => { if (request.args[0] === "vaults" && ++lists === 2) registry.root = "/synthetic/other"; return vault.runner(request); };
  await expect(ops.exportReferences(s.dir, [VERIFIED], { vault: "test-vault", confirm: preview.fingerprint }, { ...ctx, runner: moving })).rejects.toThrow(/registered to another directory during the export/);
  expect(vault.calls.some(c => c[0] === "new")).toBe(false);
});

test("codex review: a re-registration detected right after a write keeps that write's receipt, records no approval and names both directories", async () => {
  const s = await study(), registry = { root: "/synthetic/vault" }, vault = fakeVault({}, registry), ctx = { ...s.ctx, runner: vault.runner };
  const preview = await ops.exportReferences(s.dir, [VERIFIED], { vault: "test-vault" }, ctx) as { fingerprint: string };
  const approvals = () => readLedger(s.dir).filter(e => e.type === "gate.approve" && e.data.gate === "screen").length, before = approvals();
  // Calls: plan, pre-create, post-create. The vault moves while the create runs.
  const moving: ProcessRunner = async request => { const result = await vault.runner(request); if (request.args[0] === "new") registry.root = "/synthetic/other"; return result; };
  await expect(ops.exportReferences(s.dir, [VERIFIED], { vault: "test-vault", confirm: preview.fingerprint }, { ...ctx, runner: moving })).rejects.toThrow(/registered to another directory during the export, so the last receipted write may be in either directory; check vmem vaults list and both directories/);
  expect(readLedger(s.dir).at(-1)).toMatchObject({ type: "lit.refs.exported", data: { notes: [{ id: VERIFIED, action: "create" }] } });
  expect(approvals()).toBe(before);
});

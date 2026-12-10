import { expect } from "bun:test";
import { createHash } from "node:crypto";
import * as ops from "../src/commands.ts";
import type { ProcessRequest, ProcessRunner } from "../src/exp/executor.ts";
import { saveCandidates, verifySubject, type Candidate } from "../src/lit/candidates.ts";
import { fakeHttp, tempDir } from "./helpers.ts";
const person = { kind: "person" as const }, hash = (text: string) => createHash("sha256").update(text).digest("hex");

const VERIFIED = "doi:10.1234/synthetic.export", ARXIV = "arxiv:2502.04321", EXCLUDED = "doi:10.1234/synthetic.excluded", UNVERIFIED = "doi:10.1234/synthetic.unverified";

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

const existing = (key: string, value: string) => `---\ntype: reference\n${key}: ${value}\n---\n\n# Existing\n\nOwned prose.\n`;

export { VERIFIED, ARXIV, EXCLUDED, UNVERIFIED, fakeVault, candidate, study, existing };

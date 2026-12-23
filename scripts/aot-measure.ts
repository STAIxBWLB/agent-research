// Check the release build against JIT on isolated synthetic fixtures.
// bun run scripts/aot-measure.ts --check [--keep-stage]
import assert from "node:assert/strict";
import { version } from "../package.json";
import { outputAscii, renderError } from "../src/cli-output.ts";
import { COMPILED_SOURCE_MISS } from "../src/exp/reuse-runtime.ts";
import { compileCommand } from "./aot-build.ts";
import { spawn, spawnSync } from "bun";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, realpathSync, mkdirSync, mkdtempSync, readdirSync, readlinkSync, renameSync,
  rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ARES_TOOLS } from "../src/mcp-tools.ts";
import { canonical } from "../src/plan/state.ts";
import { hashFileBounded, readBytesBounded, readTextBounded, sha256, writeAtomic } from "../src/study.ts";

const ROOT = resolve(import.meta.dir, "..");
const BUN = process.execPath;
const SYSTEM_PATH = "/usr/bin:/bin";
const FIXED_DATE = "2026-01-01T00:00:00Z";

type Variant = "jit" | "aot";

interface Fixture { registered?: string[]; root: string; repo: string; env: Record<string, string>; studyId: string }

export function sh(command: string[], cwd: string, env: Record<string, string> = process.env as Record<string, string>, timeout = 60_000) {
  const result = spawnSync(command, { cwd, env, stdout: "pipe", stderr: "pipe", timeout, killSignal: "SIGKILL", maxBuffer: 32 * 1024 * 1024 });
  if (result.exitedDueToMaxBuffer) throw new Error(`${command.join(" ")} exceeded the 32 MiB output bound`);
  if (result.exitCode === null) throw new Error(`${command.join(" ")} was killed by signal ${result.signalCode} (${timeout} ms deadline)`);
  return { status: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() };
}
function must(command: string[], cwd: string, env?: Record<string, string>): string {
  const result = sh(command, cwd, env);
  if (result.status !== 0) throw new Error(`${command.join(" ")} exited ${result.status}: ${result.stderr}`);
  return result.stdout;
}

function command(stage: string, variant: Variant): string[] {
  // --smol matches the bin/ares.js shebang, so the JIT baseline carries the same GC and memory behavior.
  return variant === "aot" ? [join(stage, "run", "ares")] : [BUN, "--smol", "--no-env-file", join(ROOT, "bin", "ares.js")];
}

// One fixture per variant, built identically, so the files a call writes can be compared after masking the root.
function fixture(stage: string, variant: Variant): Fixture {
  const root = join(stage, `fx-${variant}`);
  const repo = join(root, "repo"), bin = join(root, "bin"), home = join(root, "home"), hub = join(root, "hub");
  const tmp = join(root, "tmp"), study = join(root, "study");
  for (const dir of [repo, bin, home, hub, tmp, study, join(home, ".codex")]) mkdirSync(dir, { recursive: true });
  const env: Record<string, string> = {
    HOME: home, AGENTHUB_HOME: hub, TMPDIR: tmp, PATH: `${bin}:${SYSTEM_PATH}`, LANG: "C", NO_COLOR: "1",
    GIT_AUTHOR_NAME: "fixture", GIT_AUTHOR_EMAIL: "fixture@example.invalid", GIT_COMMITTER_NAME: "fixture",
    GIT_COMMITTER_EMAIL: "fixture@example.invalid", GIT_AUTHOR_DATE: FIXED_DATE, GIT_COMMITTER_DATE: FIXED_DATE,
    GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
    CLAUDE_CONFIG_DIR: "", CODEX_HOME: "", KIMI_CODE_HOME: "", PI_CODING_AGENT_DIR: "", QWEN_HOME: "", JCODE_HOME: "",
  };
  // The fixture study is created by the JIT entry so both variants start from identical files, then the
  // creation receipt's volatile timestamp is masked by `mask`. cwd is the study's parent.
  must([...command(stage, "jit"), "init", study, "--question", "Fixture question", "--mode", "survey", "--json"], stage, env);
  const studyId = (JSON.parse(readTextBounded(join(study, "study.json"), 65_536, { noFollow: true })) as { id: string }).id;
  return { root, repo, env, studyId };
}

// Keep durations literal: the playbook polling limits are policy.
// Normalize only verified, path-derived receipt names and fixture study hashes.
export function mask(text: string, fx: Pick<Fixture, "root" | "studyId">, variant: Variant): string {
  if (variant === "aot" && text.includes("/$bunfs")) throw new Error("Compiled output contains /$bunfs; inspect the --keep-stage fixture");
  const studyDir = join(fx.root, "study");
  const ledgerHash = ((): string | undefined => {
    try { return sha256(readBytesBounded(join(studyDir, "ledger.jsonl"), 16 * 1024 * 1024, { noFollow: true })); }
    catch { return undefined; }
  })();
  // Recompute the provenance source hash and each captured file's own sha256 exactly as
  // src/provenance.ts capture() does, over the fixture study's captured files (study.json,
  // ledger.jsonl and the optional files when present), so a sourceSha256, proof sha256 or
  // cursor is normalized only when the recomputation verifies against the fixture. A
  // recomputation that fails (missing or unreadable file, a task/ or runs/ subtree present)
  // leaves the digests untouched, so a mismatch still fails the comparison. A fresh survey
  // fixture has no runs/, task/, executor.json or optional files, so directories is [].
  const capturedHashes = ((): Map<string, string> | undefined => {
    try {
      const optional: [string, number][] = [
        ["executor.json", 65_536], ["study.json", 65_536], ["ledger.jsonl", 64 * 1024 * 1024],
        ["plan.json", 65_536], ["hypotheses.md", 2 * 1024 * 1024],
        ["design/protocol.json", 65_536], ["design/selection.json", 65_536], ["design/final.json", 65_536],
        ["literature/candidates.json", 8 * 1024 * 1024],
        ["design/harness.json", 1_048_576], ["design/harness-stream.json", 16_384], ["design/harness-experience.json", 1_048_576],
        ["proposals/lessons.json", 1_048_576],
        ["paper/plan.json", 65_536], ["paper/manuscript.md", 2 * 1024 * 1024],
        ["paper/build/manuscript.md", 2 * 1024 * 1024], ["paper/build/evidence.json", 8 * 1024 * 1024],
      ];
      if (existsSync(join(studyDir, "task")) || existsSync(join(studyDir, "runs"))) return undefined;
      const files = new Map<string, string>();
      for (const [name, bound] of optional) {
        try { files.set(name, hashFileBounded(join(studyDir, name), bound, { noFollow: true }).sha256); }
        catch { if (existsSync(join(studyDir, name))) return undefined; }
      }
      if (!files.has("study.json") || !files.has("ledger.jsonl")) return undefined;
      return files;
    } catch { return undefined; }
  })();
  const sourceHash = capturedHashes === undefined ? undefined
    : sha256(canonical({ directories: [] as string[], files: [...capturedHashes].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)) }));
  const masked = text
    .split(fx.root).join("<FX>")
    .split(resolve(fx.root, "..")).join("<STAGE>")
    .split(ROOT).join("<ROOT>")
    .split(BUN).join("<BUN>")
    // Only this fixture's own study id is normalized; any other UUID is left
    // untouched, so a variant reporting a different study's id still differs.
    .split(fx.studyId).join("<STUDYID>")
    .replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z/g, "<TIME>")
    .replace(/ares-[a-z-]+-[A-Za-z0-9]{6}/g, "<TMPNAME>");
  let verified = masked;
  for (const file of [".codex/config.toml", ".claude.json"]) {
    const hash = sha256(JSON.stringify([join(fx.root, "home", file), "ares"]));
    verified = verified.replaceAll(`<FX>/hub/research/setup/entry-${hash}.json`, `<FX>/hub/research/setup/entry-<${file}>.json`);
  }
  for (const name of ["ares", `ares@${version}`]) {
    const hash = sha256(join(fx.root, "hub/console/plugins", name + ".json")).slice(0, 16);
    verified = verified.replaceAll(`<FX>/hub/research/setup/console-${hash}.json`, `<FX>/hub/research/setup/console-<${name}>.json`);
  }
  let out = verified;
  if (ledgerHash !== undefined) {
    // study_stream nextCursor: v1:<eventCount>:<ledger digest>. Keep the event count and mask
    // only the verified digest, so a cursor claiming a different position still differs.
    out = out.replace(new RegExp(`v1:(\\d+):${ledgerHash}\\b`, "g"), (_whole, count: string) => `v1:${count}:<LEDGERHASH>`);
  }
  if (sourceHash !== undefined && capturedHashes !== undefined) {
    // provenance sourceSha256 is sha256(canonical({directories, files})) over the captured files,
    // not the ledger digest alone; normalize only the recomputed source hash. The digest fields
    // appear both raw (transcript lines) and backslash-escaped (answers re-serialized into JSON),
    // so each quote may carry a leading backslash that must be preserved.
    out = out.replace(/(\\?)"sourceSha256(\\?)": ?(\\?)"([a-f0-9]{64})(\\?)"/g,
      (whole, q1: string, q2: string, q3: string, hash: string, q4: string) =>
        hash === sourceHash ? `${q1}"sourceSha256${q2}":${q3}"<SOURCEHASH>${q4}"` : whole);
    // Proof hashes: "file" and its captured "sha256" are adjacent in the proof object; normalize
    // only a hash that the recomputation verifies for that exact file.
    out = out.replace(/(\\?)"file(\\?)":(\\?)"([^"\\]+)(\\?)"(\\?),(\\?)"sha256(\\?)":(\\?)"([a-f0-9]{64})(\\?)"/g,
      (whole, q1: string, q2: string, q3: string, file: string, q4: string, q5: string, q6: string, q7: string, q8: string, hash: string, q9: string) =>
        capturedHashes.get(file) === hash
          ? `${q1}"file${q2}":${q3}"${file}${q4}"${q5},${q6}"sha256${q7}":${q8}"<FILEHASH>${q9}"` : whole);
    // provenance cursor: base64url(JSON with .source = source hash) + "." + sha256 of that JSON.
    // Validate the checksum as src/provenance.ts continuation() does before trusting the prefix:
    // sha256 of the decoded JSON must equal the suffix, and the decoded source must be the
    // recomputed source hash, before either is normalized.
    out = out.replace(/([A-Za-z0-9_-]+)\.([a-f0-9]{64})/g, (whole, encoded: string, checksum: string) => {
      try {
        const payload = Buffer.from(encoded, "base64url").toString("utf8");
        if (sha256(payload) !== checksum) return whole;
        if (JSON.parse(payload)?.source !== sourceHash) return whole;
        const decoded = JSON.parse(payload) as Record<string, unknown>;
        decoded.source = "<SOURCEHASH>";
        return `${Buffer.from(JSON.stringify(decoded), "utf8").toString("base64url")}.<CURSORHASH>`;
      } catch { return whole; }
    });
  }
  return out;
}

// Files written: every regular file and symlink under the fixture root, keyed by masked path, valued by masked hash.
export function snapshot(fx: Fixture, variant: Variant): Map<string, string> {
  const files = new Map<string, string>();
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const path = join(dir, entry);
      // Ignore only the runtime caches of the JIT entry.
      if (variant === "jit" && /\/(?:Library\/Caches\/bun|\.cache\/bun|\.bun\/install\/cache)$/.test(path)) continue;
      const info = lstatSync(path);
      if (info.isDirectory()) walk(path);
      else if (info.isSymbolicLink()) files.set(mask(path, fx, variant), "link:" + mask(readlinkSync(path), fx, variant));
      else if (info.isFile()) {
        // One bounded, no-follow read enforces the 4 MiB bound itself: the file is never read
        // unbounded, and a file that grows past the bound between the lstat and the read is refused.
        let body: string;
        try { body = readTextBounded(path, 4 * 1024 * 1024, { noFollow: true }); }
        catch (error) { throw new Error(`fixture file over the 4 MiB snapshot bound or not a regular file: ${path}: ${error instanceof Error ? error.message : error}`); }
        const maskedBody = mask(body, fx, variant);
        files.set(mask(path, fx, variant), createHash("sha256").update(maskedBody).digest("hex").slice(0, 16));
      }
      else files.set(mask(path, fx, variant), "special:" + (info.mode & 0o170000).toString(8));
    }
  };
  walk(fx.root);
  return files;
}
export function changes(before: Map<string, string>, after: Map<string, string>): string[] {
  const out: string[] = [];
  for (const [path, hash] of after) if (before.get(path) !== hash) out.push(`${path}=${hash}`);
  for (const path of before.keys()) if (!after.has(path)) out.push(`${path}=removed`);
  return out.sort();
}

interface Observation { status: number | null; stdout: string; stderr: string; written: string[] }

interface McpRun { status: number; written: string[]; transcript: string; stderr: string; tools: string }
export async function runMcp(stage: string, fx: Fixture, variant: Variant, timeout = 30_000): Promise<McpRun> {
  const study = join(fx.root, "study");
  const before = snapshot(fx, variant);
  const proc = spawn(fx.registered ?? [...command(stage, variant), "mcp"], { cwd: fx.repo, env: fx.env, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  // Both streams are bounded: a server that logs or streams without end must terminate the
  // child, not exhaust memory before the request deadline (REVIEW.md bounded-read rule).
  const STREAM_LIMIT = 32 * 1024 * 1024;
  const stderrText = (async () => {
    const reader = proc.stderr.getReader();
    const decoder = new TextDecoder();
    let text = "", bytes = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return text + decoder.decode();
      bytes += value.byteLength;
      if (bytes > STREAM_LIMIT) { proc.kill("SIGKILL"); throw new Error(`ares mcp (${variant}) exceeded the ${STREAM_LIMIT} byte stderr bound`); }
      text += decoder.decode(value, { stream: true });
    }
  })();
  const reader = proc.stdout.getReader();
  const decoder = new TextDecoder();
  let buffer = "", stdoutBytes = 0;
  // Every stdout line, raw, in arrival order: the initialize response and lines without an id included.
  const transcript: string[] = [];
  const waiters = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  const pump = (async () => {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) { buffer += decoder.decode(); return; }
      stdoutBytes += value.byteLength;
      if (stdoutBytes > STREAM_LIMIT) { proc.kill("SIGKILL"); throw new Error(`ares mcp (${variant}) exceeded the ${STREAM_LIMIT} byte stdout bound`); }
      buffer += decoder.decode(value, { stream: true });
      let newline: number;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline); buffer = buffer.slice(newline + 1);
        transcript.push(line);
        if (!line.trim()) continue;
        const message = JSON.parse(line) as { id?: number };
        if (typeof message.id === "number") waiters.get(message.id)?.resolve(message);
      }
    }
  })().finally(() => {
    for (const waiter of waiters.values()) waiter.reject(new Error(`ares mcp (${variant}) closed stdout with a request pending`));
  });
  // Observe early stream failures even while a request is pending.
  const streams = Promise.all([pump, stderrText]);
  void streams.catch(() => proc.kill("SIGKILL"));
  const send = (message: object) => { proc.stdin.write(JSON.stringify(message) + "\n"); proc.stdin.flush(); };
  const request = (id: number, method: string, params: object) => {
    const answer = new Promise<unknown>((resolve, reject) => waiters.set(id, { resolve, reject }));
    send({ jsonrpc: "2.0", id, method, params });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => { reject(new Error(`ares mcp (${variant}) gave no answer to ${"name" in params ? params.name : method} in ${timeout} ms`)); }, timeout);
    });
    return Promise.race([answer, deadline]).finally(() => clearTimeout(timer));
  };
  try {
    const ok = (answer: unknown, what: string) => {
      const message = answer as { error?: unknown; result?: { isError?: boolean } };
      if (message.error !== undefined) throw new Error(`ares mcp (${variant}) answered ${what} with a protocol error: ${JSON.stringify(message.error)}; reproduce with --keep-stage on the fixture`);
      if (message.result === undefined) throw new Error(`ares mcp (${variant}) answered ${what} without a result; reproduce with --keep-stage on the fixture`);
      if (message.result.isError === true) throw new Error(`ares mcp (${variant}) refused ${what}; reproduce with --keep-stage on the fixture`);
      return answer;
    };
    // A refusal is the structured shape src/mcp.ts failureText returns: a result with isError, whose
    // first text parses as {refused:true, issues:[{code,severity,message}]}. A JSON-RPC protocol error,
    // or any other isError result, is not a refusal and fails here. failureText wraps even unexpected
    // handler exceptions in this shape (code ERROR), so the expected reason is asserted per tool: the
    // call table names the substring the survey-fixture refusal must carry. A refusal for any other
    // reason fails, even though both variants would refuse identically.
    const expectRefusal = (answer: unknown, what: string, reason: string) => {
      const recover = "rerun with --keep-stage and inspect the response in the fixture at " + join(fx.root, "refusal.json");
      const failure = (message: string) => {
        writeAtomic(join(fx.root, "refusal.json"), JSON.stringify(answer), STREAM_LIMIT);
        return new Error(`ares mcp (${variant}) ${message}; ${recover}`);
      };
      const message = answer as { error?: unknown; result?: { isError?: boolean; content?: { type?: string; text?: string }[] } };
      if (message.error !== undefined || message.result?.isError !== true) {
        throw failure(`answered ${what}, expected a refusal`);
      }
      const text = message.result.content?.[0]?.type === "text" ? message.result.content[0].text : undefined;
      let parsed: unknown;
      try { parsed = JSON.parse(text ?? ""); } catch { throw failure(`refused ${what} without a structured refusal`); }
      const shape = parsed as { refused?: unknown; issues?: unknown } | null;
      const valid = shape?.refused === true && Array.isArray(shape.issues) && shape.issues.length > 0 &&
        shape.issues.every(issue => typeof issue === "object" && issue !== null && "code" in issue && "severity" in issue && "message" in issue);
      if (!valid) throw failure(`refused ${what} without the structured refusal shape`);
      const issue = (shape.issues as { code?: unknown; message?: unknown }[])[0];
      if (issue?.code !== "ERROR" || typeof issue.message !== "string" || !issue.message.includes(reason)) {
        throw failure(`refused ${what} for an unexpected reason: ${JSON.stringify(issue)} (expected message containing ${JSON.stringify(reason)})`);
      }
    };
    ok(await request(1, "initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "aot-measure", version: "1" } }), "initialize");
    send({ jsonrpc: "2.0", method: "notifications/initialized" });
    const listed = ok(await request(2, "tools/list", {}), "tools/list") as { result: { tools: { name: string }[] } };
    assert.equal(listed.result.tools.length, ARES_TOOLS.length, "incomplete tools/list");
    // One call per registered read-only tool in src/mcp-tools.ts, so a handler whose behavior diverges
    // in the compiled build is caught, not only the families a first draft sampled. A string third
    // element names the refusal reason the survey fixture must produce (mode-gated or state-dependent
    // tools: plan, attempts, ideas, investigation, retention, lessons, harness, ablation, posthoc,
    // paper check, cite check, executor hash need experiment state or a stored object); expectRefusal
    // asserts that reason, so a variant that answers instead of refusing, or refuses for another
    // reason, fails here. Non-read-only tools are out of scope except ares_gate with action "list",
    // a read-only action on a write-annotated tool.
    const calls: [string, object, string | false][] = [
      ["ares_manifest", {}, false],
      ["ares_status", { study }, false],
      ["ares_gate", { study, action: "list" }, false],
      ["ares_playbook", {}, false],
      ["ares_console_list", {}, false],
      ["ares_lit_list", { study }, false],
      ["ares_lit_queries", { study }, false],
      ["ares_lit_flow", { study }, false],
      ["ares_lit_card_list", { study }, false],
      ["ares_plan_show", { study }, "plan: no committed definition"],
      ["ares_attempt_list", { study }, "study mode must be experiment"],
      ["ares_attempt_show", { study, id: "0000000000000000" }, "study mode must be experiment"],
      ["ares_attempt_logs", { study, id: "0000000000000000" }, "study mode must be experiment"],
      ["ares_autonomy_show", { study }, false],
      ["ares_watch_show", { study }, false],
      ["ares_study_stream", { study }, false],
      ["ares_idea_report", { study }, "study mode must be experiment"],
      ["ares_investigate_show", { study }, "study mode must be experiment"],
      ["ares_rubric_show", { study }, false],
      ["ares_evidence_list", { study }, false],
      ["ares_dataset_list", { study }, false],
      ["ares_dataset_show", { study, name: "missing" }, "dataset show: missing does not exist"],
      ["ares_paper_plan_show", { study }, false],
      ["ares_paper_render_show", { study }, false],
      ["ares_paper_check", { study }, "paper manuscript: missing"],
      ["ares_cite_check", { study, draft: "missing.md" }, "draft: absolute path required"],
      ["ares_renderer_show", { study }, false],
      ["ares_renderer_check", { study }, false],
      ["ares_retention_inspect", { study }, "study mode must be experiment"],
      ["ares_lesson_list", { study }, "study mode must be experiment"],
      ["ares_lessons", { study }, "amem spawn failure"],
      ["ares_lesson_check", { study, name: "missing" }, "study mode must be experiment"],
      ["ares_skill_list", { study }, false],
      ["ares_skill_check", { study, name: "missing" }, false],
      ["ares_lineage_show", { study }, false],
      ["ares_lineage_compare", { study, attempts: ["0000000000000000"] }, false],
      ["ares_harness_show", { study }, "study mode must be experiment"],
      ["ares_harness_stream_show", { study }, "study mode must be experiment"],
      ["ares_experience_select", { study, selection: { controls: [], lessons: [] } }, "study mode must be experiment"],
      ["ares_experience_check", { study, round: "missing", model: "m", runtime: "r" }, "study mode must be experiment"],
      ["ares_review_show", { study }, false],
      ["ares_review_checklist", {}, false],
      ["ares_ablate_show", { study }, "study mode must be experiment"],
      ["ares_posthoc_show", { study }, "study mode must be experiment"],
      ["ares_executor_inputs_hash", { study, path: "missing" }, "study mode must be experiment"],
    ];
    // Completeness guard: every registered read-only tool must appear exactly once above, plus the
    // single write-annotated read-only action ares_gate list. A new read-only tool that nobody
    // exercises here fails the check instead of silently escaping equivalence.
    const registered = ARES_TOOLS.filter(tool => tool.annotations.readOnlyHint === true).map(tool => tool.name).sort();
    const expected = [...registered, "ares_gate"].sort();
    const covered = calls.map(([name]) => name).sort();
    const missing = expected.filter(name => !covered.includes(name));
    const extra = covered.filter(name => !expected.includes(name));
    const gateRows = calls.filter(([name, args]) => name === "ares_gate" && (args as { action?: unknown }).action === "list");
    if (missing.length || extra.length || new Set(covered).size !== covered.length || gateRows.length !== 1) {
      throw new Error(`family session does not cover every read-only tool exactly once (missing: ${missing.join(", ") || "none"}; extra: ${extra.join(", ") || "none"}; duplicates: ${covered.length - new Set(covered).size}; ares_gate list rows: ${gateRows.length})`);
    }
    let id = 10;
    for (const [name, args, refusal] of calls) {
      const answer = await request(id++, "tools/call", { name, arguments: args });
      if (refusal) expectRefusal(answer, name, refusal); else ok(answer, name);
    }
    proc.stdin.end();
    let exitTimer: ReturnType<typeof setTimeout> | undefined;
    const [status, [, stderr]] = await Promise.race([
      Promise.all([proc.exited, streams]),
      new Promise<never>((_, reject) => {
        exitTimer = setTimeout(() => reject(new Error(`ares mcp (${variant}) did not exit and close streams within 10 s of stdin closing`)), 10_000);
      }),
    ]).finally(() => clearTimeout(exitTimer));
    if (buffer) throw new Error(`ares mcp (${variant}) left an incomplete stdout line`);
    if (status !== 0) throw new Error(`ares mcp (${variant}) exited ${status}`);
    return { status, written: changes(before, snapshot(fx, variant)),
      transcript: transcript.map(line => mask(line, fx, variant)).join("\n"),
      stderr: mask(stderr, fx, variant), tools: JSON.stringify(listed.result.tools) };
  } finally {
    if (proc.exitCode === null && proc.signalCode === null) proc.kill("SIGKILL");
    await proc.exited;
  }
}

// Equivalence-only calls, once per variant on its own fixture, in order. Each is run with cwd the fixture
// root so the study path is <FX>/study in both variants.
const equivalenceCalls: string[][] = [
  ["--version"], ["--help"], ["manifest", "--json"], ["playbook"], ["status", "study", "--json"], ["status", "study"],
  ["setup", "codex", "--json"], ["setup", "codex", "--apply", "--json"], ["setup", "claude", "--apply", "--json"],
  ...[[], ["--apply"], ["--undo"]].map(flags => ["setup", "console", "--root", ROOT, ...flags, "--json"]),
];

// Validate each permitted difference before comparing the rest of the report.
// These hosts start with absent configs, so both file images and receipts are deterministic.
function checkHost(stage: string, fx: Fixture, variant: Variant, host: "codex" | "claude", apply: boolean,
  stdout: string, written: string[]): string {
  const root = variant === "jit" ? ROOT : join(stage, "run");
  const entry = variant === "jit" ? { command: "bun", args: ["--smol", join(ROOT, "bin/ares.js"), "mcp"] }
    : { command: join(root, "ares"), args: ["mcp"] };
  const report = JSON.parse(stdout);
  assert.equal(report.root, root);
  assert.deepEqual(report.entry, entry);
  assert.equal(report.applied, apply);
  if (apply) {
    const file = join(fx.root, "home", host === "codex" ? ".codex/config.toml" : ".claude.json");
    const receipt = join(fx.root, "hub/research/setup", `entry-${sha256(JSON.stringify([file, "ares"]))}.json`);
    const config = readTextBounded(file, 65536, { noFollow: true });
    const servers = host === "codex" ? (Bun.TOML.parse(config) as { mcp_servers: unknown }).mcp_servers : JSON.parse(config).mcpServers;
    assert.deepEqual(servers, { ares: entry });
    if (variant === "aot") {
      const { command, args } = servers.ares;
      const registered = [command, ...args];
      if (fx.registered) assert.deepEqual(registered, fx.registered);
      fx.registered = registered;
    }
    const expected = host === "codex"
      ? `"mcp_servers"."ares" = { "command" = ${JSON.stringify(entry.command)}, "args" = [${entry.args.map(arg => JSON.stringify(arg)).join(", ")}] }\n`
      : JSON.stringify({ mcpServers: { ares: entry } });
    assert.equal(config, expected);
    assert.equal(readTextBounded(receipt, 65536, { noFollow: true }), JSON.stringify({
      version: 1, host, file, name: "ares", intent: sha256(JSON.stringify([host, file, "ares", entry])),
      before: { bytes: null, mode: 384 }, after: { bytes: Buffer.from(config).toString("base64"), mode: 384 },
    }));
    assert.deepEqual(written.map(row => row.slice(0, row.lastIndexOf("="))).sort(), [file, receipt].map(path => mask(path, fx, variant)).sort());
    written.length = 0;
  } else assert.deepEqual(written, []);
  return stdout.replace(JSON.stringify({ root, entry }).slice(1, -1), '"root":"<verified>","entry":"<verified>"');
}

function checkConsole(stage: string, jit: Fixture, aot: Fixture) {
  const message = "setup: agent-console must import plugin.ts from disk; run ares setup console --apply --root ABS for an npm install or let asuite register it";
  const stderr = renderError(message, false, false, outputAscii({}, aot.env), 80) + "\n";
  for (const flags of [[], ["--apply"]]) {
    const args = ["setup", "console", ...flags, "--json"];
    const baseline = observe(stage, jit, "jit", args);
    assert.equal(baseline.status, 0);
    assert.equal(baseline.stderr, "");
    assert.deepEqual(observe(stage, aot, "aot", args), { status: 1, stdout: "", stderr, written: [] });
  }
  console.log("setup console without --root: expected refusal, no writes");
}
function observe(stage: string, fx: Fixture, variant: Variant, args: string[]): Observation {
  const before = snapshot(fx, variant);
  const result = sh([...command(stage, variant), ...args], fx.root, fx.env);
  const written = changes(before, snapshot(fx, variant));
  const stdout = args[0] === "setup" && (args[1] === "codex" || args[1] === "claude")
    ? checkHost(stage, fx, variant, args[1], args.includes("--apply"), result.stdout, written) : result.stdout;
  return { status: result.status, stdout: mask(stdout, fx, variant), stderr: mask(result.stderr, fx, variant), written };
}

function differences(jit: Observation, aot: Observation): string[] {
  const parts: string[] = [];
  if (jit.status !== aot.status) parts.push(`exit ${jit.status} vs ${aot.status}`);
  if (jit.stdout !== aot.stdout) parts.push("stdout differs");
  if (jit.stderr !== aot.stderr) parts.push("stderr differs");
  if (JSON.stringify(jit.written) !== JSON.stringify(aot.written)) parts.push(`files written differ: ${[...new Set([...jit.written, ...aot.written])]
    .filter(item => !(jit.written.includes(item) && aot.written.includes(item))).slice(0, 3).join(", ")}`);
  return parts;
}

async function main() {
  const flags = process.argv.slice(2);
  if (!flags.includes("--check") || new Set(flags).size !== flags.length ||
      flags.some(flag => flag !== "--check" && flag !== "--keep-stage")) {
    throw new Error("Usage: bun run scripts/aot-measure.ts --check [--keep-stage]");
  }
  // The stage must sit outside the package, so an executable or fixture can never land under `files`.
  const tempRoot = realpathSync(tmpdir());
  if (tempRoot === realpathSync(ROOT) || tempRoot.startsWith(realpathSync(ROOT) + "/")) {
    throw new Error(`TMPDIR (${tempRoot}) is inside the package; point TMPDIR outside ${ROOT} and run again`);
  }
  const stage = mkdtempSync(join(tempRoot, "ares-aot-stage-"));
  // The stage holds the executable and fixtures: removed on every exit, a failed one included, unless --keep-stage.
  process.on("exit", () => {
    if (flags.includes("--keep-stage")) console.error(`stage kept at ${stage}`);
    else rmSync(stage, { recursive: true, force: true });
  });

  // T1: what `bun check --aot` says about the entry point.
  const check = sh([BUN, "check", "--aot", "--no-pretty", "bin/ares.js"], ROOT);
  if (check.status !== 0) throw new Error(`bun check --aot failed:\n${check.stdout}\n${check.stderr}`);

  // T2: build in the stage, then move the executable away from the build tree.
  const buildDir = join(stage, "build"), runDir = join(stage, "run");
  mkdirSync(buildDir); mkdirSync(runDir);
  const build = sh(compileCommand(join(buildDir, "ares")), ROOT);
  if (build.status !== 0) throw new Error(`bun compile failed:\n${build.stdout}\n${build.stderr}`);
  renameSync(join(buildDir, "ares"), join(runDir, "ares"));
  const probe = "scripts/aot-reuse.ts";
  must(compileCommand(join(buildDir, "reuse"), probe), ROOT);
  renameSync(join(buildDir, "reuse"), join(runDir, "reuse"));
  rmSync(buildDir, { recursive: true, force: true });

  const jitFixture = fixture(stage, "jit"), aotFixture = fixture(stage, "aot");
  const baseline = must([BUN, "--no-env-file", join(ROOT, probe)], stage, jitFixture.env);
  const compiled = must([join(runDir, "reuse")], stage, aotFixture.env);
  assert.match(baseline, /^ares-stage-v2\/reuse-1:[a-f0-9]{64}\n$/);
  if (compiled === COMPILED_SOURCE_MISS + "\n") console.warn(COMPILED_SOURCE_MISS);
  else assert.equal(compiled, baseline, "stage reuse identity differs");
  console.log("stage reuse:", compiled.trim());
  let failed = false;
  for (const args of equivalenceCalls) {
    const jit = observe(stage, jitFixture, "jit", args), aot = observe(stage, aotFixture, "aot", args);
    const parts = differences(jit, aot);
    if (jit.status !== 0 || aot.status !== 0) parts.push(`expected exit 0, got ${jit.status} and ${aot.status}`);
    console.log(`ares ${args.join(" ")}: ${parts.join("; ") || "same"}`);
    if (parts.length) failed = true;
  }
  // Both compiled host configs were parsed and must name this same command.
  assert.ok(aotFixture.registered);
  const jit = await runMcp(stage, jitFixture, "jit"), aot = await runMcp(stage, aotFixture, "aot");
  const parts = differences({ ...jit, stdout: jit.transcript }, { ...aot, stdout: aot.transcript });
  // The unmasked tool list: a path inside a tool description must fail --check even though the
  // masked transcript would compare equal.
  if (jit.tools !== aot.tools) parts.push("tools/list differs");
  console.log(`MCP family session: ${parts.join("; ") || "same"}`);
  checkConsole(stage, jitFixture, aotFixture);
  // Exercise ownership from the same relative layout as an extracted Suite binary.
  const suite = join(stage, "suite"), dir = join(suite, "pkgs", "ares", version, "compiled");
  mkdirSync(dir, { recursive: true });
  const exe = join(dir, "ares");
  renameSync(join(runDir, "ares"), exe);
  try {
    const before = snapshot(aotFixture, "aot");
    const result = sh([exe, "setup", "claude", "--apply", "--json"], aotFixture.root,
      { ...aotFixture.env, AGENT_SUITE_HOME: suite });
    assert.equal(result.status, 1);
    assert.equal(result.stderr, "");
    assert.equal(JSON.parse(mask(result.stdout, aotFixture, "aot")).actions[0].code, "suite-managed");
    assert.deepEqual(snapshot(aotFixture, "aot"), before);
    console.log("Suite ownership: refused without writes");
  } finally { renameSync(exe, join(runDir, "ares")); }
  if (existsSync(join(ROOT, "ares"))) throw new Error("a compiled executable appeared in the package root");
  if (failed || parts.length) process.exitCode = 1;
}

if (import.meta.main) await main();

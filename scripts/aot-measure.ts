// Measure the #299 build, or check the release build against the JIT entry (T4).
//
// The stage is built with --asset for every file read from disk next to the module (src/exp producer sources,
// src/ui panel assets, package.json): without the assets those reads resolve under /$bunfs/root and fail. The
// setup root also resolves under /$bunfs/root in a compiled build, so the entry it writes is not usable on disk
// (see docs/receipts/299-bun-compile.md).
//
// The compiled stage is built under a temporary directory outside the package, moved away from its build tree, and
// removed at the end unless --keep-stage is given. Nothing here is committed, published or reachable from `files`.
// Every call runs against a synthetic fixture repository with its own HOME and AGENTHUB_HOME, and a PATH of the
// fixture bin plus the system directories, so no real ledger, host config or network is touched.
//
//   bun scripts/aot-measure.ts [--runs N] [--warmup N] [--out FILE.json] [--keep-stage]
//   bun scripts/aot-measure.ts --check
//
// Prints the receipt tables as Markdown on stdout; --out also writes the raw samples as JSON.
import { spawn, spawnSync } from "bun";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, realpathSync, mkdirSync, mkdtempSync, readdirSync, readlinkSync, renameSync,
  rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { arch, cpus, platform, release, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ARES_TOOLS } from "../src/mcp-tools.ts";
import { canonical } from "../src/plan/state.ts";
import { hashFileBounded, readBytesBounded, readTextBounded, sha256 } from "../src/study.ts";

const VALUE_FLAGS = new Set(["--runs", "--warmup", "--out"]);
const BOOL_FLAGS = new Set(["--keep-stage", "--check"]);
const parsed = new Map<string, string>();
for (let at = 0; at < process.argv.length - 2; at++) {
  const token = process.argv[at + 2]!;
  if (BOOL_FLAGS.has(token)) {
    if (parsed.has(token)) throw new Error(`${token} is given more than once`);
    parsed.set(token, "");
  } else if (VALUE_FLAGS.has(token)) {
    const value = process.argv[at + 3];
    if (parsed.has(token)) throw new Error(`${token} is given more than once`);
    if (value === undefined || value.startsWith("-") || value.trim() === "") throw new Error(`${token} needs a non-empty value`);
    parsed.set(token, value);
    at++;
  } else throw new Error(`unknown option ${token}`);
}
const CHECK = parsed.has("--check");
if (CHECK && [...parsed.keys()].some(key => key !== "--check" && key !== "--keep-stage")) {
  throw new Error("--check runs alone, without measurement options");
}
const integer = (text: string) => /^\d+$/.test(text) ? Number(text) : Number.NaN;
const RUNS = integer(parsed.get("--runs") ?? "15"), WARMUP = integer(parsed.get("--warmup") ?? "2");
// The 25% gate is decided only at the design sample: >= 15 runs after >= 2 warm-ups.
const gateReady = RUNS >= 15 && WARMUP >= 2;
if (!Number.isSafeInteger(RUNS) || RUNS < 1 || !Number.isSafeInteger(WARMUP) || WARMUP < 0) {
  throw new Error("--runs takes a positive integer and --warmup a non-negative integer");
}
const OUT = parsed.has("--out") ? resolve(parsed.get("--out")!) : undefined;
const KEEP = parsed.has("--keep-stage");
const ROOT = resolve(import.meta.dir, "..");
// The compiled executable name is reserved: writing the report over it would destroy
// evidence before the end-of-run sentinel could fire.
if (OUT === join(ROOT, "ares")) throw new Error("--out must not be the reserved executable name in the package root (ares)");
const BUN = process.execPath;
const SYSTEM_PATH = "/usr/bin:/bin";
const FIXED_DATE = "2026-01-01T00:00:00Z";

type Variant = "jit" | "aot";
const VARIANTS: readonly Variant[] = ["jit", "aot"];
// The stage must sit outside the package, so an executable or fixture can never land under `files`.
const tempRoot = realpathSync(tmpdir());
if (tempRoot === realpathSync(ROOT) || tempRoot.startsWith(realpathSync(ROOT) + "/")) {
  throw new Error(`TMPDIR (${tempRoot}) is inside the package; point TMPDIR outside ${ROOT} and run again`);
}
const stage = mkdtempSync(join(tempRoot, "ares-aot-stage-"));
// The stage holds the executable and fixtures: removed on every exit, a failed one included, unless --keep-stage.
process.on("exit", () => {
  if (KEEP) console.error(`stage kept at ${stage}`);
  else rmSync(stage, { recursive: true, force: true });
});

function sh(command: string[], cwd: string, env: Record<string, string> = process.env as Record<string, string>) {
  const result = spawnSync(command, { cwd, env, stdout: "pipe", stderr: "pipe", maxBuffer: 32 * 1024 * 1024 });
  if (result.exitedDueToMaxBuffer) throw new Error(`${command.join(" ")} exceeded the 32 MiB output bound`);
  if (result.exitCode === null) throw new Error(`${command.join(" ")} was killed by signal ${result.signalCode}`);
  return { status: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() };
}
function must(command: string[], cwd: string, env?: Record<string, string>): string {
  const result = sh(command, cwd, env);
  if (result.status !== 0) throw new Error(`${command.join(" ")} exited ${result.status}: ${result.stderr}`);
  return result.stdout;
}
function hostGit(): string {
  const found = sh(["/bin/sh", "-c", "command -v git"], ROOT).stdout.trim();
  if (!found.startsWith("/")) throw new Error("git is not on PATH");
  return found;
}

// T1: what `bun check --aot` says about the entry point.
const check = sh([BUN, "check", "--aot", "--no-pretty", "bin/ares.js"], ROOT);
if (CHECK && check.status !== 0) throw new Error(`bun check --aot failed:\n${check.stdout}\n${check.stderr}`);

// T2: build in the stage, then move the executable away from the build tree.
const buildDir = join(stage, "build"), runDir = join(stage, "run");
mkdirSync(buildDir); mkdirSync(runDir);
const now = () => CHECK ? 0 : performance.now();
const buildStart = now();
const assets = ["--asset", "src/ui", "--asset", "src/exp", "--asset", "package.json"];
const build = sh([BUN, "compile", "bin/ares.js", ...assets, "--outfile", join(buildDir, "ares")], ROOT);
const buildMs = now() - buildStart;
if (build.status !== 0) throw new Error(`bun compile failed:\n${build.stdout}\n${build.stderr}`);
const exe = join(runDir, "ares");
renameSync(join(buildDir, "ares"), exe);
rmSync(buildDir, { recursive: true, force: true });
const exeBytes = statSync(exe).size;

function command(variant: Variant): string[] {
  // --smol matches the bin/ares.js shebang, so the JIT baseline carries the same GC and memory behavior.
  return variant === "aot" ? [exe] : [BUN, "--smol", "--no-env-file", join(ROOT, "bin", "ares.js")];
}

interface Fixture { root: string; repo: string; bin: string; env: Record<string, string>; base: string; head: string; studyId: string }

// One fixture per variant, built identically, so the files a call writes can be compared after masking the root.
function fixture(variant: Variant): Fixture {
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
  must([...command("jit"), "init", study, "--question", "Fixture question", "--mode", "survey", "--json"], stage, env);
  const studyId = (JSON.parse(readTextBounded(join(study, "study.json"), 65_536, { noFollow: true })) as { id: string }).id;
  return { root, repo, bin, env, base: "", head: "", studyId };
}

// Masking covers paths and times only: the fixture root, the stage, both entry paths, temp names, timestamps, durations.
// The compiled build's root is /$bunfs/root; normalizing it makes setup output comparable between variants.
// Setup receipt names hash the absolute config path (src/setup.ts:198,290), which differs per fixture home, so
// receipt names in the setup receipt dirs are normalized by kind and verified against the config path.
// Receipt `intent` is a digest over [host, file, name, entry] (@staix/agent-hosts receipt.ts); the entry
// path differs by build (package root vs /$bunfs/root), so the digest is verified against the fixture's
// config path and each variant's own entry, then normalized. A digest that does not verify is left
// untouched, so a wrong intent still fails the comparison.
// The only other build-independent 64-hex digests are study-derived: the study_stream nextCursor
// (sha256 of the fixture ledger bytes) and the provenance source hash (sha256 of the canonical
// capture over the fixture's study files, which embed the random per-fixture study id). Those are
// masked only where a verified recomputation matches the fixture, never wholesale.
function mask(text: string, fx: Fixture, variant: Variant): string {
  const digest = (value: unknown): string => createHash("sha256").update(JSON.stringify(value)).digest("hex");
  const entryIntent = (root: string): string =>
    digest(["codex", join(fx.root, "home/.codex/config.toml"), "ares",
      { command: "bun", args: ["--smol", join(root, "bin/ares.js"), "mcp"] }]);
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
    .split(stage).join("<STAGE>")
    .split(ROOT).join("<ROOT>")
    .split(BUN).join("<BUN>")
    .split("/$bunfs/root").join("<ROOT>")
    // Only this fixture's own study id is normalized; any other UUID is left
    // untouched, so a variant reporting a different study's id still differs.
    .split(fx.studyId).join("<STUDYID>")
    .replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z/g, "<TIME>")
    .replace(/ares-[a-z-]+-[A-Za-z0-9]{6}/g, "<TMPNAME>")
    .replace(/\b\d+(?:\.\d+)? ?(?:ms|s)\b/g, "<DUR>")
    // Only the digest for this fixture's own variant entry verifies: a JIT fixture's receipt must
    // carry the package-root entry, an AOT fixture's the /$bunfs/root entry. Accepting either for
    // both would hide a receipt whose intent was computed for the other variant's entry.
    .replace(/"intent":\s*"([a-f0-9]{64})"/g, (whole, hash: string) =>
      hash === entryIntent(variant === "aot" ? "/$bunfs/root" : ROOT) ? '"intent":"<INTENT>"' : whole);
  const verifyReceipt = (kind: string, hash: string, hex: number, digestInput: () => string): string => {
    const expected = createHash("sha256").update(digestInput()).digest("hex").slice(0, hex);
    return hash === expected ? `${kind}-<PATHHASH>.json` : `${kind}-${hash}.json`;
  };
  const verified = masked
    .replace(/<FX>\/hub\/research\/setup\/entry-([a-f0-9]{64})\.json/g, (_, hash) =>
      `<FX>/hub/research/setup/${verifyReceipt("entry", hash, 64, () => JSON.stringify([join(fx.root, "home/.codex/config.toml"), "ares"]))}`)
    .replace(/<FX>\/hub\/research\/setup\/console-([a-f0-9]{16})\.json/g, (_, hash) =>
      `<FX>/hub/research/setup/${verifyReceipt("console", hash, 16, () => join(fx.root, "hub/console/plugins/ares.json"))}`);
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
function snapshot(fx: Fixture, variant: Variant): Map<string, string> {
  const files = new Map<string, string>();
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const path = join(dir, entry);
      // Git's own store, and Bun's runtime transpiler cache (written by the JIT entry under HOME), are not ares output.
      if (path === join(fx.repo, ".git") || /\/(?:Library\/Caches\/bun|\.cache\/bun|\.bun\/install\/cache)$/.test(path)) continue;
      const info = lstatSync(path);
      if (info.isDirectory()) walk(path);
      else if (info.isSymbolicLink()) files.set(mask(path, fx, variant), "link:" + mask(readlinkSync(path), fx, variant));
      else if (info.isFile()) {
        // One bounded, no-follow read enforces the 4 MiB bound itself: the file is never read
        // unbounded, and a file that grows past the bound between the lstat and the read is refused.
        let body: string;
        try { body = readTextBounded(path, 4 * 1024 * 1024, { noFollow: true }); }
        catch (error) { throw new Error(`fixture file over the 4 MiB snapshot bound or not a regular file: ${path}: ${error instanceof Error ? error.message : error}`); }
        // Setup receipts store the written config as a base64 "after.bytes" and the whole receipt file
        // itself is base64(JSON). Decode and mask one level (receipt) then two (before/after images) so
        // the entry-path difference (ROOT vs /$bunfs/root) is normalized before hashing, like stdout.
        // Decode order: mask the raw text, decode each quoted base64 run, mask the decoded text, and
        // re-encode; nested images keep their own base64, so decoding once more normalizes them too.
        const decodeMask = (text: string): string => text.replace(/"([A-Za-z0-9+/]{16,}={0,2})"/g, (whole, encoded) => {
          const decoded = Buffer.from(encoded, "base64").toString("utf8");
          return Buffer.from(decoded, "utf8").toString("base64") === encoded
            ? `"${Buffer.from(mask(decoded, fx, variant), "utf8").toString("base64")}"` : whole;
        });
        const maskedBody = decodeMask(decodeMask(mask(body, fx, variant)));
        files.set(mask(path, fx, variant), createHash("sha256").update(maskedBody).digest("hex").slice(0, 16));
      }
      // Special files (FIFOs, devices) are never read: opening one could hang the check.
    }
  };
  walk(fx.root);
  return files;
}
function changes(before: Map<string, string>, after: Map<string, string>): string[] {
  const out: string[] = [];
  for (const [path, hash] of after) if (before.get(path) !== hash) out.push(`${path}=${hash}`);
  for (const path of before.keys()) if (!after.has(path)) out.push(`${path}=removed`);
  return out.sort();
}

interface Sample { wallMs: number; cpuMs: number; rssMb: number }
interface Observation { status: number | null; stdout: string; stderr: string; written: string[] }

function maxRssMb(bytesOrKb: bigint | number): number {
  // Bun reports maxRSS in bytes on every platform.
  return Number(bytesOrKb) / (1024 * 1024);
}

// Each CLI call runs under a fresh probe process that starts it once and reports its wall time, CPU and peak RSS. On
// Linux, Bun's per-child maxRSS is the high-water mark of every child the parent has waited for, so measuring from this
// long-lived process would report the largest call so far. The probe's own start is outside the timed span.
const probe = join(stage, "probe.ts");
if (!CHECK) writeFileSync(probe, `
const { cmd, cwd, env } = JSON.parse(await Bun.stdin.text());
const start = performance.now();
const result = Bun.spawnSync(cmd, { cwd, env, stdout: "pipe", stderr: "pipe", maxBuffer: 8 * 1024 * 1024 });
if (result.exitedDueToMaxBuffer) throw new Error("CLI call exceeded the 8 MiB output bound");
if (result.exitCode === null) throw new Error(\`CLI call killed by signal \${result.signalCode}\`);
const wallMs = performance.now() - start;
const usage = result.resourceUsage;
process.stdout.write(JSON.stringify({ wallMs, cpuMs: Number(usage.cpuTime.user + usage.cpuTime.system) / 1000,
  rssMb: Number(usage.maxRSS) / (1024 * 1024), status: result.exitCode,
  stdout: result.stdout.toString("base64"), stderr: result.stderr.toString("base64") }));
`);

function runCli(fx: Fixture, variant: Variant, args: string[], watch = false): { sample: Sample; obs: Observation } {
  const before = watch ? snapshot(fx, variant) : undefined;
  // Sized for the base64 expansion of the probe's 8 MiB inner bound, plus the report envelope.
  const result = spawnSync([BUN, "--no-env-file", probe], { cwd: stage, env: process.env, stdout: "pipe", stderr: "pipe", maxBuffer: 12 * 1024 * 1024,
    stdin: Buffer.from(JSON.stringify({ cmd: [...command(variant), ...args], cwd: fx.root, env: fx.env })) });
  if (result.exitedDueToMaxBuffer) throw new Error(`timed probe exceeded the 12 MiB output bound for ares ${args.join(" ")} (${variant})`);
  if (result.exitCode === null) throw new Error(`timed probe killed by signal ${result.signalCode} for ares ${args.join(" ")} (${variant})`);
  if (result.exitCode !== 0) throw new Error(`probe failed: ${result.stderr.toString()}`);
  const report = JSON.parse(result.stdout.toString()) as Sample & { status: number | null; stdout: string; stderr: string };
  const text = (value: string) => mask(Buffer.from(value, "base64").toString("utf8"), fx, variant);
  return {
    sample: { wallMs: report.wallMs, cpuMs: report.cpuMs, rssMb: report.rssMb },
    obs: { status: report.status, stdout: text(report.stdout), stderr: text(report.stderr),
      written: before ? changes(before, snapshot(fx, variant)) : [] },
  };
}

// Linux exposes a live process's high-water RSS; elsewhere the parent's per-child figure is used.
function highWaterMb(pid: number): number | undefined {
  try {
    const line = readTextBounded(`/proc/${pid}/status`, 256 * 1024, { noFollow: true }).split("\n").find(row => row.startsWith("VmHWM:"));
    return line === undefined ? undefined : Number(line.replace(/\D+/g, "")) / 1024;
  } catch { return undefined; }
}

function peak(hwm: number | undefined, maxRss: bigint | number | undefined, variant: Variant): number {
  // On Linux the parent's per-child maxRSS is the high-water mark of every child it has waited
  // for, including the compiler, so an unreadable VmHWM must refuse the sample, not silently
  // fall back to that number. Other platforms have no /proc and use the per-child figure.
  if (platform() === "linux" && hwm === undefined) {
    throw new Error(`no VmHWM reading for ares mcp (${variant}) on Linux; refusing the parent's maxRSS fallback; check procfs access and VmHWM availability for child processes, then rerun`);
  }
  const value = hwm ?? (maxRss === undefined ? undefined : maxRssMb(maxRss));
  if (value === undefined || !(value > 0)) throw new Error(`no peak RSS reading for ares mcp (${variant})`);
  return value;
}

// MCP over stdio: start, initialize, tools/list; then idle RSS; then calls. Responses are matched by id.
interface McpRun { status: number | null; written: string[]; transcript: string; stderr: string; startMs: number; idleRssMb: number; callMs: number; peakRssMb: number; tools: string; results: Record<string, string> }
async function runMcp(fx: Fixture, variant: Variant, families: boolean): Promise<McpRun> {
  const study = join(fx.root, "study");
  const before = snapshot(fx, variant);
  const start = now();
  const proc = spawn([...command(variant), "mcp"], { cwd: fx.repo, env: fx.env, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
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
      if (bytes > STREAM_LIMIT) { proc.kill(); throw new Error(`ares mcp (${variant}) exceeded the ${STREAM_LIMIT} byte stderr bound`); }
      text += decoder.decode(value, { stream: true });
    }
  })();
  const reader = proc.stdout.getReader();
  const decoder = new TextDecoder();
  let buffer = "", stdoutBytes = 0;
  // Every stdout line, raw, in arrival order: the initialize response and lines without an id included.
  // Masking is deferred until after startMs and callMs are recorded, so fixture hashing never
  // pollutes the MCP startup or call timing.
  const transcript: string[] = [];
  const waiters = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  const pump = (async () => {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) { buffer += decoder.decode(); return; }
      stdoutBytes += value.byteLength;
      if (stdoutBytes > STREAM_LIMIT) { proc.kill(); throw new Error(`ares mcp (${variant}) exceeded the ${STREAM_LIMIT} byte stdout bound`); }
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
  const send = (message: object) => { proc.stdin.write(JSON.stringify(message) + "\n"); proc.stdin.flush(); };
  const request = (id: number, method: string, params: object) => {
    const answer = new Promise<unknown>((resolve, reject) => waiters.set(id, { resolve, reject }));
    send({ jsonrpc: "2.0", id, method, params });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => { proc.kill(); reject(new Error(`ares mcp (${variant}) gave no answer to ${method} in 30 s`)); }, 30_000);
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
    const message = answer as { error?: unknown; result?: { isError?: boolean; content?: { type?: string; text?: string }[] } };
    if (message.error !== undefined || message.result?.isError !== true) {
      throw new Error(`ares mcp (${variant}) answered ${what}, expected a refusal`);
    }
    const text = message.result.content?.[0]?.type === "text" ? message.result.content[0].text : undefined;
    let parsed: unknown;
    try { parsed = JSON.parse(text ?? ""); } catch { throw new Error(`ares mcp (${variant}) refused ${what} without a structured refusal`); }
    const shape = parsed as { refused?: unknown; issues?: unknown };
    const valid = shape.refused === true && Array.isArray(shape.issues) && shape.issues.length > 0 &&
      shape.issues.every(issue => typeof issue === "object" && issue !== null && "code" in issue && "severity" in issue && "message" in issue);
    if (!valid) throw new Error(`ares mcp (${variant}) refused ${what} without the structured refusal shape`);
    const issue = (shape.issues as { code?: unknown; message?: unknown }[])[0];
    if (issue?.code !== "ERROR" || typeof issue.message !== "string" || !issue.message.includes(reason)) {
      throw new Error(`ares mcp (${variant}) refused ${what} for an unexpected reason: ${JSON.stringify(issue)} (expected message containing ${JSON.stringify(reason)})`);
    }
  };
  ok(await request(1, "initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "aot-measure", version: "1" } }), "initialize");
  send({ jsonrpc: "2.0", method: "notifications/initialized" });
  const listed = ok(await request(2, "tools/list", {}), "tools/list") as { result: { tools: { name: string }[] } };
  const startMs = now() - start;
  let idleRssMb = 0;
  if (!CHECK) {
    await Bun.sleep(300);
    const ps = sh(["ps", "-o", "rss=", "-p", String(proc.pid)], fx.repo);
    if (ps.status !== 0) throw new Error(`ps -o rss= -p ${proc.pid} exited ${ps.status} for ares mcp (${variant}): ${ps.stderr.trim()}; check that ps can see the child under the same account (process visibility), then rerun`);
    if (!/^\d+$/.test(ps.stdout.trim())) throw new Error(`ps -o rss= -p ${proc.pid} gave non-numeric output for ares mcp (${variant}): ${JSON.stringify(ps.stdout.trim())}; check ps -o rss= -p against a live child under the same account, then rerun`);
    idleRssMb = Number(ps.stdout.trim()) / 1024;
  }
  const callStart = now();
  // The timed call must succeed, so failure handling is never counted as work.
  const rules = ok(await request(3, "tools/call", { name: "ares_status", arguments: { study } }), "ares_status");
  const callMs = now() - callStart;
  // Raw answers, masked at return, after the timing spans.
  const rawResults: Record<string, string> = { ares_status: JSON.stringify(rules) };
  if (families) {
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
      rawResults[name] = JSON.stringify(answer);
    }
  }
  const hwm = CHECK ? undefined : highWaterMb(proc.pid);
  proc.stdin.end();
  let exitTimer: ReturnType<typeof setTimeout> | undefined;
  const status = await Promise.race([proc.exited, new Promise<never>((_, reject) => {
    exitTimer = setTimeout(() => reject(new Error(`ares mcp (${variant}) did not exit within 10 s of stdin closing`)), 10_000);
  })]).finally(() => clearTimeout(exitTimer));
  // Both modes await the pump and reject an unterminated final buffer, so trailing stdout
  // without a newline cannot slip past the timed comparison.
  await pump;
  if (buffer) throw new Error(`ares mcp (${variant}) left an incomplete stdout line`);
  if (status !== 0) throw new Error(`ares mcp (${variant}) exited ${status}`);
  const results: Record<string, string> = {};
  for (const [name, raw] of Object.entries(rawResults)) results[name] = mask(raw, fx, variant);
  return { status, written: changes(before, snapshot(fx, variant)), transcript: transcript.map(line => mask(line, fx, variant)).join("\n"), stderr: mask(await stderrText, fx, variant), startMs, idleRssMb, callMs, peakRssMb: CHECK ? 0 : peak(hwm, proc.resourceUsage()?.maxRSS, variant),
    tools: JSON.stringify(listed.result.tools), results };
  } finally {
    // Every path, a failed one included, reaps the child.
    if (proc.exitCode === null) { proc.kill(); await proc.exited; }
  }
}

function pct(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]!;
}
const f1 = (value: number) => value.toFixed(1);

const fixtures = { jit: fixture("jit"), aot: fixture("aot") } as const;

// Equivalence-only calls, once per variant on its own fixture, in order. Each is run with cwd the fixture
// root so the study path is <FX>/study in both variants.
const equivalenceCalls: string[][] = [
  ["--version"], ["--help"], ["manifest", "--json"], ["playbook"], ["status", "study", "--json"], ["status", "study"],
  ["setup", "codex", "--json"], ["setup", "codex", "--apply", "--json"], ["setup", "console", "--json"],
  ["setup", "console", "--apply", "--json"],
];
function observe(variant: Variant, args: string[]): Observation {
  const fx = fixtures[variant];
  if (!CHECK) return runCli(fx, variant, args, true).obs;
  const before = snapshot(fx, variant);
  const result = sh([...command(variant), ...args], fx.root, fx.env);
  return { status: result.status, stdout: mask(result.stdout, fx, variant), stderr: mask(result.stderr, fx, variant),
    written: changes(before, snapshot(fx, variant)) };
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

const equivalence: { call: string; same: boolean; detail?: string; jit: Observation; aot: Observation }[] = [];
for (const args of equivalenceCalls) {
  const jit = observe("jit", args), aot = observe("aot", args);
  const parts = differences(jit, aot);
  equivalence.push({ call: args.join(" "), same: parts.length === 0, ...(parts.length ? { detail: parts.join("; ") } : {}), jit, aot });
}
function checkCli(): boolean {
  // mask() normalizes the compiled build's /$bunfs/root root and the path-hashed setup receipt names,
  // so every call including setup must be fully identical (stdout, stderr, written files). A setup
  // call that writes an incorrect plugin digest or corrupts a config differs in the masked hash and
  // fails here; there is no whitelist. Every call is expected to succeed, so a shared failure
  // (both variants exit non-zero with the same output) fails here too.
  let failed = false;
  for (const { call, same, detail, jit, aot } of equivalence) {
    if (!same || jit.status !== 0 || aot.status !== 0) {
      failed = true;
      if (!detail && (jit.status !== 0 || aot.status !== 0)) console.log(`ares ${call}: exit ${jit.status} vs ${aot.status} (expected 0)`);
    }
    console.log(`ares ${call}: ${detail ?? "same"}`);
  }
  return !failed;
}

const cliPassed = CHECK && checkCli();
const mcpEquivalence = { jit: await runMcp(fixtures.jit, "jit", true), aot: await runMcp(fixtures.aot, "aot", true) };
if (CHECK) {
  const { jit, aot } = mcpEquivalence;
  const parts = differences({ ...jit, stdout: jit.transcript }, { ...aot, stdout: aot.transcript });
  // The unmasked tool list: a path inside a tool description must fail --check even though the
  // masked transcript would compare equal. familySame carries the same test in measurement mode.
  if (jit.tools !== aot.tools) parts.push("tools/list differs");
  for (const name of Object.keys(jit.results)) {
    if (jit.results[name] !== aot.results[name]) parts.push(`${name} differs`);
  }
  console.log(`MCP family session: ${parts.join("; ") || "same"}`);
  process.exit(cliPassed && !parts.length ? 0 : 1);
}

// Timed CLI ops, interleaved, after warm-up, each variant on its own fixture with the same state.
const OPS: Record<string, string[]> = {
  "--version": ["--version"], "--help": ["--help"], "status study": ["status", "study"],
};
const samples: Record<string, Record<Variant, Sample[]>> = {};
const timedMismatch: string[] = [];
for (const [op, args] of Object.entries(OPS)) {
  samples[op] = { jit: [], aot: [] };
  const reference: Partial<Record<Variant, string>> = {};
  for (let index = 0; index < WARMUP + RUNS; index++) {
    for (const variant of index % 2 === 0 ? VARIANTS : [...VARIANTS].reverse()) {
      // Files are snapshotted outside the timed span: the probe times only the call itself.
      const { sample, obs } = runCli(fixtures[variant], variant, args, true);
      const key = JSON.stringify([obs.status, obs.stdout, obs.stderr, obs.written]);
      reference[variant] ??= key;
      if (reference[variant] !== key) timedMismatch.push(`${op} ${variant} run ${index} drifted`);
      // Only a successful call is timed work; a shared failure would otherwise pass as equivalent.
      if (obs.status !== 0) throw new Error(`timed op ${op} (${variant}) exited ${obs.status}`);
      if (index >= WARMUP) samples[op]![variant].push(sample);
    }
  }
  if (reference.jit !== reference.aot) timedMismatch.push(`${op}: jit and aot differ`);
}
// Timed MCP sessions all send the same requests in the same order, so each session's whole masked stdout is compared:
// with its own variant's first timed session (drift), and per round with the other variant's session (JIT vs AOT).
const mcp: Record<Variant, McpRun[]> = { jit: [], aot: [] };
const mcpReference: Partial<Record<Variant, McpRun>> = {};
const sessionKey = (run: McpRun) => JSON.stringify([run.status, run.transcript, run.stderr, run.written, run.tools]);
for (let index = 0; index < WARMUP + RUNS; index++) {
  const round: Partial<Record<Variant, McpRun>> = {};
  for (const variant of index % 2 === 0 ? VARIANTS : [...VARIANTS].reverse()) {
    const run = await runMcp(fixtures[variant], variant, false);
    round[variant] = run;
    mcpReference[variant] ??= run;
    if (sessionKey(run) !== sessionKey(mcpReference[variant]!) || run.written.length !== 0) {
      timedMismatch.push(`mcp ${variant} run ${index} drifted`);
    }
    if (index >= WARMUP) mcp[variant].push(run);
  }
  if (sessionKey(round.jit!) !== sessionKey(round.aot!)) timedMismatch.push(`mcp run ${index}: jit and aot stdout differ`);
}
// The family sessions (one per variant) are compared in full the same way.
const familySame = sessionKey(mcpEquivalence.jit) === sessionKey(mcpEquivalence.aot) && mcpEquivalence.jit.tools === mcpEquivalence.aot.tools;

// Report.
const bunVersion = sh([BUN, "--version"], ROOT).stdout.trim();
// A remote mirror carries no .git, so the caller names the commit there.
const commit = process.env.ARES_MEASURE_COMMIT ?? sh(["git", "rev-parse", "HEAD"], ROOT).stdout.trim();
const pkg = JSON.parse(readTextBounded(join(ROOT, "package.json"), 65_536, { noFollow: true })) as { version: string };
const lines: string[] = [];
lines.push(`### ${platform()} ${arch()}`, "",
  `- commit \`${commit}\` (agent-research ${pkg.version}), Bun ${bunVersion} for both variants, ${cpus().length} CPUs, kernel ${release()}`,
  `- JIT: \`bun --smol --no-env-file bin/ares.js\` (the shebang's command, plus --no-env-file); AOT: \`bun compile bin/ares.js\`, moved out of its build tree`,
  `- executable ${(exeBytes / 1e6).toFixed(1)} MB, built in ${(buildMs / 1000).toFixed(1)} s`,
  `- ${RUNS} timed runs per op and variant after ${WARMUP} warm-ups, variants interleaved; CLI cwd is the fixture root (so \`status study\` resolves the relative study path), MCP cwd is the fixture repository with the study passed as an absolute path`, "",
  "| op | JIT p50 / p95 wall ms | AOT p50 / p95 wall ms | JIT p50 CPU ms | AOT p50 CPU ms | JIT peak RSS MiB | AOT peak RSS MiB | p50 wall change | >=25% lower |",
  "|---|---|---|---|---|---|---|---|---|");
const gate: Record<string, boolean> = {};
for (const [op, byVariant] of Object.entries(samples)) {
  const j = byVariant.jit, a = byVariant.aot;
  const jw = pct(j.map(s => s.wallMs), 50), aw = pct(a.map(s => s.wallMs), 50);
  const change = (aw - jw) / jw * 100;
  const gated = op !== "--help";
  if (gated && gateReady) gate[op] = change <= -25;
  lines.push(`| \`${op}\` | ${f1(jw)} / ${f1(pct(j.map(s => s.wallMs), 95))} | ${f1(aw)} / ${f1(pct(a.map(s => s.wallMs), 95))} | ` +
    `${f1(pct(j.map(s => s.cpuMs), 50))} | ${f1(pct(a.map(s => s.cpuMs), 50))} | ${f1(Math.max(...j.map(s => s.rssMb)))} | ` +
    `${f1(Math.max(...a.map(s => s.rssMb)))} | ${change.toFixed(0)}% | ${gated ? (gateReady ? (gate[op] ? "met" : "not met") : "exploratory") : "not gated"} |`);
}
const mj = mcp.jit, ma = mcp.aot;
const mcpRow = (label: string, pick: (run: McpRun) => number) =>
  `| ${label} | ${f1(pct(mj.map(pick), 50))} / ${f1(pct(mj.map(pick), 95))} | ${f1(pct(ma.map(pick), 50))} / ${f1(pct(ma.map(pick), 95))} |`;
const startChange = (pct(ma.map(r => r.startMs), 50) - pct(mj.map(r => r.startMs), 50)) / pct(mj.map(r => r.startMs), 50) * 100;
if (gateReady) gate["mcp start to tools/list"] = startChange <= -25;
lines.push("", "| MCP over stdio | JIT p50 / p95 | AOT p50 / p95 |", "|---|---|---|",
  mcpRow("start to `tools/list` ms", r => r.startMs), mcpRow("idle RSS MiB (300 ms after `tools/list`)", r => r.idleRssMb),
  mcpRow("one call (`ares_status study`) ms", r => r.callMs), mcpRow("peak RSS MiB over the session", r => r.peakRssMb),
  "", `MCP start to \`tools/list\` p50 change ${startChange.toFixed(0)}%: ${gateReady ? (gate["mcp start to tools/list"] ? "met" : "not met") : "exploratory"}.`);
lines.push("", "Equivalence (exit status, masked stdout and stderr, files written):", "");
for (const row of equivalence) lines.push(`- \`ares ${row.call}\`: ${row.same ? "same" : `DIFFERS (${row.detail})`} (exit ${row.jit.status})`);
lines.push(`- MCP family session, whole masked stdout and stderr (initialize, tools/list, every call): ${familySame ? "same" : "DIFFERS"}`);
lines.push(`- MCP session exit status: ${mcpEquivalence.jit.status === mcpEquivalence.aot.status ? "same" : "DIFFERS"} (${mcpEquivalence.jit.status})`);
lines.push(`- MCP session files written: ${JSON.stringify(mcpEquivalence.jit.written) === JSON.stringify(mcpEquivalence.aot.written) ? "same" : "DIFFERS"}`);
lines.push(`- MCP tool list: ${mcpEquivalence.jit.tools === mcpEquivalence.aot.tools ? "same" : "DIFFERS"}`);
for (const name of Object.keys(mcpEquivalence.jit.results)) {
  lines.push(`- MCP \`${name}\` result: ${mcpEquivalence.jit.results[name] === mcpEquivalence.aot.results[name] ? "same" : "DIFFERS"}`);
}
lines.push(`- timed calls: ${timedMismatch.length === 0 ? "every timed call matched its variant's first run and the other variant" : timedMismatch.join("; ")}`);
console.log(lines.join("\n"));

if (existsSync(join(ROOT, "ares"))) throw new Error("a compiled executable appeared in the package root");
if (OUT) {
  writeFileSync(OUT, JSON.stringify({ platform: platform(), arch: arch(), cpus: cpus().length, kernel: release(), commit,
    version: pkg.version, bun: bunVersion, exeBytes, buildMs, runs: RUNS, warmup: WARMUP,
    check: { status: check.status, output: (check.stdout + check.stderr).split(ROOT).join("<ROOT>") },
    build: (build.stdout + build.stderr).split(ROOT).join("<ROOT>").split(stage).join("<STAGE>"),
    samples, mcp, equivalence, mcpEquivalence, familySame, timedMismatch, gate }, null, 2));
}


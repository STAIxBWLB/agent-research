import { applyEntry, EntryRefusal, HOSTS, planEntry, readEntryReceipt, resolveHostPaths, undoEntry, type EntryPlan, type EntryTarget, type RefusalCode } from "@staix/agent-hosts";
import { chmodSync, closeSync, existsSync, lstatSync, mkdirSync, openSync, realpathSync, unlinkSync } from "node:fs";
import { compiledBuild } from "./compiled.ts";
import { sessionCwd, sessionHome } from "./session.ts";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { assertWritable, plain, readBytesBounded, readTextBounded, sha256, writeAtomic } from "./study.ts";

export const SETUP_TARGETS = ["claude", "codex", "kimi", "pi", "qwen", "jcode", "agy"] as const;
type AgentSetupTarget = typeof SETUP_TARGETS[number];
export type SetupTarget = AgentSetupTarget | "console";
export type SetupMode = "dry-run" | "apply" | "undo";
export interface McpEntry { command: string; args: string[] }
export interface ConsoleManifest { api: 1; tool: "ares"; module: string; sha256: string }
export interface SetupAction { target: SetupTarget; file: string; entry: string; receipt: string; lock: string; change: "add" | "replace" | "unchanged" | "restore" | "remove" | "none" | "refused"; receiptChange: "add" | "replace" | "remove" | "none"; reason?: string; code?: RefusalCode }
export interface SetupReport { mode: SetupMode; applied: boolean; root: string; entry: McpEntry; actions: SetupAction[]; notes: string[]; console?: ConsoleManifest }
interface Receipt { v: 1; target: "console"; file: string; existed: boolean; keyExisted: boolean; priorPresent: boolean; prior?: unknown; installed: ConsoleManifest }
interface Plan { file: string; action: SetupAction; before: string | null; after: string | null; receiptBefore: string | null; receiptAfter: string | null }
const SETUP_CONFIG_BYTES = 4 * 1024 * 1024, SETUP_RECEIPT_BYTES = 8 * 1024 * 1024;
const OWN_ROOT = fileURLToPath(new URL("..", import.meta.url));
class SetupError extends Error {}
function fail(message: string, nextStep = "correct the config or restore its setup receipt, then rerun ares setup"): never { throw new SetupError(`setup: ${message}; ${nextStep}`); }
function failureReason(error: unknown): string {
  return error instanceof SetupError ? error.message : `setup: ${error instanceof Error ? error.message : "file operation failed"}; check file permissions and the setup receipt, then rerun ares setup`;
}
function setupLockRefusal(file: string): never {
  fail(`target is locked by another setup: ${file}`, `if no ares setup is running, remove ${file} and rerun ares setup`);
}
function absolute(value: string, label: string): string {
  if (!isAbsolute(value) || value.includes("\0")) fail(`${label} must be an absolute path`, label === "--root" ? "pass --root ABS for an existing agent-research release" : `set ${label} to an absolute path and rerun ares setup`);
  return resolve(value);
}
/** Links are always refused. Ownership checks protect mutable config/receipts; release reads may be administrator-owned. */
function guard(file: string, owned = true): void {
  const parts: string[] = []; for (let current = resolve(file); ; current = dirname(current)) { parts.unshift(current); if (current === dirname(current)) break; }
  for (const part of parts) {
    let info;
    try { info = lstatSync(part); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") continue; throw error; }
    if (info.isSymbolicLink()) fail("links are refused in config and receipt paths");
    if (part === resolve(file)) {
      if (!info.isFile()) fail("config or receipt is not a regular file");
      if (owned && info.uid !== process.getuid!()) fail("config or receipt is owned by another user");
    } else {
      if (!info.isDirectory()) fail("config or receipt parent is not a directory");
      if (owned && info.uid !== 0 && info.uid !== process.getuid!()) fail("config or receipt parent is owned by another user");
    }
  }
}
function read(file: string, max: number, owned = true): string | null {
  guard(file, owned);
  try { return readTextBounded(file, max, { noFollow: true, ...(owned ? { uid: process.getuid!() } : {}) }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
}
function write(file: string, value: string | null, max: number, privateFile = false): void {
  guard(file);
  if (value === null) { unlinkSync(file); return; }
  assertWritable(value, max, "setup output");
  let mode = 0o600;
  try { if (!privateFile) mode = lstatSync(file).mode & 0o777; } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  if (privateFile) privateDirectory(dirname(file), true);
  guard(file); writeAtomic(file, value, max, mode);
}
function record(value: unknown): Record<string, unknown> { if (!plain(value)) fail("config must contain an object"); return value; }
function manifest(file: string, source: string | null): Record<string, unknown> | undefined {
  if (source === null) return undefined;
  try { return record(JSON.parse(source)); }
  catch { fail(`invalid JSON; fix ${file} before applying setup`); }
}
function install(root: string): string {
  const requested = absolute(root, "--root");
  let location: string;
  try { location = realpathSync(requested); } catch { fail("install root is unreadable or missing", "pass --root ABS for an existing agent-research release"); }
  const source = read(join(location, "package.json"), 65_536, false);
  let pkg: unknown; try { pkg = source === null ? null : JSON.parse(source); } catch { fail("install root package.json is not valid JSON", "select or reinstall an intact agent-research release root"); }
  if (!plain(pkg) || pkg.name !== "@staix/agent-research" || typeof pkg.version !== "string") fail("--root is not an agent-research installation", "select a release root containing package.json and bin/ares.js");
  const bootstrap = join(location, "bin", "ares.js"); guard(bootstrap, false);
  try { if (!lstatSync(bootstrap).isFile()) throw new Error(); } catch { fail("install root has no regular bin/ares.js", "select or reinstall an intact agent-research release root"); }
  return location;
}
function receipt(source: string | null, file: string): Receipt | undefined {
  if (source === null) return undefined;
  let raw: unknown; try { raw = JSON.parse(source); } catch { fail("receipt must be valid JSON"); }
  const installed = plain(raw) ? raw.installed : undefined;
  if (!plain(raw) || raw.v !== 1 || raw.target !== "console" || raw.file !== file || typeof raw.existed !== "boolean" || typeof raw.keyExisted !== "boolean" || typeof raw.priorPresent !== "boolean"
    || !plain(installed) || installed.api !== 1 || installed.tool !== "ares" || typeof installed.module !== "string" || !isAbsolute(installed.module)
    || typeof installed.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(installed.sha256)
    || (raw.priorPresent && !Object.hasOwn(raw, "prior")) || (raw.priorToml !== undefined && typeof raw.priorToml !== "string")) fail("unsupported, malformed or foreign setup receipt");
  return raw as unknown as Receipt;
}
function plan(file: string, receiptPath: string, mode: SetupMode, desired?: ConsoleManifest, ownsLock = false): Plan {
  const action: SetupAction = { target: "console", file, entry: "console plugin manifest", receipt: receiptPath, lock: `${file}.ares-setup.lock`, change: "none", receiptChange: "none" };
  privateDirectory(dirname(file));
  guard(action.lock);
  if (!ownsLock && existsSync(action.lock)) setupLockRefusal(action.lock);
  const before = read(file, SETUP_CONFIG_BYTES), receiptBefore = read(receiptPath, SETUP_RECEIPT_BYTES), prior = receipt(receiptBefore, file), current = manifest(file, before);
  const result: Plan = { file, action, before, after: before, receiptBefore, receiptAfter: receiptBefore };
  if (mode === "undo") {
    if (!prior) return result;
    if (!isDeepStrictEqual(current, prior.installed)) fail("ares entry changed since apply; keep the user edit and reconcile the receipt manually before undo");
    result.after = prior.existed || prior.priorPresent ? JSON.stringify(prior.prior ?? {}, null, 2) + "\n" : null;
    result.receiptAfter = null;
    action.change = prior.priorPresent ? "restore" : "remove";
    action.receiptChange = "remove";
    return result;
  }
  if (!desired) fail("missing console manifest");
  if (isDeepStrictEqual(current, desired) && !privateModesNeeded(file)) { action.change = "unchanged"; return result; }
  const original = prior?.priorPresent ? prior.prior : undefined;
  if (prior && !isDeepStrictEqual(current, prior.installed) && !isDeepStrictEqual(current, original)) fail("ares entry changed since apply; reconcile it before replacing the installed root");
  result.after = JSON.stringify(desired, null, 2) + "\n";
  const saved: Receipt = prior ?? { v: 1, target: "console", file, existed: before !== null, keyExisted: Object.hasOwn(current ?? {}, ""), priorPresent: current !== undefined,
    ...(current === undefined ? {} : { prior: current }), installed: desired };
  result.receiptAfter = JSON.stringify({ ...saved, installed: desired }, null, 2) + "\n";
  assertWritable(result.receiptAfter, SETUP_RECEIPT_BYTES, "setup receipt");
  assertWritable(result.after, SETUP_CONFIG_BYTES, "console manifest");
  action.change = current === undefined ? "add" : "replace";
  action.receiptChange = receiptBefore === null ? "add" : "replace";
  return result;
}
/** Per-config, not per-family, so two family homes cannot race on the same client file. */
function acquireSetupLock(file: string): () => void {
  guard(file); mkdirSync(dirname(file), { recursive: true, mode: 0o700 }); guard(file);
  let fd: number;
  try { fd = openSync(file, "wx", 0o600); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "EEXIST") setupLockRefusal(file); throw error; }
  return () => { try { closeSync(fd); } finally { unlinkSync(file); } };
}
function refuseAction(action: SetupAction, error: unknown): void {
  action.change = "refused";
  if (!(error instanceof EntryRefusal)) {
    action.reason = failureReason(error);
    return;
  }
  action.code = error.code;
  // agent-hosts 0.6.0 uses the same invalid-receipt code for caller and suite receipts.
  const hint = error.code === "suite-managed" || error.code === "relative-override" ? ""
    : error.code === "invalid-receipt" && error.reason.includes("cannot read the suite receipt")
      ? "; repair or restore the suite receipt (asuite sync if asuite owns it), then rerun ares setup"
      : "; correct the config or restore its setup receipt, then rerun ares setup";
  action.reason = `setup: ${error.reason}${hint}`;
}

interface HostSetup {
  action: SetupAction;
  selection: EntryTarget & { receiptDir: string };
  preview?: EntryPlan;
}

function inspectHost(item: HostSetup, mode: SetupMode, desired: McpEntry, ownsLock = false): boolean {
  const { action, selection } = item;
  const refusal = selection.paths.refusals.find(row => row.host === selection.host);
  if (refusal) throw new EntryRefusal(refusal.code, refusal.reason, { file: refusal.file });
  guard(action.lock);
  if (!ownsLock && existsSync(action.lock)) setupLockRefusal(action.lock);
  guard(action.file);
  guard(action.receipt);
  const legacyPath = join(selection.receiptDir, `${selection.host}-${sha256(action.file).slice(0, 16)}.json`);
  guard(legacyPath);
  const saved = readEntryReceipt(selection);
  if (mode === "undo") {
    if (saved) action.receipt = saved.receipt;
    action.receiptChange = saved ? "remove" : "none";
    return saved !== undefined;
  }
  const preview = planEntry({ ...selection, entry: { ...desired } });
  if (preview.change === "refused") throw new EntryRefusal(preview.code, preview.reason, { file: preview.file });
  item.preview = preview;
  action.change = preview.change;
  if (saved && !saved.legacy) action.receipt = saved.receipt;
  action.receiptChange = "none";
  if (preview.change !== "unchanged" || saved?.legacy || saved?.pending) {
    action.receiptChange = saved ? "replace" : "add";
  }
  return action.receiptChange !== "none";
}

function setupEntry(requestedRoot?: string): Pick<SetupReport, "root" | "entry"> {
  if (requestedRoot === undefined && compiledBuild()) {
    return { root: dirname(process.execPath), entry: { command: process.execPath, args: ["mcp"] } };
  }
  const root = install(requestedRoot ?? OWN_ROOT);
  return { root, entry: { command: "bun", args: ["--smol", join(root, "bin", "ares.js"), "mcp"] } };
}

/** Agent setup only. Console dispatch is deliberately separate for the plugin integration. */
export function runSetup(target: string, mode: SetupMode, options: { env: NodeJS.ProcessEnv; cwd?: string; root?: string }): SetupReport {
  if (target === "console") return consoleManifest(mode, options.env, options.root, options.root !== undefined);
  if (target !== "all" && !(SETUP_TARGETS as readonly string[]).includes(target)) fail("unknown target", `use ${SETUP_TARGETS.join("|")}|all|console`);
  if (!["dry-run", "apply", "undo"].includes(mode)) fail("unsupported setup mode", "choose dry-run, apply or undo and rerun ares setup");
  const env = options.env, { root, entry: desired } = setupEntry(options.root);
  const home = absolute(sessionHome(env), "HOME");
  const family = absolute(env.AGENTHUB_HOME?.trim() || join(home, ".agenthub"), "AGENTHUB_HOME");
  const receiptDir = join(family, "research", "setup");
  const targets = target === "all" ? SETUP_TARGETS.filter(name => name !== "agy") : [target as AgentSetupTarget];
  const paths = resolveHostPaths({ env, home, hosts: targets,
    ...(target === "agy" ? { scopes: ["project"], workspaceRoot: absolute(options.cwd ?? sessionCwd(), "cwd") } : {}) });
  const suitePackages = paths.suiteReceipts && join(dirname(paths.suiteReceipts), "pkgs", "ares");
  const suiteInstall = suitePackages !== undefined && (root.startsWith(suitePackages + sep)
    || (compiledBuild() && realpathSync(process.execPath).startsWith(suitePackages + sep)));
  const report: SetupReport = { mode, applied: false, root, entry: desired, actions: [], notes: target === "all" ? ["all covers user-level clients; run ares setup agy from its workspace separately"] : [] };
  const items = targets.map(host => {
    const format = HOSTS[host].format;
    const entry = `${format.kind === "toml" ? format.table.join(".") : format.key}.ares`;
    const file = paths.paths[host]?.[0] ?? "";
    // The package exposes receipt paths after a receipt exists. Use its documented filename for preview.
    const receiptPath = file ? join(receiptDir, `entry-${sha256(JSON.stringify([file, "ares"]))}.json`) : "";
    const action: SetupAction = { target: host, file, entry, receipt: receiptPath, lock: file ? `${file}.ares-setup.lock` : "", change: "none", receiptChange: "none" };
    const item: HostSetup = { action, selection: { host, paths, name: "ares", receiptDir } };
    try {
      if (suiteInstall && mode !== "undo") {
        const nextStep = host === "agy" ? "run asuite sync --hosts agy --workspace . from the workspace" : "run asuite sync";
        throw new EntryRefusal("suite-managed", `${file}: ares is running from an asuite install, so asuite owns this entry; ${nextStep}`, { file });
      }
      inspectHost(item, mode, desired);
    }
    catch (error) { refuseAction(action, error); }
    report.actions.push(action);
    return item;
  });
  if (mode === "dry-run" || report.actions.some(action => action.change === "refused")) return report;
  for (const item of items) {
    const { action, selection } = item;
    if (action.receiptChange === "none") continue;
    let release: (() => void) | undefined;
    try {
      release = acquireSetupLock(action.lock);
      if (!inspectHost(item, mode, desired, true)) continue;
      const result = mode === "undo" ? undoEntry(selection) : applyEntry(item.preview!, { receiptDir, env });
      if (result.code !== "no-receipt") report.applied = true;
      if (result.legacy) {
        const retired = mode === "undo" ? result.receipt : result.supersedes;
        if (retired) { guard(retired); unlinkSync(retired); }
      }
      action.receipt = result.receipt;
      action.change = result.change === "restored" ? "restore" : result.change === "removed" ? "remove"
        : mode === "undo" ? "none" : result.change;
      if (result.code === "no-receipt") action.receiptChange = "none";
    } catch (error) { refuseAction(action, error); break; }
    finally { release?.(); }
  }
  return report;
}
function executePlans(plans: Plan[], mode: SetupMode, desired: ConsoleManifest | undefined, report: SetupReport): SetupReport {
  if (mode === "dry-run" || report.actions.some(action => action.change === "refused")) return report;
  for (let item of plans) {
    if (["none", "unchanged"].includes(item.action.change)) continue;
    let release: (() => void) | undefined;
    try {
      release = acquireSetupLock(item.action.lock);
      const fresh = plan(item.file, item.action.receipt, mode, desired, true);
      Object.assign(item.action, fresh.action); item = { ...fresh, action: item.action };
      if (["none", "unchanged"].includes(item.action.change)) continue;
      if (read(item.file, SETUP_CONFIG_BYTES) !== item.before || read(item.action.receipt, SETUP_RECEIPT_BYTES) !== item.receiptBefore) fail("config or receipt changed during setup; rerun preview before applying");
      // Receipt is durable before apply changes client config. Undo keeps the receipt until restoration succeeds.
      if (mode === "apply") write(item.action.receipt, item.receiptAfter, SETUP_RECEIPT_BYTES);
      try {
        if (read(item.file, SETUP_CONFIG_BYTES) !== item.before) fail("client config changed after receipt creation; rerun preview before applying");
        write(item.file, item.after, SETUP_CONFIG_BYTES, true);
      }
      catch (error) { if (mode === "apply" && read(item.action.receipt, SETUP_RECEIPT_BYTES) === item.receiptAfter) write(item.action.receipt, item.receiptBefore, SETUP_RECEIPT_BYTES); throw error; }
      if (mode === "undo") write(item.action.receipt, null, SETUP_RECEIPT_BYTES);
      report.applied = true;
    } catch (error) { item.action.change = "refused"; item.action.reason = failureReason(error); break; }
    finally { release?.(); }
  }
  return report;
}

/** The manifest directory must satisfy agent-console's private user-owned registration boundary. */
function privateDirectory(dir: string, apply = false): void {
  let info;
  try { info = lstatSync(dir); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
  if (!info.isDirectory() || info.isSymbolicLink()) fail("console plugin directory must be a real directory");
  if (info.uid !== process.getuid!()) fail("console plugin directory is owned by another user");
  if (apply) chmodSync(dir, 0o700);
}
function privateModesNeeded(file: string): boolean {
  try { if ((lstatSync(dirname(file)).mode & 0o777) !== 0o700) return true; } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  try { return (lstatSync(file).mode & 0o777) !== 0o600; } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; return false; }
}
/** Console registration is separate from agent-client `all`; no instruction blocks or other manifests are touched. */
export function consoleManifest(mode: SetupMode, env: NodeJS.ProcessEnv, requestedRoot?: string, versioned = false): SetupReport {
  if (!["dry-run", "apply", "undo"].includes(mode)) fail("unsupported setup mode", "choose dry-run, apply or undo and rerun ares setup");
  if (requestedRoot === undefined && compiledBuild() && mode !== "undo") {
    fail("agent-console must import plugin.ts from disk", "run ares setup console --apply --root ABS for an npm install or let asuite register it");
  }
  const { root, entry: mcp } = setupEntry(requestedRoot);
  const module = join(root, "src", "ui", "plugin.ts");
  let desired: ConsoleManifest | undefined;
  if (mode !== "undo") {
    guard(module, false);
    let bytes: Buffer;
    try { bytes = readBytesBounded(module, SETUP_CONFIG_BYTES, { noFollow: true }); }
    catch { fail("console plugin module is missing, unreadable or over 4 MiB", "select an intact release containing src/ui/plugin.ts and rerun ares setup console"); }
    desired = { api: 1, tool: "ares", module, sha256: sha256(bytes) };
  }
  const version = versioned ? record(JSON.parse(read(join(root, "package.json"), 65_536, false)!)).version : undefined;
  if (versioned && (typeof version !== "string" || version.length > 64 || !/^\d{1,9}\.\d{1,9}\.\d{1,9}(?:[-+][0-9A-Za-z.+-]{1,40})?$/.test(version))) fail("release version cannot name a console registration", "use an agent-research root with a semantic package version: three 1..9-digit parts, optional -/+ suffix of 1..40 characters from 0-9A-Za-z.+-, and at most 64 characters total");
  const family = absolute(env.AGENTHUB_HOME?.trim() || join(absolute(sessionHome(env), "HOME"), ".agenthub"), "AGENTHUB_HOME");
  const file = join(family, "console", "plugins", versioned ? `ares@${version}.json` : "ares.json");
  const receiptPath = join(family, "research", "setup", `console-${sha256(file).slice(0, 16)}.json`);
  const report: SetupReport = { mode, applied: false, root, entry: mcp, ...(mode === "undo" ? {} : { console: desired }), actions: [], notes: ["Registers only the ares console plugin; restart the console to load changed code."] };
  let item: Plan;
  try { item = plan(file, receiptPath, mode, desired); }
  catch (error) { report.actions.push({ target: "console", file, entry: "console plugin manifest", receipt: receiptPath, lock: `${file}.ares-setup.lock`, change: "refused", receiptChange: "none", reason: failureReason(error) }); return report; }
  report.actions.push(item.action); return executePlans([item], mode, desired, report);
}

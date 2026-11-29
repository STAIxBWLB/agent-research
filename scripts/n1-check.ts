// Usage: bun scripts/n1-check.ts [--version X.Y.Z]
// Network job (CI "n1"): resolves N-1 from npm, installs it into a private temp prefix and checks CLI, MCP and
// study/ledger compatibility against this checkout. `bun run check` never runs it.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { readBytesBounded, readTextBounded, STUDY_BYTES, writeAtomic } from "../src/study.ts";
import { CARD_BYTES, cardPath, passageHash, validateCard } from "../src/lit/cards.ts";
import { candidatesPath, saveCandidates } from "../src/lit/candidates.ts";
import { compareManifests, resolveN1, studyFormatCheck, type ManifestLike } from "./n1-lib.ts";

const OUTPUT_BYTES = 4 * 1024 * 1024, LEDGER_BYTES = 16 * 1024 * 1024, PACKAGE = "@staix/agent-research";
const root = resolve(import.meta.dir, "..");

/** A child that cannot start: name the command and how to make it available. */
export function spawnFailure(command: string, error: Error): Error {
  const missing = (error as NodeJS.ErrnoException).code === "ENOENT" || /not found/i.test(error.message);
  return new Error(missing
    ? `n1: ${command} could not be started (${error.message}); install ${command} or add it to PATH, then rerun bun scripts/n1-check.ts`
    : `n1: ${command} failed to start (${error.message}); check PATH and permissions for ${command}, then rerun bun scripts/n1-check.ts`);
}
interface Result { code: number; stdout: string; stderr: string }
/** Bounded child process; output beyond the bound kills the child. */
function run(command: string, args: string[], cwd: string, timeout = 120_000): Promise<Result> {
  return new Promise((accept, reject) => {
    let proc: ReturnType<typeof spawn>;
    try { proc = spawn(command, args, { cwd, env: { ...process.env, NO_COLOR: "1" }, stdio: ["ignore", "pipe", "pipe"] }); }
    catch (error) { reject(spawnFailure(command, error instanceof Error ? error : new Error(String(error)))); return; }
    const out: Buffer[] = [], err: Buffer[] = [];
    let bytes = 0, failure: Error | undefined;
    const take = (sink: Buffer[]) => (chunk: Buffer) => { bytes += chunk.length; if (bytes > OUTPUT_BYTES) { failure ??= new Error(`n1: ${command} output exceeded ${OUTPUT_BYTES} bytes; the child printed far more than a manifest or study command should, check that ${command} is the expected tool and rerun bun scripts/n1-check.ts`); proc.kill("SIGKILL"); } else sink.push(chunk); };
    proc.stdout!.on("data", take(out)); proc.stderr!.on("data", take(err));
    const timer = setTimeout(() => { failure ??= new Error(`n1: ${command} timed out after ${timeout} ms; check npm registry access or a hung child and rerun bun scripts/n1-check.ts`); proc.kill("SIGKILL"); }, timeout);
    proc.on("error", error => { clearTimeout(timer); reject(spawnFailure(command, error)); });
    proc.on("close", code => { clearTimeout(timer); if (failure) reject(failure); else accept({ code: code ?? 1, stdout: Buffer.concat(out).toString("utf8"), stderr: Buffer.concat(err).toString("utf8") }); });
  });
}
const NETWORK = "check npm registry access and rerun bun scripts/n1-check.ts";
/** Next steps per child: only npm points at the registry; local N-1 and checkout commands name their own fix. */
export const STEPS = {
  npm: NETWORK,
  n1: "the installed N-1 package failed; check the install and rerun bun scripts/n1-check.ts",
  checkout: "fix the checkout command so it reads N-1 studies (or writes v2) and rerun bun scripts/n1-check.ts",
} as const;
export function json<T>(result: Result, what: string, step: string): T {
  if (result.code !== 0) throw new Error(`n1: ${what} exited ${result.code}: ${result.stderr.trim().slice(0, 500)}; ${step}`);
  try { return JSON.parse(result.stdout) as T; } catch { throw new Error(`n1: ${what} printed invalid JSON; ${step}`); }
}
const fail = (message: string): never => { throw new Error(`n1: ${message}`); };
/** Only `--version X.Y.Z` is accepted; anything else is refused. */
export { run };
export function parseArgs(args: readonly string[]): { version?: string } {
  if (args.length === 0) return {};
  if (args.length === 2 && args[0] === "--version" && /^\d+\.\d+\.\d+$/.test(args[1]!)) return { version: args[1]! };
  return fail("usage: bun scripts/n1-check.ts [--version X.Y.Z]; remove unknown arguments and pass --version with a stable version");
}

export interface LegacyProtocolIdentity { protocolHash: string; designBinding: string; gate: { gate: string; state: string; current?: string; decided?: unknown } }
export type N1Runner = (command: string, args: string[], cwd: string, timeout?: number) => Promise<Result>;
/** Installed N-1 creates the no-input protocol and approval; checkout only reads those exact bytes. */
export async function checkN1Protocol(oldRoot: string, checkoutRoot: string, study: string, cwd: string, runner: N1Runner = run): Promise<LegacyProtocolIdentity> {
  const script = (sourceRoot: string, create: boolean) => `
    const base = ${JSON.stringify(sourceRoot)}, dir = ${JSON.stringify(study)};
    const ops = await import(base + "/src/commands.ts");
    const protocol = await import(base + "/src/exp/protocol.ts");
    ${create ? `
    const {mkdirSync} = await import("node:fs");
    const {join} = await import("node:path");
    const {writeAtomic} = await import(base + "/src/study.ts");
    mkdirSync(join(dir,"task","evaluator"),{recursive:true});
    writeAtomic(join(dir,"task","task.md"),"Synthetic published N-1 task",65536);
    writeAtomic(join(dir,"task","evaluator","run"),"Synthetic published N-1 evaluator, never executed",65536);
    const image = "fixture@sha256:" + "a".repeat(64), ctx = {actor:{kind:"person"}};
    await ops.protocol(dir,{v:1,method:"synthetic published N-1 protocol",candidate:{image,command:["candidate"]},evaluator:{image,command:["evaluate"]},metrics:[{name:"score",unit:"points",direction:"max"}],seeds:[1],limits:{cpus:1,memoryMb:64,pidsLimit:32,wallSeconds:60,gpus:0},network:"none",budget:{maxAttempts:3,maxWallHours:1,maxGpuHours:0}},ctx);
    await ops.gateDecide(dir,"design","approve",undefined,ctx);
    ` : ""}
    console.log(JSON.stringify({protocolHash:protocol.protocolHash(protocol.readProtocol(dir)),designBinding:protocol.designBinding(dir),gate:ops.gateList(dir).find(gate=>gate.gate==="design")}));
  `;
  const parsed = (result: Result, label: string, step: string): LegacyProtocolIdentity => {
    const value = json<LegacyProtocolIdentity>(result, label, step);
    if (!value || !/^[a-f0-9]{64}$/.test(value.protocolHash) || !/^[a-f0-9]{64}$/.test(value.designBinding) || value.gate?.gate !== "design" || value.gate.state !== "approved" || value.gate.current !== value.designBinding) fail(`${label} did not report a valid approved no-input design identity; ${step}`);
    return value;
  };
  const beforeIdentity = parsed(await runner("bun", ["-e", script(oldRoot, true)], cwd), "N-1 protocol creation", STEPS.n1);
  const files = [["study.json", STUDY_BYTES], ["ledger.jsonl", LEDGER_BYTES], ["design/protocol.json", 65_536], ["task/task.md", 65_536], ["task/evaluator/run", 65_536]] as const;
  const before = files.map(([name, bound]) => readBytesBounded(join(study, name), bound));
  const afterIdentity = parsed(await runner("bun", ["-e", script(checkoutRoot, false)], cwd), "checkout N-1 protocol read", STEPS.checkout);
  if (JSON.stringify(afterIdentity) !== JSON.stringify(beforeIdentity)) fail(`checkout changed the published N-1 no-input protocol hash, design binding or approved gate; ${STEPS.checkout}`);
  if (files.some(([name, bound], index) => !before[index]!.equals(readBytesBounded(join(study, name), bound)))) fail(`checkout rewrote a published N-1 no-input protocol, task, study or ledger during reads; ${STEPS.checkout}`);
  return afterIdentity;
}

/** #66 T5 (AC6): a synthetic harness round v1 with a gate decision. Fixture hashes only; nothing is executed. */
export function harnessRoundFixture(): Record<string, unknown> {
  const hash = (c: string) => c.repeat(64);
  return { v: 1, id: "round-one", task: { id: "synthetic-task", inputSha256: hash("c") }, baseline: { guidanceSha256: hash("a") }, candidates: [{ id: "candidate", guidanceSha256: hash("b"), category: "procedure" }],
    hypothesis: { deficiency: "Synthetic omission", predictedChange: "Synthetic named check" }, experience: [], authoring: "uncontrolled-authoring" };
}
type Cli = (...args: string[]) => Promise<Result>;
interface HarnessView { rounds: { definition: { id: string }; binding: string }[] }
interface Gate { gate: string; state: string; current?: string }
/** One study per writer: the other version reads status, gate list and harness show, bindings agree and bytes stay unchanged. */
export async function checkN1Harness(old: Cli, next: Cli, work: string): Promise<void> {
  const file = join(work, "harness-round.json");
  writeFileSync(file, JSON.stringify(harnessRoundFixture()));
  for (const [writerName, writer, readerName, reader, step] of [["checkout", next, "N-1", old, STEPS.n1], ["N-1", old, "checkout", next, STEPS.checkout]] as const) {
    const study = join(work, `harness-${writerName === "N-1" ? "n1" : "checkout"}`), writeStep = writerName === "N-1" ? STEPS.n1 : STEPS.checkout;
    json(await writer("init", study, "--question", "synthetic harness n1 study", "--mode", "experiment", "--json"), `${writerName} init harness study`, writeStep);
    json(await writer("harness", "set", study, "--file", file, "--json"), `${writerName} harness set`, writeStep);
    json(await writer("gate", "approve", study, "harness:round-one", "--json"), `${writerName} harness gate approve`, writeStep);
    const written = json<HarnessView>(await writer("harness", "show", study, "--json"), `${writerName} harness show`, writeStep);
    const files = ["study.json", "ledger.jsonl", "design/harness.json"].map(name => [name, readBytesBounded(join(study, name), LEDGER_BYTES)] as const);
    json(await reader("status", study, "--json"), `${readerName} status on a ${writerName} harness study`, step);
    const gates = json<Gate[]>(await reader("gate", "list", study, "--json"), `${readerName} gate list on a ${writerName} harness study`, step);
    const shown = json<HarnessView>(await reader("harness", "show", study, "--json"), `${readerName} harness show on a ${writerName} harness study`, step);
    const round = shown.rounds?.find(r => r.definition?.id === "round-one"), gate = Array.isArray(gates) ? gates.find(g => g.gate === "harness:round-one") : undefined;
    const binding = written.rounds?.[0]?.binding;
    // A missing binding on every side must not compare equal as undefined.
    if (typeof binding !== "string" || !/^[a-f0-9]{64}$/.test(binding)) fail(`${writerName} harness show reported no 64-hex round binding; ${writeStep}`);
    if (!round || round.binding !== binding) fail(`${readerName} harness show did not return the ${writerName} round with the same binding; ${step}`);
    if (gate?.state !== "approved" || gate.current !== binding) fail(`${readerName} gate list did not report the ${writerName} harness gate approved at the round binding; ${step}`);
    for (const [name, bytes] of files) if (!bytes.equals(readBytesBounded(join(study, name), LEDGER_BYTES))) fail(`${readerName} rewrote ${name} of a ${writerName} harness study during reads; ${step}`);
  }
}

async function main(): Promise<void> {
  const pinned = parseArgs(process.argv.slice(2)).version;
  const current = (JSON.parse(readTextBounded(join(root, "package.json"), 65_536)) as { version: string }).version;
  let n1: string;
  if (pinned !== undefined) n1 = pinned;
  else {
    const published = json<unknown>(await run("npm", ["view", PACKAGE, "versions", "--json"], root), "npm view", STEPS.npm);
    if (!Array.isArray(published) || !published.every(v => typeof v === "string")) fail(`npm view ${PACKAGE} versions did not return a list of version strings; ${NETWORK}`);
    const resolved = resolveN1(current, published as string[]);
    if (resolved === undefined) {
      const core = /^(\d+)\.(\d+)/.exec(current)!;
      console.log(`n1: skipped; no published previous minor line below ${core[1]}.${core[2]}`);
      return;
    }
    n1 = resolved;
  }
  console.log(`n1: checkout ${current}, N-1 ${PACKAGE}@${n1}`);

  const work = mkdtempSync(join(tmpdir(), "ares-n1-"));
  try {
    const prefix = join(work, "prefix");
    const installed = await run("npm", ["install", "--prefix", prefix, "--ignore-scripts", "--no-audit", "--no-fund", `${PACKAGE}@${n1}`], work, 300_000);
    if (installed.code !== 0) fail(`npm install ${PACKAGE}@${n1} failed: ${installed.stderr.trim().slice(0, 500)}; ${NETWORK}`);
    const old = (...args: string[]) => run("bun", [join(prefix, "node_modules", PACKAGE, "bin", "ares.js"), ...args], work);
    const next = (...args: string[]) => run("bun", [join(root, "bin", "ares.js"), ...args], work);

    // CLI and MCP surface.
    const oldManifest = json<ManifestLike & { version: string; formats?: { study?: unknown } }>(await old("manifest", "--json"), "N-1 manifest", STEPS.n1);
    if (oldManifest.version !== n1) fail(`installed manifest reports ${oldManifest.version}, expected ${n1}; clear the npm cache, ${NETWORK}`);
    const nextManifest = json<ManifestLike & { formats?: { study?: unknown } }>(await next("manifest", "--json"), "checkout manifest", STEPS.checkout);
    const breaks = compareManifests(oldManifest, nextManifest);
    for (const line of breaks) console.error(line);
    if (breaks.length) fail(`${breaks.length} CLI/MCP break(s) against ${n1}; restore each listed N-1 command, usage or tool (readOnly included) and rerun bun scripts/n1-check.ts`);
    console.log(`n1: CLI ${oldManifest.commands.length} commands and MCP ${oldManifest.mcp.tools.length} tools kept`);

    // Formats: an N-1-written study and ledger are read by the checkout without rewriting bytes.
    for (const mode of ["survey", "experiment"]) {
      const study = join(work, `n1-${mode}`);
      json(await old("init", study, "--question", "synthetic n1 study", "--mode", mode, "--json"), `N-1 init ${mode}`, STEPS.n1);
      const before = { study: readBytesBounded(join(study, "study.json"), STUDY_BYTES), ledger: readBytesBounded(join(study, "ledger.jsonl"), LEDGER_BYTES) };
      const reads = [["status", study, "--json"], ["gate", "list", study, "--json"], ["autonomy", "show", study, "--json"], ...(mode === "experiment" ? [["attempt", "list", study, "--json"]] : [["lit", "list", study, "--json"]])];
      for (const args of reads) json(await next(...args), `checkout ${args.slice(0, 2).join(" ")} on N-1 ${mode} study`, STEPS.checkout);
      if (!before.study.equals(readBytesBounded(join(study, "study.json"), STUDY_BYTES)) || !before.ledger.equals(readBytesBounded(join(study, "ledger.jsonl"), LEDGER_BYTES))) fail(`checkout rewrote an N-1 ${mode} study or ledger during reads; status, gate list, autonomy show and lit/attempt list must stay read-only on N-1 studies, fix the reader and rerun bun scripts/n1-check.ts`);
    }
    await checkN1Protocol(join(prefix, "node_modules", PACKAGE), root, join(work, "n1-experiment"), work);
    console.log("n1: published N-1 no-input protocol hash, design binding and approved gate survive checkout reads without rewriting bytes");
    console.log("n1: checkout reads N-1 survey and experiment studies and ledgers without rewriting bytes");

    // Formats: a checkout-written study at its newest version. N-1 refuses it unchanged when it lacks that version, else reads it unchanged.
    const format = studyFormatCheck(oldManifest, nextManifest), latest = join(work, "checkout-latest");
    json(await next("init", latest, "--question", "synthetic latest study", "--autonomy", "copilot", "--json"), "checkout init latest study", STEPS.checkout);
    const latestBytes = readBytesBounded(join(latest, "study.json"), STUDY_BYTES);
    if ((JSON.parse(latestBytes.toString("utf8")) as { v: unknown }).v !== format.version) fail(`checkout init --autonomy copilot did not write study v${format.version}; copilot policy must write the newest study format the manifest advertises, fix init or src/manifest.ts and rerun bun scripts/n1-check.ts`);
    const read = await old("status", latest, "--json");
    if (format.expect === "refuse") {
      if (read.code === 0 || !/unsupported schema version/.test(read.stderr + read.stdout)) fail(`N-1 did not refuse a study v${format.version} it does not support with its unsupported-version error (exit ${read.code}); N-1 must keep refusing it, so check that the checkout writes the advertised study version and rerun bun scripts/n1-check.ts`);
    } else if (read.code !== 0) fail(`N-1 advertises study v${format.version} but failed to read a checkout study (exit ${read.code}); the checkout must write studies N-1 can read, fix the study writer and rerun bun scripts/n1-check.ts`);
    if (!latestBytes.equals(readBytesBounded(join(latest, "study.json"), STUDY_BYTES))) fail(`N-1 changed study v${format.version} bytes while ${format.expect === "refuse" ? "refusing" : "reading"}; N-1 status must stay read-only, so investigate the N-1 reader and rerun bun scripts/n1-check.ts`);
    console.log(format.expect === "refuse" ? `n1: N-1 refuses checkout study v${format.version} with its unsupported-version error, bytes unchanged` : `n1: N-1 reads checkout study v${format.version} without rewriting bytes`);
    // #205: a study whose extraction card carries passages stays readable by N-1 status and lit list, bytes unchanged.
    if (format.expect === "read") {
      const quote = "Synthetic n1 passage text for a card.", id = "doi:10.0000/synthetic-n1";
      // A real candidate record and its card at the address the checkout writer derives, written by the checkout's own helpers.
      saveCandidates(latest, [{ id, title: "Synthetic n1 reference", authors: ["Synthetic Author"], year: 2026, doi: "10.0000/synthetic-n1", sources: ["fixture"], addedAt: "2030-01-01T00:00:00Z", status: "included", citekey: "synthetic2026" }]);
      const card = cardPath(latest, id), text = JSON.stringify({ id, ...validateCard({ summary: "Synthetic summary.", passages: [{ id: "p-one", quote, sha256: passageHash(quote) }] }) }, null, 2) + "\n";
      writeAtomic(card, text, CARD_BYTES);
      const cardBytes = readBytesBounded(card, CARD_BYTES), candidatesBytes = readBytesBounded(candidatesPath(latest), LEDGER_BYTES);
      json(await old("status", latest, "--json"), "N-1 status on a checkout study with card passages", STEPS.n1);
      const listed = json<{ candidates: { id: string }[] }>(await old("lit", "list", latest, "--json"), "N-1 lit list on a checkout study with card passages", STEPS.n1);
      if (!listed.candidates.some(row => row.id === id)) fail(`N-1 lit list did not list the candidate whose card has passages; ${STEPS.n1}`);
      if (!cardBytes.equals(readBytesBounded(card, CARD_BYTES)) || !candidatesBytes.equals(readBytesBounded(candidatesPath(latest), LEDGER_BYTES)) || !latestBytes.equals(readBytesBounded(join(latest, "study.json"), STUDY_BYTES))) fail(`N-1 rewrote a checkout study or card with passages during reads; status and lit list must stay read-only, investigate the N-1 reader and rerun bun scripts/n1-check.ts`);
      console.log("n1: N-1 status and lit list read a checkout study whose card has passages, bytes unchanged");
    }
    await checkN1Harness(old, next, work);
    console.log("n1: N-1 reads a checkout harness round (status, gate list, harness show) and the checkout reads an N-1 round, bytes unchanged");
    console.log("n1: ok");
  } finally { rmSync(work, { recursive: true, force: true }); }
}

if (import.meta.main) {
  try { await main(); }
  catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; }
}

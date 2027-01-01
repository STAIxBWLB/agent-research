import { resolve } from "node:path";
import type { McpSocketOptions } from "./mcp.ts";
import { GpuLeaseError } from "./exp/executor.ts";
import { paperDocument } from "./paper/document.ts";
import { version } from "../package.json";
import { findCommand, helpUsage, type CommandSpec } from "./commands-table.ts";
import { fillMessage, colorFor, outputAscii, renderError, renderHelp, renderResult, streamWidth, usageHint, type OutputContext, type OutputOptions } from "./cli-output.ts";
import * as ops from "./commands.ts";
import { validateCalibrationOptions, type CalibrationOptions } from "./exp/calibrate.ts";
import { createHttp, type Http } from "./http.ts";
import { PLAYBOOK } from "./playbook.ts";
import { validateExecutionReference } from "./provenance.ts";
import { detectActor, openStudy, OptionValueError, readTextBounded, releaseStudyLocksForExit } from "./study.ts";

const INPUT_BYTES = 65_536;
export interface Io extends ops.ExperimentRuntime { readStdin?: () => Promise<string>; writeStderr?: (line: string) => void; http?: Http; signal?: AbortSignal }

class UsageError extends Error {}

interface CliOutput {
  options: OutputOptions;
  context?: OutputContext;
  spec?: CommandSpec;
  tty?: boolean;
  columns?: number;
}

export function parse(spec: CommandSpec, args: string[], output: OutputOptions = {}): { flags: Record<string, string | true>; positional: string[] } {
  const flags: Record<string, string | true> = {}, positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    const word = arg.startsWith("--color=") ? "--color" : arg;
    if (word === "--ascii" || word === "--color") {
      if (word in flags) throw new UsageError(`${spec.name}: repeated option ${word}`);
      if (word === "--ascii") {
        flags[word] = output.ascii = true;
      } else {
        const value = arg === word ? args[++i] : arg.slice("--color=".length);
        if (value === undefined || value.startsWith("--")) throw new UsageError("--color: expected auto, always or never");
        flags[word] = output.color = value;
      }
      continue;
    }
    if (word === "-" || !word.startsWith("-")) { positional.push(word); continue; }
    const kind = spec.options[word];
    if (!kind || word in flags) throw new UsageError(`${spec.name}: unknown or repeated option ${word}; use ares --help and pass each supported option once`);
    if (kind === "triple") {
      const values = args.slice(i + 1, i + 4);
      if (values.length !== 3 || values.some(value => value.startsWith("--"))) throw new UsageError(`${word}: pass PROJECT ATTEMPT PROTOCOL_HASH`);
      flags[word] = JSON.stringify(values);
      i += 3;
    } else if (kind === "value") {
      const value = args[++i];
      if (value === undefined || (value.startsWith("--") && value !== "-")) throw new UsageError(`${spec.name}: ${word} needs a value; use ares --help for its accepted values`);
      flags[word] = value;
    } else {
      flags[word] = true;
      if (word === "--json") output.json = true;
    }
  }
  return { flags, positional };
}
function count(spec: CommandSpec, positional: string[], min: number, max = min): void {
  if (positional.length < min || positional.length > max) throw new UsageError(`usage: ares ${spec.usage}`);
}
function integer(value: string | true | undefined, what: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !/^\d{1,7}$/.test(value)) throw new UsageError(`${what}: integer required; pass a nonnegative decimal integer`);
  return Number(value);
}
function seed(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (!/^-?\d{1,10}$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < -2_147_483_648 || Number(value) > 2_147_483_647) throw new UsageError("--seed: invalid integer; use a declared protocol seed in -2147483648..2147483647");
  return Number(value);
}
function bootstrapSeed(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (!/^\d{1,10}$/.test(value) || Number(value) > 0xffffffff) {
    throw new UsageError("--bootstrap-seed: invalid integer; pass a decimal integer from 0 through 4294967295");
  }
  return Number(value);
}
async function readInput(path: string, io: Io): Promise<unknown> {
  let text: string;
  if (path === "-") {
    if (!io.readStdin) throw new Error("--file -: no standard input");
    text = await io.readStdin();
  } else text = readTextBounded(path, INPUT_BYTES);
  if (Buffer.byteLength(text) > INPUT_BYTES) throw new Error(`input larger than ${INPUT_BYTES} bytes`);
  try { return JSON.parse(text); } catch { throw new Error(`${path === "-" ? "standard input" : path}: not valid JSON`); }
}

export async function run(args: string[], env: NodeJS.ProcessEnv = process.env, io: Io = {}): Promise<{ text: string; code: number }> {
  return execute(args, env, io, { options: {} });
}

async function execute(args: string[], env: NodeJS.ProcessEnv, io: Io, output: CliOutput): Promise<{ text: string; code: number }> {
  const leadingHelp = args[0] === "help" || args[0] === "--help" || args[0] === "-h";
  const helpArgs = leadingHelp ? args.slice(1) : args;
  const helpCommand = args[0] === "help" || !leadingHelp ? findCommand(helpArgs) : undefined;
  const trailingHelp = !leadingHelp && helpCommand?.rest[0] === "--help";
  if (!args.length || leadingHelp || trailingHelp) {
    const formatting = trailingHelp ? helpCommand.rest.slice(1) : helpCommand?.rest ?? helpArgs;
    const spec = helpCommand?.spec;
    if (spec) output.spec = spec;
    const { positional } = parse({ name: spec?.name ?? "help", usage: "", mutates: false, options: {}, summary: "" }, formatting, output.options);
    if (positional.length) {
      throw new UsageError(spec ? `${spec.name}: unexpected help argument ${positional[0]}` : `unknown help command: ${positional.join(" ")}`);
    }
    const color = colorFor(output.options, output.tty ?? false, env);
    if (color instanceof Error) throw new UsageError(color.message);
    return { text: renderHelp(spec, color, outputAscii(output.options, env)), code: 0 };
  }
  if (args.length === 1 && args[0] === "--version") return { text: version, code: 0 };
  const found = helpCommand;
  if (!found) throw new UsageError(`unknown command: ${args.slice(0, 2).join(" ")}; use --help`);
  const { spec, rest } = found;
  output.spec = spec;
  const { flags, positional } = parse(spec, rest, output.options);
  const values: Record<string, string> = {};
  const declaration = helpUsage(spec).slice(spec.name.length).trim().split(/\s+(?=\[?--)/)[0] ?? "";
  for (const [index, token] of declaration.split(/\s+/).entries()) {
    const key = /<([a-z][a-z0-9-]*)>/.exec(token)?.[1];
    if (key && positional[index] !== undefined) values[key] = positional[index]!;
  }
  const commandArgs = [...spec.name.split(" "), ...positional];
  for (const [flag, value] of Object.entries(flags)) {
    if (typeof value === "string") values[flag] = value;
    if (["--json", "--ascii", "--color"].includes(flag)) continue;
    commandArgs.push(flag);
    if (typeof value === "string") commandArgs.push(...(spec.options[flag] === "triple" ? JSON.parse(value) as string[] : [value]));
  }
  output.context = { args: commandArgs, values, now: io.now?.() ?? Date.now() };
  const color = colorFor(output.options, output.tty ?? false, env);
  if (color instanceof Error) throw new UsageError(color.message);
  const ctx: ops.Ctx = { actor: detectActor(env), env, http: io.http ?? createHttp(env), ...(io.signal ? { signal: io.signal } : {}), ...(io.sleep ? { sleep: io.sleep } : {}), ...(io.runner ? { runner: io.runner } : {}), ...(io.now ? { now: io.now } : {}), ...(io.collectEvaluation ? { collectEvaluation: io.collectEvaluation } : {}), ...(io.collectStageEvidence ? { collectStageEvidence: io.collectStageEvidence } : {}) };
  const str = (flag: string) => (typeof flags[flag] === "string" ? flags[flag] as string : undefined);
  const selectDocument = () => {
    try { return paperDocument(str("--doc")); }
    catch (error) { throw new UsageError(error instanceof Error ? error.message : "paper document: invalid --doc"); }
  };
  let result: unknown, code = 0;
  switch (spec.name) {
    case "lineage show": {
      count(spec, positional, 1);
      const kind = str("--root"), id = str("--id"), revision = str("--revision"), hash = str("--sha256"), cursor = str("--cursor");
      const hasRoot = [kind, id, revision, hash].some(value => value !== undefined);
      if (hasRoot && (kind === undefined || id === undefined)) throw new UsageError("lineage show: partial root reference; pass --root KIND and --id ID together, with optional --revision/--sha256");
      let root = hasRoot ? validateExecutionReference({ v: 1, tool: "ares", projectKey: "pending-study-identity", kind, id, ...(revision === undefined ? {} : { revision }), ...(hash === undefined ? {} : { sha256: hash }) }) : undefined;
      if (root) {
        let projectKey: string;
        try { projectKey = openStudy(positional[0]!).study.id; }
        catch { result = ops.lineageShow(positional[0]!, cursor === undefined ? {} : {cursor}); break; }
        root = {...root, projectKey};
      }
      result = ops.lineageShow(positional[0]!, { ...(root === undefined ? {} : { root }), ...(cursor === undefined ? {} : { cursor }) }); break;
    }
    case "lineage compare": {
      count(spec, positional, 1);
      const attempts = str("--attempts"), candidates = str("--candidates");
      if (attempts !== undefined && candidates !== undefined) throw new UsageError("lineage compare: selection flags conflict; pass either --attempts ID,... or --candidates COMMIT,...");
      const list = (value: string) => {
        const values = value.split(",");
        if (values.length < 1 || values.length > 8 || values.some(item => !item.trim())) throw new UsageError("lineage compare: selection needs 1..8 nonblank ids; pass a comma-separated --attempts or --candidates list");
        return values;
      };
      result = ops.lineageCompare(positional[0]!, { ...(attempts === undefined ? {} : { attempts: list(attempts) }), ...(candidates === undefined ? {} : { candidates: list(candidates) }), aggregate: flags["--aggregate"] === true }); break;
    }
    case "console add": count(spec, positional, 1); result = ops.consoleAdd(positional[0]!, env); break;
    case "console remove": count(spec, positional, 1); result = ops.consoleRemove(positional[0]!, env); break;
    case "console list": count(spec, positional, 0); result = ops.consoleList(env); break;
    case "watch set": {
      count(spec, positional, 1); const file = str("--file");
      if (file === undefined) throw new UsageError("watch set: input missing; pass --file PATH or --file - for watch JSON");
      result = await ops.watchSet(positional[0]!, await readInput(file, io), ctx); break;
    }
    case "watch run": {
      count(spec, positional, 1); const output = await ops.watchRun(positional[0]!, ctx);
      result = output; if (!output.ok) code = 1; break;
    }
    case "watch show": {
      count(spec, positional, 1);
      const limit = integer(flags["--limit"], "--limit");
      result = ops.watchShow(positional[0]!, limit !== undefined ? { limit } : {}); break;
    }
    case "setup": {
      count(spec, positional, 1);
      if (flags["--apply"] && flags["--undo"]) throw new UsageError("setup: --apply and --undo conflict; choose one or omit both for preview");
      const root = str("--root"); result = ops.setup(positional[0]!, flags["--apply"] ? "apply" : flags["--undo"] ? "undo" : "dry-run", env, { ...(root === undefined ? {} : { root }) });
      if ((result as ReturnType<typeof ops.setup>).actions.some(action => action.change === "refused")) code = 1;
      break;
    }
    case "lesson list": count(spec, positional, 1); result = ops.lessonList(positional[0]!); break;
    case "lesson check": count(spec, positional, 2); result = await ops.lessonCheck(positional[0]!, positional[1]!, ctx, env); break;
    case "lesson propose":
    case "lesson decide": {
      count(spec, positional, spec.name === "lesson propose" ? 1 : 2); const file = str("--file");
      if (file === undefined) throw new UsageError(`${spec.name}: input missing; pass --file PATH or --file - for bounded JSON`);
      const raw = await readInput(file, io);
      result = spec.name === "lesson propose" ? await ops.lessonPropose(positional[0]!, raw, ctx, env) : await ops.lessonDecide(positional[0]!, positional[1]!, raw, ctx, env); break;
    }
    case "skill check": count(spec, positional, 2); result = await ops.skillCheck(positional[0]!, positional[1]!, ctx, env); break;
    case "skill propose": {
      count(spec, positional, 1); const file = str("--file");
      if (file === undefined) throw new UsageError("skill propose: input missing; pass --file PATH or --file - for proposal JSON");
      result = await ops.skillPropose(positional[0]!, await readInput(file, io), ctx, env); break;
    }
    case "skill decide": {
      count(spec, positional, 3); const reason = str("--reason");
      if (reason === undefined) throw new UsageError("skill decide: reason missing; pass --reason TEXT and --pr URL for accept");
      result = await ops.skillDecide(positional[0]!, positional[1]!, positional[2]!, reason, str("--pr"), ctx, undefined, env); break;
    }
    case "skill list": count(spec, positional, 1); result = ops.skillList(positional[0]!); break;
    case "lessons": {
      count(spec, positional, 1); const intent = str("--for"), halfLife = str("--half-life"), limit = integer(flags["--limit"], "--limit");
      result = await ops.lessons(positional[0]!, { ...(intent === undefined ? {} : { for: intent }), ...(halfLife === undefined ? {} : { halfLife: Number(halfLife) }), ...(limit === undefined ? {} : { limit }) }, ctx, env); break;
    }
    case "archive": {
      count(spec, positional, 1); const confirm = str("--confirm");
      result = await ops.archive(positional[0]!, { ...(confirm !== undefined ? { confirm } : {}) }, ctx, env); break;
    }
    case "run": {
      count(spec, positional, 1); const parallel = integer(flags["--parallel"], "--parallel");
      const completed = await ops.planRun(positional[0]!, { ...(parallel !== undefined ? { parallel } : {}), env }, ctx);
      result = completed; if (completed.state === "failed") code = 1; break;
    }
    case "manifest": count(spec, positional, 0); result = ops.manifest(); break;
    case "playbook": count(spec, positional, 0); return { text: PLAYBOOK.trimEnd(), code: 0 };
    case "mcp": {
      count(spec, positional, 0);
      const socket = str("--listen"), idle = str("--idle-exit-ms");
      if (!socket || socket.includes("\0")) throw new UsageError("mcp: pass --listen with a Unix socket path, or run ares mcp for stdio");
      if (idle !== undefined && (!/^\d{1,10}$/.test(idle) || Number(idle) > 2_147_483_647))
        throw new UsageError("--idle-exit-ms: pass an integer in 0..2147483647 milliseconds");
      await runMcp(io.http, { socket: resolve(socket), ...(idle === undefined ? {} : { idleExitMs: Number(idle) }) });
      return { text: "", code: 0 };
    }
    case "autonomy show": count(spec, positional, 1); result = ops.autonomyShow(positional[0]!); break;
    case "autonomy set": count(spec, positional, 2); result = await ops.autonomySet(positional[0]!, positional[1]!, str("--phase"), ctx); break;
    case "init": {
      count(spec, positional, 1);
      const question = str("--question");
      if (question === undefined) throw new UsageError("init: --question is required");
      const mode = str("--mode"), autonomy = str("--autonomy");
      result = ops.init(positional[0]!, { question, ...(mode === undefined ? {} : { mode }), ...(autonomy === undefined ? {} : { autonomy }) }, ctx);
      break;
    }
    case "plan set": {
      count(spec, positional, 1);
      const file = str("--file");
      if (file === undefined) throw new UsageError("plan set: --file is required");
      result = await ops.planSet(positional[0]!, await readInput(file, io), ctx); break;
    }
    case "plan control": {
      count(spec, positional, 2, 3);
      const commandId = str("--command-id"), expectedRevision = integer(flags["--expected-revision"], "--expected-revision");
      if (!commandId || expectedRevision === undefined) throw new UsageError("plan control: command id and revision required; pass --command-id ID --expected-revision N from ares plan show");
      result = await ops.planControl(positional[0]!, { action: positional[1]! as Parameters<typeof ops.planControl>[1]["action"], ...(positional[2] !== undefined ? { node: positional[2] } : {}), commandId, expectedRevision }, ctx); break;
    }
    case "plan show": count(spec, positional, 1); result = ops.planShow(positional[0]!); break;
    case "status": count(spec, positional, 1); result = ops.status(positional[0]!); break;
    case "study stream": {
      count(spec, positional, 1);
      if (str("--format") !== "jsonl" || flags["--read-only"] !== true) throw new UsageError("study stream: pass --format jsonl --read-only");
      const cursor = str("--cursor");
      const { rows, trailer } = await ops.studyStream(positional[0]!, { ...(cursor === undefined ? {} : { cursor }), ...(io.signal ? { signal: io.signal } : {}) });
      return { text: [...rows, trailer].map(row => JSON.stringify(row)).join("\n"), code: 0 };
    }
    case "study export": {
      count(spec, positional, 1); const bundle = str("--bundle");
      if (bundle === undefined) throw new UsageError("study export: --bundle DIR is required; pass a new or empty output directory");
      result = await ops.studyExport(positional[0]!, { bundle, ...(flags["--list"] ? { list: true } : {}) }); break;
    }
    case "scope": {
      count(spec, positional, 1);
      const file = str("--file");
      if (file === undefined) throw new UsageError("scope: --file is required");
      result = await ops.scope(positional[0]!, await readInput(file, io), ctx);
      break;
    }
    case "idea add": {
      count(spec, positional, 1); const file = str("--file");
      if (file === undefined) throw new UsageError("idea add: input missing; pass --file PATH or --file - for JSON");
      result = await ops.ideaAdd(positional[0]!, await readInput(file, io), ctx); break;
    }
    case "idea decide": {
      count(spec, positional, 3); const reason = str("--reason"), attempts = str("--attempts");
      if (reason === undefined) throw new UsageError("idea decide: reason missing; pass --reason TEXT and --commit SHA for refine, plus --attempts for an idea with commits");
      result = await ops.ideaDecide(positional[0]!, positional[1]!, { decision: positional[2], reason, ...(str("--cause") !== undefined ? { cause: str("--cause") } : {}), ...(str("--retry-when") !== undefined ? { retryWhen: str("--retry-when") } : {}), ...(attempts !== undefined ? { attempts: attempts.split(",") } : {}), ...(str("--commit") !== undefined ? { commit: str("--commit") } : {}) }, ctx); break;
    }
    case "idea categories": {
      count(spec, positional, 1); const file = str("--file");
      if (file === undefined) throw new UsageError("idea categories: input missing; pass --file PATH or --file - for JSON");
      result = await ops.ideaCategories(positional[0]!, await readInput(file, io), ctx); break;
    }
    case "idea report": {
      count(spec, positional, 1); const window = integer(flags["--window"], "--window"), runArg = str("--run");
      if (window !== undefined && (window < 1 || window > 1000)) throw new UsageError("--window: integer in 1..1000 required");
      result = ops.ideaReport(positional[0]!, { ...(runArg !== undefined ? { run: runArg } : {}), ...(window !== undefined ? { window } : {}) }); break;
    }
    case "investigate show": count(spec, positional, 1); result = ops.investigateShow(positional[0]!, bootstrapSeed(str("--bootstrap-seed"))); break;
    case "investigate close": count(spec, positional, 1); result = await ops.investigateClose(positional[0]!, ctx, bootstrapSeed(str("--bootstrap-seed"))); break;
    case "ablate add": {
      count(spec, positional, 1); const file = str("--file");
      if (file === undefined) throw new UsageError("ablate add: input missing; pass --file PATH or --file - for JSON");
      result = await ops.ablateAdd(positional[0]!, await readInput(file, io), ctx); break;
    }
    case "ablate show": count(spec, positional, 1); result = ops.ablateShow(positional[0]!); break;
    case "ablate close": count(spec, positional, 1); result = await ops.ablateClose(positional[0]!, ctx); break;
    case "posthoc show": count(spec, positional, 1); result = ops.posthocShow(positional[0]!); break;
    case "final close": count(spec, positional, 1); result = await ops.finalClose(positional[0]!, ctx, bootstrapSeed(str("--bootstrap-seed"))); break;
    case "final seeds": {
      count(spec, positional, 1); const file = str("--file");
      if (file === undefined) throw new UsageError("final seeds: input missing; pass --file PATH or --file - for JSON");
      result = await ops.finalSeeds(positional[0]!, await readInput(file, io), ctx); break;
    }
    case "selection": {
      count(spec, positional, 1);
      const file = str("--file");
      if (file === undefined) throw new UsageError("selection: input missing; pass --file PATH or --file - for a JSON rule");
      result = await ops.selection(positional[0]!, await readInput(file, io), ctx); break;
    }
    case "selection calibrate": {
      count(spec, positional, 1);
      const fromRun = str("--from-run"), nullCommit = str("--null"), z = str("--z");
      if (!fromRun) throw new UsageError("selection calibrate: --from-run RUN is required");
      let options: CalibrationOptions;
      try {
        options = validateCalibrationOptions({
          fromRun, ...(nullCommit === undefined ? {} : { nullCommit }), ...(z === undefined ? {} : { z: Number(z) }),
        });
      } catch (error) {
        throw new UsageError(error instanceof Error ? error.message : "selection calibrate: invalid options");
      }
      result = await ops.selectionCalibrate(positional[0]!, options, ctx);
      break;
    }
    case "retention inspect": {
      count(spec, positional, 1); const offset = str("--offset"), limit = integer(flags["--limit"], "--limit");
      if (offset !== undefined && !/^[0-9]{1,8}$/.test(offset)) throw new UsageError("retention inspect: offset must be in 0..16000000");
      result = await ops.retentionInspect(positional[0]!, ctx, { ...(offset === undefined ? {} : { offset: Number(offset) }), ...(limit === undefined ? {} : { limit }) }); break;
    }
    case "retention prune": {
      count(spec, positional, 1); const file = str("--file"), fingerprint = str("--confirm");
      if (file === undefined) throw new UsageError("retention prune: --file PATH|- is required for explicit retained references");
      const refs = await readInput(file, io);
      if (!flags["--json"] && Array.isArray(refs)) output.context.previewCount = refs.length;
      result = await ops.retentionPrune(positional[0]!, { refs: refs as Parameters<typeof ops.retentionPrune>[1]["refs"], ...(fingerprint === undefined ? {} : { fingerprint }) }, ctx); break;
    }
    case "protocol": {
      count(spec, positional, 1);
      const file = str("--file");
      if (file === undefined) throw new UsageError("protocol: input file missing; use --file PATH or --file - for JSON standard input");
      result = await ops.protocol(positional[0]!, await readInput(file, io), ctx); break;
    }
    case "harness stream set": case "experience freeze": case "experience select": {
      count(spec, positional, 1); const file = str("--file"); if (!file) throw new UsageError(`usage: ares ${spec.usage}`);
      const raw = await readInput(file, io);
      result = spec.name === "harness stream set" ? await ops.harnessStreamSet(positional[0]!, raw, ctx) : spec.name === "experience freeze" ? await ops.experienceFreeze(positional[0]!, raw, ctx, env) : await ops.experienceSelect(positional[0]!, raw, ctx, env); break;
    }
    case "harness stream show": count(spec, positional, 1); result = ops.harnessStreamShow(positional[0]!); break;
    case "experience check": {
      count(spec, positional, 2); const model = str("--model"), runtime = str("--runtime"), toolsetSha256 = str("--toolset-sha256"); if (!model || !runtime) throw new UsageError(`usage: ares ${spec.usage}`);
      result = await ops.experienceCheck(positional[0]!, positional[1]!, {model, runtime, ...(toolsetSha256 !== undefined ? {toolsetSha256} : {})}, ctx, env); break;
    }
    case "harness contrast": case "harness compose": case "harness adopt": case "harness close": {
      count(spec, positional, 2); const file = str("--file"); if (!file) throw new UsageError(`usage: ares ${spec.usage}`);
      const form = await readInput(file, io);
      result = spec.name === "harness contrast" ? await ops.harnessContrast(positional[0]!, positional[1]!, form, ctx) : spec.name === "harness compose" ? await ops.harnessCompose(positional[0]!, positional[1]!, form, ctx) : spec.name === "harness close" ? await ops.harnessClose(positional[0]!, positional[1]!, form, str("--confirm"), ctx) : await ops.harnessAdopt(positional[0]!, positional[1]!, form, str("--confirm"), ctx); break;
    }
    case "harness set": {
      count(spec, positional, 1); const file = str("--file"); if (!file) throw new UsageError(`usage: ares ${spec.usage}`);
      result = await ops.harnessSet(positional[0]!, await readInput(file, io), ctx); break;
    }
    case "harness show": count(spec, positional, 1); result = ops.harnessShow(positional[0]!, str("--round")); break;
    case "harness import": {
      count(spec, positional, 2); const file = str("--file"); if (!file) throw new UsageError(`usage: ares ${spec.usage}`);
      result = await ops.harnessImport(positional[0]!, positional[1]!, await readInput(file, io), ctx); break;
    }
    case "runners set": {
      count(spec, positional, 1);
      const file = str("--file");
      if (!file) throw new UsageError(`usage: ares ${spec.usage}`);
      result = await ops.runnersSet(positional[0]!, await readInput(file, io), ctx);
      break;
    }
    case "executor set": {
      count(spec, positional, 1);
      const kind = str("--kind"), workdir = str("--workdir");
      if (!kind || !workdir) throw new UsageError("executor set: kind/workdir missing; use --kind local|ssh --workdir PATH and --host ALIAS for ssh");
      const gpuValues = [str("--gpu-devices"), str("--gpu-min-free-memory-mb"), str("--gpu-max-load-ratio")];
      const gpuRequested = gpuValues.some(value => value !== undefined);
      if (gpuRequested && gpuValues.some(value => value === undefined)) throw new UsageError("executor GPU: incomplete settings; pass --gpu-devices, --gpu-min-free-memory-mb and --gpu-max-load-ratio together");
      const gpu = gpuRequested ? { devices: gpuValues[0]!.split(",").map(value => value.trim()), minFreeMemoryMb: Number(gpuValues[1]), maxLoadRatio: Number(gpuValues[2]) } : undefined;
      if (gpu && (!/^[0-9]{1,10}$/.test(gpuValues[1]!) || !/^(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)$/.test(gpuValues[2]!))) throw new UsageError("executor GPU: invalid thresholds; use decimal memory MB and a positive decimal load ratio");
      const concurrency = str("--max-concurrent");
      if (concurrency !== undefined && !/^[1-4]$/.test(concurrency)) throw new UsageError("--max-concurrent: expected an integer in 1..4");
      const cap = str("--retention-cap-bytes");
      if (cap !== undefined && !/^[0-9]{1,13}$/.test(cap)) throw new UsageError("--retention-cap-bytes: expected an integer byte count in 1..1099511627776");
      result = await ops.executorSet(positional[0]!, { v: 1, kind, workdir, ...(flags["--require-attestation"] ? { requireAttestation: true } : {}), ...(concurrency === undefined ? {} : { maxConcurrentAttempts: Number(concurrency) }), ...(cap !== undefined ? { retentionCapBytes: Number(cap) } : {}), ...(str("--host") !== undefined ? { host: str("--host") } : {}), ...(gpu ? { gpu } : {}) }, ctx); break;
    }
    case "executor inputs hash": count(spec, positional, 2); result = await ops.executorInputsHash(positional[0]!, positional[1]!, ctx); break;
    case "executor check": {
      count(spec, positional, 1);
      const run = str("--run");
      if (run !== undefined && run !== "final") throw new UsageError("executor check: --run must be final; omit it to skip final-only manifests");
      if (flags["--json"]) result = await ops.executorCheck(positional[0]!, ctx, run);
      else {
        const report = await ops.executorCheckReport(positional[0]!, ctx, run);
        result = report;
        if (report.checks.some(row => row.state === "failed")) code = 1;
      }
      break;
    }
    case "attempt run": {
      count(spec, positional, 1);
      const repo = str("--repo"), commit = str("--commit"), chosenSeed = seed(str("--seed"));
      if (!repo || !commit) throw new UsageError("attempt run: repo/commit missing; use --repo PATH --commit FULL_40_HEX_SHA");
      const binding = str("--hub-attempt");
      const [projectId, attemptId, protocolHash] = (binding === undefined ? [] : JSON.parse(binding)) as [string, string, string];
      const attempt = await ops.attemptRun(positional[0]!, { repo, commit, ...(binding === undefined ? {} : { hubAttempt: { projectId, attemptId, protocolHash } }), ...(chosenSeed !== undefined ? { seed: chosenSeed } : {}), ...(str("--run") !== undefined ? { run: str("--run") } : {}), ...(str("--label") !== undefined ? { label: str("--label") } : {}), ...(str("--retry") !== undefined ? { retry: str("--retry") } : {}), ...(str("--reuse") !== undefined ? { reuse: str("--reuse") as "off" | "eligible" } : {}), ...(flags["--force-fresh"] ? { forceFresh: true } : {}), detach: !!flags["--detach"] }, ctx);
      if (attempt.status === "deferred") code = 75;
      else if (attempt.status !== "running" && attempt.status !== "succeeded") code = 1;
      result = attempt; break;
    }
    case "attempt list": {
      count(spec, positional, 1); const limit = integer(flags["--limit"], "--limit"), offset = integer(flags["--offset"], "--offset");
      result = ops.attemptList(positional[0]!, { ...(str("--run") !== undefined ? { run: str("--run") } : {}), ...(str("--status") !== undefined ? { status: str("--status") } : {}), ...(limit !== undefined ? { limit } : {}), ...(offset !== undefined ? { offset } : {}) }); break;
    }
    case "attempt show": count(spec, positional, 2); result = ops.attemptShow(positional[0]!, positional[1]!); break;
    case "attempt cancel": count(spec, positional, 2); result = await ops.attemptCancel(positional[0]!, positional[1]!, str("--reason"), ctx); break;
    case "attempt reconcile": count(spec, positional, 1); result = await ops.attemptReconcile(positional[0]!, ctx); break;
    case "attempt logs": {
      count(spec, positional, 2); const tailBytes = integer(flags["--tail"], "--tail");
      const logs = await ops.attemptLogs(positional[0]!, positional[1]!, { ...(str("--stage") !== undefined ? { stage: str("--stage") } : {}), ...(str("--candidate-stage") !== undefined ? { candidateStage: str("--candidate-stage") } : {}), ...(str("--stream") !== undefined ? { stream: str("--stream") } : {}), ...(tailBytes !== undefined ? { tailBytes } : {}) }, ctx);
      result = logs; break;
    }
    case "gate list": count(spec, positional, 1); result = ops.gateList(positional[0]!); break;
    case "gate approve": case "gate reject":
      count(spec, positional, 2);
      result = await ops.gateDecide(positional[0]!, positional[1]!, spec.name === "gate approve" ? "approve" : "reject", str("--reason"), ctx, undefined, flags["--require-attested-family"] === true);
      break;
    case "lit document add": {
      count(spec, positional, 1);
      const file = str("--file");
      if (!file) throw new Error("document declaration required; pass --file <json|->");
      result = await ops.litDocumentAdd(positional[0]!, await readInput(file, io), ctx);
      break;
    }
    case "lit add": {
      count(spec, positional, 1);
      const identifiers = Object.fromEntries(["doi", "arxiv", "isbn"].flatMap(kind => {
        const value = str(`--${kind}`);
        return value === undefined ? [] : [[kind, value]];
      }));
      result = await ops.litAdd(positional[0]!, identifiers, ctx);
      break;
    }
    case "lit search": {
      count(spec, positional, 2);
      const limit = integer(flags["--limit"], "--limit"), yearFrom = integer(flags["--year-from"], "--year-from");
      const out = await ops.search(positional[0]!, positional[1]!, { ...(str("--source") !== undefined ? { source: str("--source")! } : {}), ...(limit !== undefined ? { limit } : {}), ...(yearFrom !== undefined ? { yearFrom } : {}), ...(str("--intent") !== undefined ? { intent: str("--intent")! } : {}) }, ctx);
      if (!out.sources.some(s => s.ok)) code = 1;
      result = out;
      break;
    }
    case "lit queries": count(spec, positional, 1); result = ops.queries(positional[0]!); break;
    case "lit flow": {
      count(spec, positional, 1);
      const by = str("--by");
      if (by !== undefined && by !== "sq") throw new UsageError("lit flow: --by accepts sq; use --by sq or omit it");
      if (flags["--markdown"]) {
        if (flags["--json"] || by !== undefined) throw new UsageError("lit flow: --markdown cannot be combined with --by or --json; use --by sq --json for grouped flow");
        return { text: ops.flowMarkdownView(positional[0]!).markdown.trimEnd(), code: 0 };
      }
      result = ops.flow(positional[0]!, "json", by); break;
    }
    case "lit list": {
      count(spec, positional, 1);
      const limit = integer(flags["--limit"], "--limit");
      result = ops.list(positional[0]!, { ...(str("--status") !== undefined ? { status: str("--status")! } : {}), ...(limit !== undefined ? { limit } : {}) });
      break;
    }
    case "lit screen": {
      if (positional.length < 2) throw new UsageError(`usage: ares ${spec.usage}`);
      if (!!flags["--include"] === !!flags["--exclude"]) throw new UsageError("lit screen: exactly one of --include or --exclude");
      result = await ops.screen(positional[0]!, positional.slice(1), flags["--include"] ? "include" : "exclude", str("--reason"), ctx, undefined, str("--code"), str("--sq")?.split(",").map(id => id.trim()));
      break;
    }
    case "lit card export": case "lit card import": {
      const format = str("--format"), by = str("--by");
      if (format !== undefined) {
        count(spec, positional, 1);
        if ((format !== "md" && format !== "csv") || (by !== undefined && by !== "sq"))
          throw new UsageError("lit card export: use --format md or csv, optionally with --by sq");
        if (str("--vault") !== undefined || str("--confirm") !== undefined || str("--model-family") !== undefined)
          throw new UsageError("lit card export: choose a local --format report or --vault export");
        const report = ops.cardReport(positional[0]!, format, by);
        if (!flags["--json"]) {
          if (report.unreadableCards.length)
            io.writeStderr?.(`lit card export: skipped unreadable cards ${JSON.stringify(report.unreadableCards)}. Restore each card as a regular JSON file or re-record it with ares lit card, then rerun the export.`);
          return { text: report.text.trimEnd(), code: 0 };
        }
        result = report;
        break;
      }
      if (by !== undefined) throw new UsageError("lit card export: --by requires --format md or csv");
      if (positional.length < 2) throw new UsageError(`usage: ares ${spec.usage}`);
      const vault = str("--vault");
      if (vault === undefined) throw new UsageError(`${spec.name}: --vault is required; pass the registered vault id (vmem vaults list)`);
      const confirm = str("--confirm"), family = str("--model-family");
      result = spec.name === "lit card export"
        ? await ops.cardExport(positional[0]!, positional.slice(1), { vault, ...(confirm !== undefined ? { confirm } : {}), ...(family !== undefined ? { modelFamily: family } : {}) }, ctx, env)
        : await ops.cardImport(positional[0]!, positional.slice(1), { vault }, ctx, env);
      break;
    }
    case "lit export-refs": {
      if (positional.length < 1) throw new UsageError(`usage: ares ${spec.usage}`);
      const vault = str("--vault");
      if (vault === undefined) throw new UsageError("lit export-refs: --vault is required; pass the registered vault id (vmem vaults list)");
      const confirm = str("--confirm");
      result = await ops.exportReferences(positional[0]!, positional.slice(1), { vault, ...(flags["--with-cards"] ? { withCards: true } : {}), ...(confirm !== undefined ? { confirm } : {}) }, ctx, env);
      break;
    }
    case "lit card list": count(spec, positional, 1); result = ops.cardList(positional[0]!); break;
    case "lit card": {
      count(spec, positional, 2);
      const file = str("--file");
      if (file === undefined) throw new UsageError("lit card: --file is required");
      result = await ops.card(positional[0]!, positional[1]!, await readInput(file, io), ctx, str("--reason"));
      break;
    }
    case "lit verify": if (!positional.length) throw new UsageError(`usage: ares ${spec.usage}`); result = await ops.verify(positional[0]!, positional.slice(1), ctx); break;
    case "lit bib": count(spec, positional, 1); result = await ops.bib(positional[0]!, ctx); break;
    case "rubric set": case "judge record": {
      count(spec, positional, 1);
      const file = str("--file");
      if (file === undefined) throw new UsageError(`${spec.name}: input required; pass --file PATH or --file - for JSON`);
      const input = await readInput(file, io);
      result = spec.name === "rubric set" ? await ops.rubricSet(positional[0]!, input, ctx) : await ops.judgeRecord(positional[0]!, input, ctx);
      break;
    }
    case "rubric show": count(spec, positional, 1); result = ops.rubricShow(positional[0]!); break;
    case "review add": {
      const file = str("--file"), from = str("--from"), sidecar = str("--sidecar"), checklist = str("--checklist");
      if (from === "arev" && file === undefined && positional.length === 2) {
        result = await ops.reviewAddFromArev(positional[0]!, positional[1]!, { ...(sidecar === undefined ? {} : { sidecar }), ...(checklist === undefined ? {} : { checklist }) }, ctx);
      } else if (file !== undefined && from === undefined && sidecar === undefined && checklist === undefined && positional.length === 1) {
        result = await ops.reviewAdd(positional[0]!, await readInput(file, io), ctx);
      } else {
        throw new UsageError(`review add: choose either --file or --from arev; use ares ${spec.usage}`);
      }
      break;
    }
    case "review resolve": {
      count(spec, positional, 2); const reason = str("--reason");
      if (reason === undefined) throw new UsageError("review resolve: --reason is required; explain how the finding was resolved");
      result = await ops.reviewResolve(positional[0]!, positional[1]!, reason, ctx); break;
    }
    case "review show": count(spec, positional, 1); result = ops.reviewShow(positional[0]!); break;
    case "review checklist": count(spec, positional, 0); result = ops.reviewChecklistShow(); break;
    case "paper build": count(spec, positional, 1); result = await ops.paperBuild(positional[0]!, ctx, selectDocument()); break;
    case "paper render record": {
      count(spec, positional, 1); const file = str("--file"), receipt = str("--receipt");
      if (file === undefined || receipt === undefined) throw new UsageError("paper render record: --file and --receipt are required; pass the rendered document and the renderer's receipt JSON");
      result = await ops.paperRenderRecord(positional[0]!, file, receipt, ctx, selectDocument()); break;
    }
    case "paper render show": count(spec, positional, 1); result = ops.paperRenderShow(positional[0]!, selectDocument()); break;
    case "renderer set": {
      count(spec, positional, 1); const command = str("--command"), timeout = str("--timeout-s");
      if (command === undefined) throw new UsageError("renderer set: --command is required; pass the renderer argv as a JSON array using {study} and {out}");
      let argv: unknown;
      try { argv = JSON.parse(command); } catch { throw new UsageError("renderer set: --command must be a JSON array of strings"); }
      if (timeout !== undefined && !/^[0-9]{1,6}$/.test(timeout)) throw new UsageError("--timeout-s: expected an integer number of seconds");
      result = ops.rendererSet(positional[0]!, { command: argv, ...(timeout !== undefined ? { timeoutS: Number(timeout) } : {}) }, env); break;
    }
    case "renderer show": count(spec, positional, 1); result = ops.rendererShow(positional[0]!, env); break;
    case "renderer check": {
      count(spec, positional, 1); const report = ops.rendererCheck(positional[0]!, env);
      if (!report.ok) code = 1;
      result = report; break;
    }
    case "evidence add": {
      count(spec, positional, 1);
      const file = str("--file");
      if (file === undefined) throw new UsageError("evidence add: input missing; pass --file PATH or --file - with a JSON record");
      result = await ops.surveyEvidenceAdd(positional[0]!, await readInput(file, io), ctx);
      break;
    }
    case "evidence list": count(spec, positional, 1); result = ops.surveyEvidenceList(positional[0]!); break;
    case "dataset add": {
      count(spec, positional, 2);
      const file = str("--file");
      if (file === undefined) throw new UsageError("dataset add: input missing; pass --file PATH or --file - with one JSON item or an array of items");
      result = await ops.datasetAdd(positional[0]!, positional[1]!, await readInput(file, io), ctx);
      break;
    }
    case "dataset list": count(spec, positional, 1); result = ops.datasetList(positional[0]!); break;
    case "dataset show": count(spec, positional, 2); result = ops.datasetShow(positional[0]!, positional[1]!); break;
    case "dataset freeze": count(spec, positional, 2); result = await ops.datasetFreeze(positional[0]!, positional[1]!, ctx); break;
    case "paper plan set": {
      count(spec, positional, 1); const file = str("--file");
      if (file === undefined) throw new UsageError("paper plan set: input missing; pass --file PATH or --file - with a bounded version-1 paper-plan JSON");
      let plan: unknown;
      try { plan = await readInput(file, io); }
      catch { throw new Error("paper plan set: input is unreadable, non-regular, invalid UTF-8/JSON or larger than 64 KiB; restore a bounded JSON file or stdin, then retry ares paper plan set <dir> --file PATH|-"); }
      result = await ops.paperPlanSet(positional[0]!, plan, ctx); break;
    }
    case "paper plan show": count(spec, positional, 1); result = ops.paperPlanShow(positional[0]!); break;
    case "paper check": {
      count(spec, positional, 1); const report = ops.paperCheck(positional[0]!, selectDocument());
      if (!report.ok) code = 1;
      result = report; break;
    }
    case "cite check": {
      count(spec, positional, 2);
      const report = (flags["--json"] ? ops.cite : ops.citeHuman)(positional[0]!, positional[1]!);
      if (!report.ok) code = 1;
      result = report;
      break;
    }
    default: throw new UsageError(`unknown command: ${spec.name}`);
  }
  const text = output.options.json
    ? JSON.stringify(result)
    : renderResult(spec.name, result, code, color, outputAscii(output.options, env), streamWidth(output.tty ?? false, output.columns, env), output.context);
  return { text, code };
}

/** `ares mcp`: stdout carries protocol frames only. */
export async function runMcp(http?: Http, socket?: McpSocketOptions): Promise<void> {
  const [{ listenMcp, serveMcp }, { createSessionMcp }] = await Promise.all([import("./mcp.ts"), import("./mcp-tools.ts")]);
  const server = createSessionMcp(http);
  const terminate = () => {
    try { server.terminate(); }
    finally { releaseStudyLocksForExit(); process.exit(143); }
  };
  process.once("SIGTERM", terminate);
  try {
    const options = { tools: server.tools, handlers: server.handlers, name: "ares", version };
    if (socket) await listenMcp(options, socket);
    else await serveMcp(options);
  } finally { try { await server.waitForIdle(); } finally { process.off("SIGTERM", terminate); } }
}

/** Standard input stops at the input bound instead of buffering everything first. */
async function readStdinBounded(): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of Bun.stdin.stream()) {
    size += chunk.byteLength;
    if (size > INPUT_BYTES) throw new Error(`standard input larger than ${INPUT_BYTES} bytes`);
    chunks.push(chunk);
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
}

export async function main(args: string[]): Promise<number> {
  const stop = new AbortController(), interrupt = () => stop.abort();
  const stream = args[0] === "study" && args[1] === "stream";
  if (args[0] === "run" || stream) { process.on("SIGINT", interrupt); process.on("SIGTERM", interrupt); }
  const env = process.env;
  const cli: CliOutput = {
    options: {},
    tty: Boolean(process.stdout.isTTY),
    ...(process.stdout.isTTY ? { columns: process.stdout.columns } : {}),
  };
  try {
    const output = await execute(args, env, { readStdin: readStdinBounded, writeStderr: line => console.error(line), signal: stop.signal }, cli);
    if (args[0] !== "mcp" || output.text) console.log(output.text);
    return output.code;
  } catch (error) {
    const tty = Boolean(process.stderr.isTTY);
    const columns = streamWidth(tty, process.stderr.columns, env);
    const color = colorFor(cli.options, tty, env) === true;
    const usage = error instanceof UsageError || error instanceof OptionValueError || error instanceof GpuLeaseError;
    let message = error instanceof Error ? error.message : "operation failed";
    if (message.startsWith("usage: ares ")) message = `${cli.spec?.name ?? "command"}: missing or invalid arguments`;
    const diagnostic = renderError(fillMessage(message, cli.context?.values ?? {}), tty, color, outputAscii(cli.options, env), Math.min(columns ?? 80, 80));
    console.error(diagnostic);
    if (usage) {
      console.error(usageHint(cli.spec, columns));
    }
    return usage ? 2 : 1;
  } finally {
    if (args[0] === "run" || stream) { process.off("SIGINT", interrupt); process.off("SIGTERM", interrupt); }
  }
}

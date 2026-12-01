import { inputsForRun } from "./protocol.ts";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join, posix } from "node:path";
import { commit, openStudy, plain, readJsonFile, requireExperiment, sha256, type Actor } from "../study.ts";
import { readProtocol, canonicalExecutorPath, validateProtocol, type Protocol } from "./protocol.ts";

export interface ExecutorGpu { devices: (number | string)[]; minFreeMemoryMb: number; maxLoadRatio: number }
export interface Executor { v: 1; kind: "local" | "ssh"; host?: string; workdir: string; retentionCapBytes?: number; maxConcurrentAttempts?: number; requireAttestation?: boolean; gpu?: ExecutorGpu }
export interface ProcessRequest {
  command: string; args: string[]; stdin?: Uint8Array | AsyncIterable<Uint8Array>;
  stdoutSink?: (chunk: Uint8Array) => void | Promise<void>; signal?: AbortSignal;
  timeoutMs?: number; maxOutputBytes?: number; cwd?: string; env?: NodeJS.ProcessEnv;
}
export interface ProcessResult { exitCode: number; stdout: string; stderr: string; timedOut?: boolean; truncated?: boolean }
export type ProcessRunner = (request: ProcessRequest) => Promise<ProcessResult>;
export const EXECUTOR_BYTES = 8192, PROCESS_OUTPUT_BYTES = 65_536;
// Domain tag keeps a container-name digest from ever being confused with another ares hash.
const CONTAINER_NAME_DOMAIN = "ares-container-name-v1";

/** Opt-in context for native CLI attribution and config discovery; no API credentials. */
export const PROCESS_CONTEXT_ENV_KEYS = ["AGENTHUB_PEER_ID", "CLAUDECODE", "CLAUDE_CODE_SESSION_ID", "CODEX_THREAD_ID", "PI_SESSION_ID",
  "AMEM_HOME", "AGENTHUB_HOME", "CLAUDE_CONFIG_DIR", "CODEX_HOME", "XDG_CONFIG_HOME", "KIMI_CODE_HOME", "PI_CODING_AGENT_DIR", "QWEN_HOME", "JCODE_HOME"] as const;
const BASE_ENV_KEYS = ["PATH", "HOME", "USER", "LOGNAME", "TMPDIR", "SSH_AUTH_SOCK", "DOCKER_HOST", "DOCKER_CONTEXT"];
/** Context is opt-in; executor children keep their existing minimal environment by default. */
export function processEnvironment(env: NodeJS.ProcessEnv, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return Object.fromEntries([...BASE_ENV_KEYS, ...PROCESS_CONTEXT_ENV_KEYS].flatMap(key => {
    const value = extra[key] ?? (BASE_ENV_KEYS.includes(key) ? env[key] : undefined);
    return value === undefined ? [] : [[key, value]];
  }));
}

/** Bounded tails and a deadline; callers must never persist raw process diagnostics. */
export const spawnRunner: ProcessRunner = async request => {
  const max = request.maxOutputBytes ?? PROCESS_OUTPUT_BYTES, timeout = request.timeoutMs ?? 30_000;
  if (!Number.isSafeInteger(max) || max < 1 || max > 1024 * 1024 || !Number.isSafeInteger(timeout) || timeout < 1 || timeout > 604_800_000) {
    throw new Error("process bounds: invalid; use 1..1048576 output bytes and 1..604800000 timeout milliseconds");
  }
  if (request.signal?.aborted) throw new Error("process cancelled; retry the operation when cancellation is cleared");
  const child = spawn(request.command, request.args, { env: processEnvironment(process.env, request.env), cwd: request.cwd, detached: true, stdio: ["pipe", "pipe", "pipe"] });
  let stdout: Buffer = Buffer.alloc(0), stderr: Buffer = Buffer.alloc(0), truncated = false, timedOut = false;
  const append = (old: Buffer, chunk: Buffer): Buffer => {
    if (old.length + chunk.length > max) truncated = true;
    return chunk.length >= max ? Buffer.from(chunk.subarray(chunk.length - max)) : Buffer.concat([old.subarray(Math.max(0, old.length + chunk.length - max)), chunk]);
  };
  child.stderr.on("data", (chunk: Buffer) => { stderr = append(stderr, chunk); });
  const stop = () => {
    try { if (child.pid) process.kill(-child.pid, "SIGKILL"); }
    catch { child.kill("SIGKILL"); }
  };
  const timer = setTimeout(() => { timedOut = true; stop(); }, timeout);
  request.signal?.addEventListener("abort", stop, { once: true });
  const closed = new Promise<number>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", code => resolve(code ?? -1));
  });
  // EPIPE is normal if a child exits before consuming its snapshot input.
  child.stdin.on("error", () => {});
  const input = async () => {
    if (request.stdin && Symbol.asyncIterator in request.stdin) {
      const iterator = request.stdin[Symbol.asyncIterator]();
      try {
        for (;;) {
          const next = await Promise.race([iterator.next().then(value => ({ value })), closed.then(() => ({ value: undefined }))]);
          if (!next.value || next.value.done || request.signal?.aborted || child.stdin.destroyed) break;
          await new Promise<void>((resolve, reject) => child.stdin.write(next.value!.value, error => error ? reject(error) : resolve()));
        }
      } finally {
        // A cancelled producer can have a pending next(); do not wait forever for its return().
        void iterator.return?.().catch(() => {});
      }
      child.stdin.end();
    } else child.stdin.end(request.stdin);
  };
  const output = async () => {
    for await (const chunk of child.stdout) {
      if (request.stdoutSink) await request.stdoutSink(chunk as Buffer);
      else stdout = append(stdout, chunk as Buffer);
    }
  };
  let ioError: unknown;
  const pumps = [input(), output()].map(pump => pump.catch(error => { ioError ??= error; stop(); }));
  try {
    const code = await closed;
    await Promise.all(pumps);
    if (ioError) throw ioError;
    return { exitCode: code, stdout: stdout.toString("utf8"), stderr: stderr.toString("utf8"), ...(timedOut ? { timedOut } : {}), ...(truncated ? { truncated } : {}) };
  } finally {
    clearTimeout(timer); request.signal?.removeEventListener("abort", stop);
  }
};

function host(executor: Executor): string { return executor.kind === "ssh" ? executor.host! : "local"; }
function failed(executor: Executor, step: string): Error {
  return new Error(`executor ${host(executor)}: ${step} failed; check that step on the executor host and rerun ares executor check <dir>`);
}
function directory(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length > 4096 || !value.startsWith("/") || /[\0\r\n,"]/.test(value)) throw new Error(`${field}: invalid directory; use an absolute path of at most 4096 characters without NUL, newlines, commas or double quotes`);
  return canonicalExecutorPath(value);
}
export const GPU_UUID = /^GPU-[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$/;
function gpuConfigurationError(field: string): never { throw new Error(`executor.gpu.${field}: invalid explicit GPU settings; set 1..64 distinct index/UUID devices, minFreeMemoryMb integer 0..2147483647 and maxLoadRatio >0..1000000 with no other fields`); }
function gpuSelector(raw: unknown): string {
  if (typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 0) return String(raw);
  if (typeof raw === "string" && /^(?:0|[1-9][0-9]*)$/.test(raw) && Number.isSafeInteger(Number(raw))) return raw;
  if (typeof raw === "string" && GPU_UUID.test(raw)) return "GPU-" + raw.slice(4).toLowerCase();
  return gpuConfigurationError("devices");
}
export function validateExecutorGpu(raw: unknown): ExecutorGpu {
  if (!plain(raw) || Object.keys(raw).some(key => !["devices", "minFreeMemoryMb", "maxLoadRatio"].includes(key))) gpuConfigurationError("configuration");
  if (!Array.isArray(raw.devices) || raw.devices.length < 1 || raw.devices.length > 64) gpuConfigurationError("devices");
  const devices = raw.devices.map(gpuSelector);
  if (new Set(devices).size !== devices.length) gpuConfigurationError("devices");
  if (!Number.isSafeInteger(raw.minFreeMemoryMb) || Number(raw.minFreeMemoryMb) < 0 || Number(raw.minFreeMemoryMb) > 2_147_483_647) gpuConfigurationError("minFreeMemoryMb");
  if (typeof raw.maxLoadRatio !== "number" || !Number.isFinite(raw.maxLoadRatio) || raw.maxLoadRatio <= 0 || raw.maxLoadRatio > 1_000_000) gpuConfigurationError("maxLoadRatio");
  return { devices, minFreeMemoryMb: raw.minFreeMemoryMb as number, maxLoadRatio: raw.maxLoadRatio };
}
/** Frozen assignments and explicit Docker device arguments contain unique UUIDs only. */
export function validateGpuDevices(raw: unknown, count: number): string[] {
  if (!Number.isSafeInteger(count) || count < 0 || count > 64 || !Array.isArray(raw) || raw.length !== count || raw.some(id => typeof id !== "string" || !GPU_UUID.test(id))) throw new Error("GPU devices: invalid frozen assignment; restore exactly the requested number of distinct GPU UUIDs before retrying the attempt");
  const devices = (raw as string[]).map(id => "GPU-" + id.slice(4).toLowerCase());
  if (new Set(devices).size !== devices.length) throw new Error("GPU devices: duplicate frozen assignment; restore distinct GPU UUIDs before retrying the attempt");
  return devices;
}
export function validateExecutor(raw: unknown): Executor {
  if (!plain(raw)) throw new Error("executor: object required; pass kind and workdir to ares executor set");
  const extra = Object.keys(raw).find(key => !["v", "kind", "host", "workdir", "gpu", "retentionCapBytes", "maxConcurrentAttempts", "requireAttestation"].includes(key));
  if (extra !== undefined) throw new Error(`executor: unknown field ${extra}; use v, kind, host, workdir and optional gpu, retentionCapBytes, maxConcurrentAttempts or requireAttestation`);
  if (raw.v !== 1 || (raw.kind !== "local" && raw.kind !== "ssh")) throw new Error("executor: invalid version or kind; set v to 1 and kind to local or ssh");
  if (raw.kind === "ssh" && (typeof raw.host !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(raw.host))) throw new Error("executor.host: invalid SSH alias; configure an SSH alias and pass its name only (letters, digits, dot, underscore or hyphen)");
  if (raw.kind === "local" && raw.host !== undefined) throw new Error("executor.host: local executor has no SSH host; remove host or set kind to ssh");
  if (raw.workdir === undefined || raw.workdir === null) throw new Error("executor.workdir: required with no default; run ares executor set <dir> --kind local|ssh [--host ALIAS] --workdir PATH using a private directory on the executor host");
  if (raw.retentionCapBytes !== undefined && (typeof raw.retentionCapBytes !== "number" || !Number.isSafeInteger(raw.retentionCapBytes) || raw.retentionCapBytes < 1 || raw.retentionCapBytes > 1024 ** 4)) throw new Error("executor.retentionCapBytes: expected 1..1099511627776 bytes");
  const cap = raw.maxConcurrentAttempts;
  if (cap !== undefined && (typeof cap !== "number" || !Number.isInteger(cap) || cap < 1 || cap > 4)) throw new Error("executor.maxConcurrentAttempts: expected an integer in 1..4; set --max-concurrent and retry");
  if (raw.requireAttestation !== undefined && typeof raw.requireAttestation !== "boolean") throw new Error("executor.requireAttestation: expected a boolean; use --require-attestation or omit it");
  return { v: 1, ...(raw.requireAttestation === undefined ? {} : { requireAttestation: raw.requireAttestation }), ...(cap === undefined ? {} : { maxConcurrentAttempts: cap }), ...(raw.retentionCapBytes !== undefined ? { retentionCapBytes: raw.retentionCapBytes as number } : {}), kind: raw.kind, ...(raw.kind === "ssh" ? { host: raw.host as string } : {}), workdir: directory(raw.workdir, "executor.workdir"), ...(raw.gpu === undefined ? {} : { gpu: validateExecutorGpu(raw.gpu) }) };
}
export function readExecutor(dir: string): Executor | undefined {
  const file = join(dir, "executor.json");
  return existsSync(file) ? validateExecutor(readJsonFile(file, EXECUTOR_BYTES)) : undefined;
}
/** Caller holds the study lock. Config contains no credentials and is outside the design seal. */
export function setExecutor(dir: string, raw: unknown, actor: Actor): Executor {
  requireExperiment(openStudy(dir).study);
  const executor = validateExecutor(raw);
  commit(dir, [[join(dir, "executor.json"), JSON.stringify(executor, null, 2) + "\n", EXECUTOR_BYTES]], [{ actor, type: "executor.set", data: { kind: executor.kind, ...(executor.host ? { host: executor.host } : {}) } }]);
  return executor;
}

/**
 * The one tar-create rule for archives ares reads or extracts elsewhere: content only. macOS bsdtar otherwise adds
 * extended-attribute PAX records and AppleDouble `._*` members, which a Linux GNU tar extracts as regular files.
 * COPYFILE_DISABLE suppresses AppleDouble members and --no-xattrs the attribute records. Used as a `sh -c` prefix
 * because executor children get a minimal environment that would drop COPYFILE_DISABLE.
 * ponytail: requires GNU tar >= 1.27 or bsdtar with --no-xattrs; unsupported tar (e.g. BusyBox) fails closed.
 */
export const PORTABLE_TAR_CREATE = "COPYFILE_DISABLE=1 tar --no-xattrs";
/** SSH concatenates its remote command argv into a shell command, so quote every unsafe byte. */
export function shellQuote(value: string): string {
  return /^[A-Za-z0-9_./:@=+-]+$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;
}
export async function runOnExecutor(executorArg: Executor, command: string, args: string[], runner: ProcessRunner = spawnRunner, options: Omit<ProcessRequest, "command" | "args"> = {}): Promise<ProcessResult> {
  const executor = validateExecutor(executorArg);
  try { return await runner(executor.kind === "local" ? { ...options, command, args } : { ...options, command: "ssh", args: ["-o", "BatchMode=yes", executor.host!, shellQuote(command), ...args.map(shellQuote)] }); }
  catch { throw failed(executor, "process start"); }
}
export class InputVerificationError extends Error {}
export class InputConfigurationError extends InputVerificationError {
  constructor(message: string) { super(message); this.name = "InputConfigurationError"; }
}
export interface GpuDeferred { status: "deferred"; reason: "devices" | "load" | "probe"; message: string; exitCode: 75 }
export type GpuAdmission = { status: "admitted"; devices: string[] } | GpuDeferred;
export class GpuAdmissionDeferred extends Error {
  constructor(readonly result: GpuDeferred) { super(result.message); this.name = "GpuAdmissionDeferred"; }
}
export const GPU_PROBE_TIMEOUT_MS = 10_000, GPU_PROBE_OUTPUT_BYTES = 65_536, GPU_INVENTORY_LIMIT = 256;
export const GPU_ADMISSION_SCRIPT = `set -eu
printf 'ARES_GPU_INVENTORY\n'
nvidia-smi --query-gpu=index,uuid,memory.free --format=csv,noheader,nounits
printf 'ARES_GPU_LOAD\n'
cat /proc/loadavg
printf 'ARES_GPU_CPUS\n'
if command -v nproc >/dev/null 2>&1; then nproc; else getconf _NPROCESSORS_ONLN; fi
printf 'ARES_GPU_END\n'
`;
export function gpuDeferred(reason: GpuDeferred["reason"]): GpuDeferred {
  const message = reason === "probe" ? "GPU admission deferred: probe unavailable or malformed; restore nvidia-smi, load and CPU telemetry before retrying" : reason === "load" ? "GPU admission deferred: load ratio exceeds the configured limit; retry after host pressure falls" : "GPU admission deferred: insufficient configured devices meet the free-memory requirement; free the configured devices or retry later";
  return { status: "deferred", reason, message, exitCode: 75 };
}
interface GpuInventoryRow { index: string; uuid: string; memory: number }
function gpuProbe(stdout: string): { inventory: GpuInventoryRow[]; loadRatio: number } {
  const lines = stdout.split(/\r?\n/); if (lines.at(-1) === "") lines.pop();
  const load = lines.indexOf("ARES_GPU_LOAD"), cpus = lines.indexOf("ARES_GPU_CPUS");
  if (lines[0] !== "ARES_GPU_INVENTORY" || load < 1 || load - 1 > GPU_INVENTORY_LIMIT || cpus !== load + 2 || lines.length !== cpus + 3 || lines.at(-1) !== "ARES_GPU_END") throw new Error("probe shape");
  const indexes = new Set<string>(), uuids = new Set<string>(), inventory: GpuInventoryRow[] = [];
  for (const line of lines.slice(1, load)) {
    const fields = line.split(",").map(field => field.trim());
    if (fields.length !== 3 || !/^(?:0|[1-9][0-9]*)$/.test(fields[0]!) || !Number.isSafeInteger(Number(fields[0])) || !GPU_UUID.test(fields[1]!) || !/^[0-9]+(?:\.[0-9]+)?$/.test(fields[2]!) || !Number.isFinite(Number(fields[2]))) throw new Error("GPU inventory");
    const index = fields[0]!, uuid = "GPU-" + fields[1]!.slice(4).toLowerCase();
    if (indexes.has(index) || uuids.has(uuid)) throw new Error("duplicate GPU identity");
    indexes.add(index); uuids.add(uuid); inventory.push({ index, uuid, memory: Number(fields[2]) });
  }
  const parts = lines[load + 1]!.split(/ +/), decimal = /^[0-9]+(?:\.[0-9]+)?$/;
  if (parts.length !== 5 || parts.slice(0, 3).some(value => !decimal.test(value) || !Number.isFinite(Number(value))) || !/^[0-9]+\/[0-9]+$/.test(parts[3]!) || !/^[0-9]+$/.test(parts[4]!)) throw new Error("load telemetry");
  const [active, total] = parts[3]!.split("/").map(Number);
  if (![active, total, Number(parts[4])].every(Number.isSafeInteger) || total! < 1 || active! > total!) throw new Error("load identity");
  const cpu = lines[cpus + 1]!;
  if (!/^[1-9][0-9]*$/.test(cpu) || !Number.isSafeInteger(Number(cpu))) throw new Error("CPU telemetry");
  return { inventory, loadRatio: Number(parts[0]) / Number(cpu) };
}
/** One read-only probe; admission never sleeps, retries or reserves a physical GPU. */
/** A refused dot remote hold lease: a usage error raised before any probe, attempt or event. */
export class GpuLeaseError extends Error {}
export type GpuEnvironment = Readonly<Record<string, string | undefined>>;
function leaseRefused(cause: string, next: string): never { throw new GpuLeaseError(`DOT_REMOTE_GPUS: ${cause}; ${next}`); }
/** The UUIDs a `dot remote hold` lease names, in order, or undefined when unset or empty. */
export function dotRemoteGpus(env: GpuEnvironment): string[] | undefined {
  const raw = env.DOT_REMOTE_GPUS;
  if (raw === undefined || raw.trim() === "") return undefined;
  const parts = raw.split(",").map(part => part.trim());
  if (parts.length > 64 || parts.some(part => !GPU_UUID.test(part))) leaseRefused("malformed value", "pass 1..64 comma-separated GPU-... UUIDs from dot remote hold, or unset it");
  const devices = parts.map(part => "GPU-" + part.slice(4).toLowerCase());
  if (new Set(devices).size !== devices.length) leaseRefused("duplicate UUID", "pass distinct GPU UUIDs from dot remote hold, or unset it");
  return devices;
}
export async function probeGpuAdmission(executorArg: Executor, count: number, runner: ProcessRunner = spawnRunner, env: GpuEnvironment = process.env, allEligible = false): Promise<GpuAdmission> {
  const executor = validateExecutor(executorArg);
  if (!Number.isSafeInteger(count) || count < 0 || count > 64) throw new Error("GPU admission count: integer 0..64 required; use the protocol GPU count before retrying");
  if (count === 0) return { status: "admitted", devices: [] };
  const leased = dotRemoteGpus(env);
  if (leased && !executor.gpu) leaseRefused("set but the executor has no gpu settings", "add executor gpu settings with ares executor set, or unset DOT_REMOTE_GPUS");
  if (!executor.gpu) return { status: "admitted", devices: [] };
  if (leased && leased.length < count) leaseRefused(`fewer UUIDs (${leased.length}) than protocol.limits.gpus (${count})`, "hold at least that many GPUs with dot remote hold --gpus N");
  const indexed = executor.gpu.devices.some(selector => !String(selector).startsWith("GPU-"));
  // With UUID-only allow-lists membership is decided before probing; index entries need the inventory.
  if (leased && !indexed && leased.some(uuid => !executor.gpu!.devices.map(String).includes(uuid))) leaseRefused("UUID not in the executor allow-list", "hold GPUs the executor gpu.devices allow, or widen the allow-list with ares executor set");
  let parsed: ReturnType<typeof gpuProbe>;
  try {
    const result = await runOnExecutor(executor, "sh", ["-c", GPU_ADMISSION_SCRIPT], runner, { timeoutMs: GPU_PROBE_TIMEOUT_MS, maxOutputBytes: GPU_PROBE_OUTPUT_BYTES });
    if (result.exitCode !== 0 || result.timedOut || result.truncated || Buffer.byteLength(result.stdout) > GPU_PROBE_OUTPUT_BYTES) return gpuDeferred("probe");
    parsed = gpuProbe(result.stdout);
  } catch { return gpuDeferred("probe"); }
  if (parsed.loadRatio > executor.gpu.maxLoadRatio) return gpuDeferred("load");
  const devices: string[] = [];
  if (leased) {
    const allowed = new Set(executor.gpu.devices.flatMap(selector => parsed.inventory.filter(gpu => gpu.index === String(selector) || gpu.uuid === selector).map(gpu => gpu.uuid)));
    if (leased.some(uuid => !allowed.has(uuid))) leaseRefused("UUID not in the executor allow-list", "hold GPUs the executor gpu.devices allow, or widen the allow-list with ares executor set");
    for (const uuid of leased) {
      const gpu = parsed.inventory.find(gpu => gpu.uuid === uuid);
      if (!gpu || gpu.memory < executor.gpu.minFreeMemoryMb) continue;
      devices.push(gpu.uuid); if (!allEligible && devices.length === count) return { status: "admitted", devices };
    }
    return devices.length >= count ? { status: "admitted", devices } : gpuDeferred("devices");
  }
  for (const selector of executor.gpu.devices) {
    const gpu = parsed.inventory.find(gpu => gpu.index === String(selector) || gpu.uuid === selector);
    if (!gpu || gpu.memory < executor.gpu.minFreeMemoryMb || devices.includes(gpu.uuid)) continue;
    devices.push(gpu.uuid); if (!allEligible && devices.length === count) return { status: "admitted", devices };
  }
  return devices.length >= count ? { status: "admitted", devices } : gpuDeferred("devices");
}

export interface InputManifest { sha256: string; files: number; bytes: number }
export const INPUT_MANIFEST_FILES = 100_000, INPUT_MANIFEST_TIMEOUT_MS = 300_000, INPUT_MANIFEST_OUTPUT_BYTES = 4096;
// ponytail: ceiling 100,000 files/directories, depth 64 and 5 minutes; bytes stream in 1 MiB chunks, never into the study.
export const INPUT_MANIFEST_SCRIPT = String.raw`import os,sys,stat,hashlib,json
MAX=100000
mode=sys.argv[2] if len(sys.argv)>2 else 'manifest'
cap=int(sys.argv[3]) if len(sys.argv)>3 else MAX
records=[]
blobs=[]
entries=0
directories=0
total=0
def identity(s):
 return (s.st_dev,s.st_ino,s.st_size,s.st_mtime_ns,s.st_ctime_ns)
def walk(fd,prefix,depth):
 global entries,directories,total
 if depth>64: raise ValueError()
 directories+=1
 if directories>MAX: raise ValueError()
 before=os.fstat(fd)
 with os.scandir(fd) as stream:
  for item in stream:
   entries+=1
   if entries>2*MAX or item.name in ('.','..'): raise ValueError()
   name=prefix+'/'+item.name if prefix else item.name
   if len(name.encode('utf-8'))>4096: raise ValueError()
   info=os.stat(item.name,dir_fd=fd,follow_symlinks=False)
   if stat.S_ISDIR(info.st_mode):
    child=os.open(item.name,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW|os.O_NONBLOCK,dir_fd=fd)
    try:
     if identity(os.fstat(child))!=identity(info): raise ValueError()
     walk(child,name,depth+1)
    finally: os.close(child)
   elif stat.S_ISREG(info.st_mode):
    if len(records)>=(cap if mode=='hashes' else MAX) or info.st_size>9007199254740991-total: raise ValueError()
    child=os.open(item.name,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK,dir_fd=fd)
    try:
     opened=os.fstat(child)
     if not stat.S_ISREG(opened.st_mode) or identity(opened)!=identity(info): raise ValueError()
     digest=hashlib.sha256()
     blob=hashlib.sha1()
     if mode=='hashes': blob.update(('blob %d\0' % info.st_size).encode('utf-8'))
     size=0
     while True:
      chunk=os.read(child,1048576)
      if not chunk: break
      size+=len(chunk)
      if size>info.st_size: raise ValueError()
      digest.update(chunk)
      if mode=='hashes': blob.update(chunk)
     if size!=info.st_size or identity(os.fstat(child))!=identity(opened): raise ValueError()
    finally: os.close(child)
    total+=size
    records.append((name,size,digest.hexdigest()))
    if mode=='hashes': blobs.append(blob.hexdigest())
   else: raise ValueError()
 if identity(os.fstat(fd))!=identity(before): raise ValueError()
try:
 root=sys.argv[1]
 if not os.path.isabs(root): raise ValueError()
 fd=os.open('/',os.O_RDONLY|os.O_DIRECTORY)
 try:
  for part in root.split('/'):
   if not part: continue
   if part in ('.','..'): raise ValueError()
   child=os.open(part,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW|os.O_NONBLOCK,dir_fd=fd)
   os.close(fd)
   fd=child
  walk(fd,'',0)
 finally: os.close(fd)
 if mode=='hashes':
  print(json.dumps({'files':len(records),'bytes':total,'blobs':sorted(set(blobs))},separators=(',',':')))
 else:
  digest=hashlib.sha256()
  for row in sorted(records,key=lambda row:row[0].encode('utf-8')):
   digest.update((json.dumps(row,ensure_ascii=False,separators=(',',':'))+'\n').encode('utf-8'))
  print(json.dumps({'sha256':digest.hexdigest(),'files':len(records),'bytes':total},separators=(',',':')))
except Exception:
 sys.stderr.write('input manifest refused\n')
 sys.exit(1)
`;
/** Host-local streaming only: stdout is bounded metadata, never file names, contents or host paths. */
export async function hashExecutorInput(executorArg: Executor, path: string, runner: ProcessRunner = spawnRunner): Promise<InputManifest> {
  const executor = validateExecutor(executorArg), source = directory(path, "executor input path");
  const refuse = () => new Error("executor input manifest: hashing failed; check Python3 and a stable readable regular directory without special files on the executor; the path and its ancestors must not be symlinks; then rerun ares executor inputs hash <dir> <path>");
  let result: ProcessResult;
  try {result = await runOnExecutor(executor, "python3", ["-I", "-S", "-c", INPUT_MANIFEST_SCRIPT, source], runner, {timeoutMs: INPUT_MANIFEST_TIMEOUT_MS, maxOutputBytes: INPUT_MANIFEST_OUTPUT_BYTES});}
  catch {throw refuse();}
  if (result.exitCode !== 0 || result.timedOut || result.truncated || Buffer.byteLength(result.stdout) > INPUT_MANIFEST_OUTPUT_BYTES) throw refuse();
  let raw: unknown; try {raw = JSON.parse(result.stdout);} catch {throw refuse();}
  if (!plain(raw) || Object.keys(raw).some(key => !["sha256", "files", "bytes"].includes(key)) || typeof raw.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(raw.sha256) || !Number.isSafeInteger(raw.files) || Number(raw.files)<0 || Number(raw.files)>INPUT_MANIFEST_FILES || !Number.isSafeInteger(raw.bytes) || Number(raw.bytes)<0) throw refuse();
  return {sha256: raw.sha256, files: raw.files as number, bytes: raw.bytes as number};
}
export const SCREEN_INPUT_BLOB_BYTES = 1_048_576;
/** A pre-execution screen reads the same hardened walk, but reports blob ids only: no names, no contents. */
export async function hashExecutorInputBlobs(executorArg: Executor, path: string, maxFiles: number, runner: ProcessRunner = spawnRunner): Promise<{ files: number; bytes: number; blobs: string[] }> {
  const executor = validateExecutor(executorArg), source = directory(path, "executor input path");
  if (!Number.isSafeInteger(maxFiles) || maxFiles < 1 || maxFiles > INPUT_MANIFEST_FILES) throw new Error(`executor screen: invalid file limit; choose 1..${INPUT_MANIFEST_FILES} files`);
  const refuse = () => new Error(`executor screen: blob list failed; check Python3 and a stable readable regular directory of at most ${maxFiles} files without special files or symlinked ancestors on the executor, or stop screening evaluator inputs through a design change`);
  let result: ProcessResult;
  try {result = await runOnExecutor(executor, "python3", ["-I", "-S", "-c", INPUT_MANIFEST_SCRIPT, source, "hashes", String(maxFiles)], runner, {timeoutMs: INPUT_MANIFEST_TIMEOUT_MS, maxOutputBytes: SCREEN_INPUT_BLOB_BYTES});}
  catch {throw refuse();}
  if (result.exitCode !== 0 || result.timedOut || result.truncated || Buffer.byteLength(result.stdout) > SCREEN_INPUT_BLOB_BYTES) throw refuse();
  let raw: unknown; try {raw = JSON.parse(result.stdout);} catch {throw refuse();}
  if (!plain(raw) || Object.keys(raw).some(key => !["files", "bytes", "blobs"].includes(key)) || !Number.isSafeInteger(raw.files) || Number(raw.files)<0 || Number(raw.files)>maxFiles || !Number.isSafeInteger(raw.bytes) || Number(raw.bytes)<0 || !Array.isArray(raw.blobs) || raw.blobs.length>maxFiles || raw.blobs.some(blob => typeof blob !== "string" || !/^[a-f0-9]{40}$/.test(blob))) throw refuse();
  return {files: raw.files as number, bytes: raw.bytes as number, blobs: raw.blobs as string[]};
}
/** Verify the inputs visible to this run without persisting its host locator or manifest rows. */
export async function verifyExecutorInputs(executor: Executor, protocol: Protocol, runner: ProcessRunner = spawnRunner, run?: string): Promise<Record<string, string>> {
  const inputs = inputsForRun(validateProtocol(protocol), run), verified: [string, string][] = [];
  for (const [name, input] of Object.entries(inputs)) {
    let manifest: InputManifest;
    try { manifest = await hashExecutorInput(executor, input.path!, runner); }
    catch { throw new InputVerificationError(`executor input ${name}: manifest could not be verified; restore the staged directory and rerun ares executor inputs hash <dir> <path> before retrying the attempt`); }
    if (manifest.sha256 !== input.sha256) throw new InputVerificationError(`executor input ${name}: manifest hash mismatch; restore the staged input or update its protocol hash and approve the design before retrying the attempt`);
    verified.push([name, manifest.sha256]);
  }
  return Object.fromEntries(verified);
}
async function step(executor: Executor, name: string, command: string, args: string[], runner: ProcessRunner, options: Omit<ProcessRequest, "command" | "args"> = {}): Promise<ProcessResult> {
  try {
    const result = await runOnExecutor(executor, command, args, runner, options);
    if (result.exitCode !== 0 || result.timedOut || result.truncated) throw failed(executor, name);
    return result;
  } catch { throw failed(executor, name); }
}
export interface ExecutorCheck { finalInputs?: { name: string; state: "declared" | "verified" }[]; inputRuntime?: "python3"; executor: Executor; serverVersion: string; user: string; images: { image: string; available: true }[]; pull: "missing" }
export async function checkExecutor(dir: string, runner: ProcessRunner = spawnRunner, run?: "final"): Promise<ExecutorCheck> {
  requireExperiment(openStudy(dir).study);
  const executor = readExecutor(dir), protocol = readProtocol(dir);
  if (!executor) throw new Error("executor: not configured; run ares executor set <dir> --kind local|ssh [--host ALIAS] --workdir PATH");
  if (!protocol) throw new Error("protocol: missing; run ares protocol <dir> --file PATH before executor check");
  if (protocol.v === 2) {
    const { executionView } = await import("./pipeline.ts");
    for (let index = 1; index < protocol.candidate.stages.length; index++) await checkExecutorInputs(executor, executionView(protocol, index), runner);
    return checkExecutorInputs(executor, executionView(protocol), runner);
  }
  const checked = await checkExecutorInputs(executor, protocol, runner);
  const entries = Object.entries(protocol.inputs ?? {}).filter(([, input]) => input.final === true);
  if (!entries.length) return checked;
  if (run === "final") await verifyExecutorInputs(executor, { ...protocol, inputs: Object.fromEntries(entries) }, runner, run);
  return { ...checked, finalInputs: entries.map(([name]) => ({ name, state: run === "final" ? "verified" : "declared" })) };
}
async function dockerVersion(executor: Executor, runner: ProcessRunner): Promise<string> {
  const version = (await step(executor, "Docker server version", "docker", ["version", "--format", "{{.Server.Version}}"], runner)).stdout.trim();
  if (!/^[0-9]+\.[0-9]+(?:\.[0-9]+)?[A-Za-z0-9.+_-]*$/.test(version) || version.length > 128) throw failed(executor, "Docker server version");
  return version;
}
async function ensureImage(executor: Executor, image: string, runner: ProcessRunner): Promise<void> {
  let present: ProcessResult;
  try { present = await runOnExecutor(executor, "docker", ["image", "inspect", "--format", "{{.Id}}", image], runner); }
  catch { throw failed(executor, "image availability"); }
  if (present.timedOut || present.truncated) throw failed(executor, "image availability");
  if (present.exitCode !== 0) await step(executor, "image pull", "docker", ["pull", image], runner, { timeoutMs: 300_000 });
}

export interface ExecutorCheckRow { name: string; state: "ok" | "failed" | "skipped"; detail: string }
export interface ExecutorCheckReport { checks: ExecutorCheckRow[] }
const PYTHON_RUNTIME = ["-I", "-S", "-c", "import sys; assert sys.version_info.major == 3"];

export async function checkExecutorReport(dir: string, runner: ProcessRunner = spawnRunner, run?: "final"): Promise<ExecutorCheckReport> {
  const checks: ExecutorCheckRow[] = [];
  const check = async (name: string, operation: () => unknown | Promise<unknown>, prerequisite?: string): Promise<boolean> => {
    if (prerequisite) { checks.push({ name, state: "skipped", detail: prerequisite }); return false; }
    try {
      const detail = await operation();
      checks.push({ name, state: "ok", detail: typeof detail === "string" ? detail : "" });
      return true;
    } catch (error) {
      checks.push({ name, state: "failed", detail: error instanceof Error ? error.message : "Check failed" });
      return false;
    }
  };
  requireExperiment(openStudy(dir).study);
  const config: { executor?: Executor; protocol?: NonNullable<ReturnType<typeof readProtocol>> } = {};
  await check("Executor configuration", () => {
    const executor = readExecutor(dir);
    if (!executor) throw new Error("Configure the executor with ares executor set <dir>");
    config.executor = executor;
    return executor.kind;
  });
  await check("Protocol", () => {
    const protocol = readProtocol(dir);
    if (!protocol) throw new Error("Set the protocol with ares protocol <dir> --file PATH");
    config.protocol = protocol;
  });
  const { executor, protocol } = config;
  const connected = !!executor && (executor.kind !== "ssh" || await check("SSH connection", () => step(executor!, "SSH connection", "true", [], runner, { timeoutMs: 10_000 })));
  const unavailable = connected ? undefined : "Executor unavailable";
  if (protocol && (protocol.v === 1 ? Object.keys(protocol.inputs ?? {}).length > 0 : protocol.candidate.stages.some(stage => Object.keys(stage.inputs).length > 0))) {
    await check("Python 3", () => step(executor!, "Python3 input manifest runtime", "python3", PYTHON_RUNTIME, runner), unavailable);
  }
  const docker = await check("Docker server version", () => dockerVersion(executor!, runner), unavailable);
  for (const [name, flag] of [["UID", "-u"], ["GID", "-g"]] as const) {
    await check(name, async () => {
      const value = (await step(executor!, `host ${name.toLowerCase()}`, "id", [flag], runner)).stdout.trim();
      if (!/^[1-9][0-9]{0,9}$/.test(value)) throw failed(executor!, `non-root host ${name.toLowerCase()}`);
      return value;
    }, unavailable);
  }
  if (protocol) {
    const candidates = protocol.v === 1 ? [protocol.candidate.image] : protocol.candidate.stages.map(stage => stage.image);
    for (const image of new Set([...candidates, protocol.evaluator.image])) {
      await check(`Image ${image}`, () => ensureImage(executor!, image, runner), docker ? undefined : "Docker unavailable");
    }
  }
  if (protocol?.v === 1) for (const [name, input] of Object.entries(protocol.inputs ?? {})) {
    if (!input.final) continue;
    await check(`Final input ${name}`, async () => {
      await verifyExecutorInputs(executor!, { ...protocol, inputs: { [name]: input } }, runner, "final");
      return "Manifest verified";
    }, run === "final" ? unavailable : "Declared for final; use ares executor check <dir> --run final to verify");
  }
  return { checks };
}

/** Check a frozen attempt's configuration rather than mutable study files. */
export async function checkExecutorInputs(executor: Executor, protocol: Protocol, runner: ProcessRunner = spawnRunner): Promise<ExecutorCheck> {
  if (Object.keys(protocol.inputs ?? {}).length) await step(executor, "Python3 input manifest runtime", "python3", PYTHON_RUNTIME, runner);
  const version = await dockerVersion(executor, runner);
  const uid = (await step(executor, "host uid", "id", ["-u"], runner)).stdout.trim();
  const gid = (await step(executor, "host gid", "id", ["-g"], runner)).stdout.trim();
  if (!/^[1-9][0-9]{0,9}$/.test(uid) || !/^[1-9][0-9]{0,9}$/.test(gid)) throw failed(executor, "non-root host uid:gid");
  const images: ExecutorCheck["images"] = [];
  for (const image of new Set([protocol.candidate.image, protocol.evaluator.image])) {
    await ensureImage(executor, image, runner);
    images.push({ image, available: true });
  }
  return { ...(Object.keys(protocol.inputs ?? {}).length ? { inputRuntime: "python3" as const } : {}), executor, serverVersion: version, user: `${uid}:${gid}`, images, pull: "missing" };
}

export function executionPathsOverlap(left: string, right: string): boolean {
  const a = canonicalExecutorPath(left), b = canonicalExecutorPath(right);
  return a === b || a.startsWith(b === "/" ? b : `${b}/`) || b.startsWith(a === "/" ? a : `${a}/`);
}
export type Stage = "candidate" | "evaluator";
export interface ContainerPaths { snapshot: string; output: string; evaluator: string; result: string }
export interface ContainerOptions { protocol: Protocol; run?: string; stage: Stage; studyId: string; attemptId: string; user: string; paths: ContainerPaths; seed?: number; gpuDevices?: string[]; name?: string; pipeline?: { name: string; inputRoot: string; seed: boolean } }
export function containerName(studyId: string, attemptId: string, stage: Stage): string {
  if (!/^[a-f0-9]{16}$/.test(attemptId) || !["candidate", "evaluator"].includes(stage)) throw new Error("container identity: invalid attempt or stage; use a 16-hex attempt id and candidate or evaluator stage");
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(studyId)) throw new Error("container identity: invalid study id; use the id from study.json");
  // An attempt id is study-local, so the name must carry the study too or two studies collide on one executor host.
  return `ares-${sha256(`${CONTAINER_NAME_DOMAIN}\0${studyId}\0${attemptId}`).slice(0, 16)}-${stage}`;
}
/** The pipeline stage suffix is part of the launched name; one place keeps the argv and the attempt record identical. */
export function stageContainerName(studyId: string, attemptId: string, stage: Stage, pipelineStage?: string): string {
  const name = containerName(studyId, attemptId, stage);
  if (pipelineStage === undefined) return name;
  if (stage !== "candidate" || !/^[a-z][a-z0-9_-]{0,31}$/.test(pipelineStage)) throw new Error("pipeline container: invalid stage name");
  return `${name}-${pipelineStage}`;
}
/** A stage that was already recorded keeps its own launched name, pipeline suffix included. */
function recordedContainerName(name: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(name)) throw new Error("container identity: invalid recorded name; use the name stored on the attempt stage");
  return name;
}
/** Pure preflight for host input isolation; no hashing, transport or attempt side effects. */
export function validateContainerInputSources(protocol: Protocol, pathsArg: ContainerPaths): void {
  const p = validateProtocol(protocol);
  const paths = Object.fromEntries(Object.entries(pathsArg).map(([key, value]) => [key, directory(value, `container.paths.${key}`)])) as unknown as ContainerPaths;
  const sources = [paths.snapshot, paths.output, paths.evaluator, paths.result], inputs = Object.values(p.inputs ?? {});
  for (const input of inputs) if (sources.some(source => executionPathsOverlap(source, input.path!))) throw new InputConfigurationError("container inputs: source overlaps the attempt workspace; stage inputs in a separate executor directory before retrying");
  for (let a = 0; a < inputs.length; a++) for (let b = a + 1; b < inputs.length; b++) {
    const x = inputs[a]!, y = inputs[b]!;
    if (executionPathsOverlap(x.path!, y.path!) && (x.final !== y.final || !!x.mount.candidate !== !!y.mount.candidate || !!x.mount.evaluator !== !!y.mount.evaluator)) throw new InputConfigurationError("container inputs: overlapping sources expose a stage-private input; stage private inputs in separate directories before retrying");
  }
}
/** Mounts are fixed by stage, never supplied as free-form Docker options. */
export function buildContainerArgs(options: ContainerOptions): string[] {
  const p = validateProtocol(options.protocol), name = options.name === undefined ? stageContainerName(options.studyId, options.attemptId, options.stage, options.pipeline?.name) : recordedContainerName(options.name);
  const seed = options.seed === undefined ? p.seeds[0]! : options.seed;
  if (!Number.isSafeInteger(seed) || !p.seeds.includes(seed)) throw new Error("container seed: undeclared or non-integer; choose a seed from protocol.seeds for ares attempt run --seed N");
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(options.studyId)) throw new Error("study id: invalid label; use the id from study.json");
  if (!/^[1-9][0-9]{0,9}:[1-9][0-9]{0,9}$/.test(options.user)) throw new Error("container user: non-root uid:gid required; use the user reported by ares executor check");
  const paths = Object.fromEntries(Object.entries(options.paths).map(([key, value]) => [key, directory(value, `container.paths.${key}`)])) as unknown as ContainerPaths;
  // Prevent a broad snapshot/output mount from exposing evaluator data or result storage.
  const sources = [paths.snapshot, paths.output, paths.evaluator, paths.result];
  for (let a = 0; a < sources.length; a++) for (let b = a + 1; b < sources.length; b++) {
    const x = sources[a]!, y = sources[b]!;
    if (!x || !y || x === y || x.startsWith(y === "/" ? y : `${y}/`) || y.startsWith(x === "/" ? x : `${x}/`)) throw new Error("container mounts: overlapping sources; use separate snapshot, output, evaluator and result directories");
  }
  validateContainerInputSources(p, paths);
  const inputs = Object.values(inputsForRun(p, options.run));
  const argv = ["run", "--detach", "--pull", "missing", "--name", name, "--label", `ares.study=${options.studyId}`, "--label", `ares.attempt=${options.attemptId}`, "--label", `ares.stage=${options.stage}`,
    "--network", "none", "--read-only", "--tmpfs", "/tmp", "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--user", options.user,
    "--cpus", String(p.limits.cpus), "--memory", `${p.limits.memoryMb}m`, "--pids-limit", String(p.limits.pidsLimit)];
  if (!options.pipeline || options.pipeline.seed) argv.push("--env", `ARES_SEED=${seed}`);
  if (options.gpuDevices !== undefined) {
    const devices = validateGpuDevices(options.gpuDevices, p.limits.gpus);
    if (devices.length) argv.push("--gpus", `"device=${devices.join(",")}"`);
  } else if (p.limits.gpus > 0) argv.push("--gpus", String(p.limits.gpus));
  const mount = (source: string, target: string, readonly: boolean) => argv.push("--mount", `type=bind,src=${source},dst=${target}${readonly ? ",readonly" : ""}`);
  if (options.stage === "candidate") {
    mount(paths.snapshot, "/workspace", true); mount(paths.output, "/out", false);
    argv.push("--workdir", "/workspace");
    for (const [key, value] of Object.entries(p.candidate.env ?? {})) argv.push("--env", `${key}=${value}`);
  } else {
    mount(paths.evaluator, "/eval", true); mount(paths.output, "/candidate", true); mount(paths.result, "/result", false);
    argv.push("--workdir", "/eval");
  }
  if (options.pipeline) {
    const source = directory(options.pipeline.inputRoot, "pipeline inputs");
    if (sources.some(path => executionPathsOverlap(source, path))) throw new Error("pipeline inputs: source overlaps workspace mounts");
    mount(source, "/in", true);
  }
  for (const input of inputs) {
    const target = input.mount[options.stage];
    if (target !== undefined) mount(input.path!, target, true);
  }
  argv.push(p[options.stage].image, ...p[options.stage].command);
  return argv;
}

/** Launch on the executor host; stdio is detached so SSH returns immediately. T3 reconciles deadlines as a backstop. */
export async function startWatchdog(executor: Executor, name: string, wallSeconds: number, runner: ProcessRunner = spawnRunner, containerId?: string): Promise<void> {
  // The caller passes the name the container was launched with, which is the recorded one for older attempts.
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(name)) throw new Error("watchdog container name: invalid; pass the launched container name");
  if (containerId !== undefined && !/^[a-f0-9]{64}$/.test(containerId)) throw new Error("watchdog container id: invalid; use the full id returned by the verified container start");
  if (!Number.isSafeInteger(wallSeconds) || wallSeconds < 1 || wallSeconds > 604_800) throw new Error("watchdog deadline: invalid wallSeconds; use the validated protocol limit (1..604800 seconds)");
  const script = `nohup sh -c ${shellQuote(`sleep ${wallSeconds}; docker kill ${containerId ?? name}`)} </dev/null >/dev/null 2>&1 &`;
  await step(executor, "watchdog start", "sh", ["-c", script], runner);
}

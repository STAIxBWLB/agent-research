import { AsyncLocalStorage } from "node:async_hooks";
import { homedir } from "node:os";

export const PROCESS_CONTEXT_ENV_KEYS = ["AGENTHUB_PEER_ID", "CLAUDECODE", "CLAUDE_CODE_SESSION_ID", "CODEX_THREAD_ID", "PI_SESSION_ID",
  "AMEM_HOME", "AGENTHUB_HOME", "CLAUDE_CONFIG_DIR", "CODEX_HOME", "XDG_CONFIG_HOME", "KIMI_CODE_HOME", "PI_CODING_AGENT_DIR", "QWEN_HOME", "JCODE_HOME"] as const;
export const BASE_ENV_KEYS: readonly string[] = ["PATH", "HOME", "USER", "LOGNAME", "TMPDIR", "SSH_AUTH_SOCK", "DOCKER_HOST", "DOCKER_CONTEXT"];
export const MCP_ENV: readonly string[] = Object.freeze([
  ...BASE_ENV_KEYS, ...PROCESS_CONTEXT_ENV_KEYS,
  "AGENT_SUITE_HOME", "ARES_CONTACT_EMAIL", "S2_API_KEY", "OPENALEX_API_KEY", "KCI_API_KEY", "DOT_REMOTE_GPUS", "VMEM_HOME",
  "LANG", "LC_ALL", "LC_CTYPE",
].sort());

interface Session { cwd: string; env: NodeJS.ProcessEnv }
const session = new AsyncLocalStorage<Session>();

export function mcpEnvironment(env: Readonly<NodeJS.ProcessEnv>): NodeJS.ProcessEnv {
  return Object.freeze(Object.fromEntries(MCP_ENV.flatMap(key => Object.hasOwn(env, key) && env[key] !== undefined ? [[key, env[key]]] : [])));
}
export function withMcpSession<T>(context: Session, operation: () => T): T {
  return session.run(context, operation);
}
export function sessionEnv(): NodeJS.ProcessEnv {
  return session.getStore()?.env ?? process.env;
}
export function sessionCwd(): string {
  return session.getStore()?.cwd ?? process.cwd();
}
export function sessionHome(env: NodeJS.ProcessEnv): string {
  const home = env.HOME?.trim();
  if (home) return home;
  if (session.getStore()) throw new Error("HOME: missing from the MCP session; pass HOME or an explicit AGENTHUB_HOME where supported and reconnect");
  return homedir();
}

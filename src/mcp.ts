import { ResultTooLarge, listen, serve, validArguments, type Handler, type ListenOptions, type ServeOptions, type SessionContext, type Tool } from "@staix/mcp-stdio";
import type { Readable, Writable } from "node:stream";

/** ares options for the shared MCP stdio core (`@staix/mcp-stdio`). The loop, negotiation and validator live in the package. */
export const FRAME_BYTES = 128 * 1024, RESULT_BYTES = 2 * 1024 * 1024;
export const DEFAULT_STRING_LENGTH = 65_536;
export type McpTool = Tool & { annotations: Record<string, boolean> };
/** Ares handlers use their existing runtime closures and ignore the transport's session context. */
export type McpHandler = (args: Parameters<Handler>[0]) => ReturnType<Handler>;
export type McpTransportHandler = Handler;
export type McpSessionContext = SessionContext;
export type McpSocketOptions = Pick<ListenOptions, "socket" | "idleExitMs">;
export interface McpServerOptions { tools: readonly McpTool[]; handlers: Record<string, McpTransportHandler>; input?: Readable; output?: Writable; name?: string; version?: string }
export { validArguments };

const LIMIT_MESSAGE = "result exceeds 2 MiB; narrow filters, lower the list limit or select fewer log streams";

/** Handler failures and over-limit results keep the structured refusal shape ares has always returned. */
export function failureText(error: unknown): string {
  const limit = error instanceof ResultTooLarge;
  const message = limit ? LIMIT_MESSAGE : error instanceof Error ? error.message.slice(0, 500) : "operation failed";
  return JSON.stringify({ refused: true, issues: [{ code: limit ? "LIMIT" : "ERROR", severity: "error", message }] });
}

export function mcpOptions(options: McpServerOptions): ServeOptions {
  return {
    tools: options.tools, handlers: options.handlers, input: options.input, output: options.output,
    name: options.name ?? "ares", version: options.version ?? "unreleased",
    limits: { frameBytes: FRAME_BYTES, resultBytes: RESULT_BYTES, defaultStringLength: DEFAULT_STRING_LENGTH },
    failureText,
  };
}

/** Serve until input ends. stdout carries protocol messages only; nothing else is written to `output`. */
export function serveMcp(options: McpServerOptions): Promise<void> {
  return serve(mcpOptions(options));
}


export function listenMcp(options: McpServerOptions, socket: McpSocketOptions): Promise<void> {
  const { input: _input, output: _output, ...shared } = mcpOptions(options);
  return listen({ ...shared, ...socket });
}

import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { ResultTooLarge, runConformance, runTranscripts, type ServeOptions, type TranscriptCase } from "@staix/mcp-stdio";
import { mcpOptions, RESULT_BYTES } from "../src/mcp.ts";
import { createAresMcp } from "../src/mcp-tools.ts";
import { fakeHttp, searchRoutes } from "./helpers.ts";

// The shared transcripts of @staix/mcp-stdio, replayed against this server's options (#171).
type Case = TranscriptCase & { tools?: ServeOptions["tools"]; frameBytes?: number; handlerNames?: string[]; fixtureKind?: string; resultBytes?: number };
type Options = Omit<ServeOptions, "input" | "output" | "close">;
const fixtures = join(dirname(createRequire(import.meta.url).resolve("@staix/mcp-stdio")), "..", "fixtures", "v1");
const cases = (file: string): Case[] => readFileSync(join(fixtures, file), "utf8").trimEnd().split("\n").map(line => JSON.parse(line) as Case);
const ares = (name = "agent-research", version = "fixture"): Options => {
  const { input: _input, output: _output, ...options } = mcpOptions({ tools: [], handlers: {}, name, version });
  return options;
};
// Divergences the migration avoids: the expected bytes stay the pre-migration `output`.
const avoided = new Set(["agent-research-handler-throw"]);
async function replay(item: Case, options: Options): Promise<void> {
  const expected = avoided.has(item.id) ? { ...item, packageOutput: undefined } : item;
  const [result] = await runTranscripts([expected], options);
  expect(result, item.id).toBeDefined();
  expect(result!.actual, item.id).toBe(result!.expected);
}

test("#171 core.jsonl passes against the package's fixture configuration", async () => {
  const schema = { type: "object", properties: { text: { type: "string" } }, additionalProperties: false };
  const named = { code: "named" };
  const options: Options = {
    name: "fixture", version: "1",
    tools: ["echo", "fail", "named", "large"].map(name => ({ name, description: name, inputSchema: schema })),
    handlers: { echo: args => args, fail: () => { throw new Error("hidden detail"); }, named: () => { throw named; }, large: () => "x".repeat(64) },
    limits: { frameBytes: 512, resultBytes: 32, toolFrameBytes: name => name === "echo" ? 180 : undefined },
    failureText: error => error === named ? "named failure" : error instanceof ResultTooLarge ? "too large" : undefined,
  };
  const all = cases("core.jsonl");
  expect(all.length).toBeGreaterThan(0);
  for (const item of all) await replay(item, options);
});

test("#171 agent-research and agent-research-protocol transcripts pass with the ares options", async () => {
  // The recorded 85-tool snapshot predates #198's explicit object schemas, so a case that only calls a
  // tool replays against the current ares tool table; its expected bytes do not include the table.
  const server = createAresMcp({}, fakeHttp(searchRoutes()).http);
  for (const file of ["agent-research.jsonl", "agent-research-protocol.jsonl"]) {
    for (const item of cases(file)) {
      const tools = item.handlerNames ? server.tools.filter(tool => item.handlerNames!.includes(tool.name)) : item.tools ?? [];
      if (item.handlerNames) expect(tools.map(tool => tool.name), item.id).toEqual(item.handlerNames);
      const handlers = Object.fromEntries((item.handlerNames ?? []).map(name => [name, () => ({ ok: true })]));
      await replay(item, { ...ares(), tools, handlers });
    }
  }
});

test("#171 agent-research-handler transcripts pass; handler throws and over-limit results keep the ares refusal bytes", async () => {
  const all = cases("agent-research-handler.jsonl");
  expect(all.map(item => item.id)).toContain("agent-research-handler-throw");
  for (const item of all) {
    expect(item.resultBytes).toBe(RESULT_BYTES);
    const handler = item.fixtureKind === "handler-throw" ? () => { throw new Error("fixture failure"); }
      : item.fixtureKind === "handler-oversize" ? () => "x".repeat(RESULT_BYTES + 1) : () => ({ ok: true });
    await replay(item, { ...ares(), tools: item.tools ?? [], handlers: { fixture: handler } });
  }
});

test("#171 a non-Error throw keeps the pre-migration 'operation failed' refusal", () => {
  expect(ares().failureText!("boom")).toBe('{"refused":true,"issues":[{"code":"ERROR","severity":"error","message":"operation failed"}]}');
  expect(ares().failureText!(new Error("y".repeat(600)))).toBe(JSON.stringify({ refused: true, issues: [{ code: "ERROR", severity: "error", message: "y".repeat(500) }] }));
});

test("#171 the generated conformance cases pass against the real ares tool table", async () => {
  const server = createAresMcp({}, fakeHttp(searchRoutes()).http);
  const results = await runConformance({ ...ares("ares", "test"), tools: server.tools, handlers: server.handlers });
  expect(results.length).toBeGreaterThan(10);
  expect(results.filter(result => !result.passed).map(result => result.id)).toEqual([]);
});

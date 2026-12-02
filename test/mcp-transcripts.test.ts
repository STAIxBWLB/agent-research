import { expect, test } from "bun:test";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { ResultTooLarge, runConformance, runTranscripts, type ServeOptions, type TranscriptCase } from "@staix/mcp-stdio";
import { failureText, mcpOptions, RESULT_BYTES } from "../src/mcp.ts";
import { createAresMcp } from "../src/mcp-tools.ts";
import { readTextBounded } from "../src/study.ts";
import { fakeHttp, searchRoutes } from "./helpers.ts";

// The shared transcripts of @staix/mcp-stdio, replayed against this server's options (#171).
type Case = TranscriptCase & { tools?: ServeOptions["tools"]; frameBytes?: number; handlerNames?: string[]; fixtureKind?: string; resultBytes?: number };
type Options = Omit<ServeOptions, "input" | "output" | "close">;
const fixtures = join(dirname(createRequire(import.meta.url).resolve("@staix/mcp-stdio")), "..", "fixtures", "v1");
const cases = (file: string): Case[] => readTextBounded(join(fixtures, file), 1024 * 1024).trimEnd().split("\n").map(line => JSON.parse(line) as Case);
const ares = (name = "agent-research", version = "fixture"): Options => {
  const { input: _input, output: _output, ...options } = mcpOptions({ tools: [], handlers: {}, name, version });
  return options;
};
// Divergences the migration avoids: the expected bytes stay the pre-migration `output`.
const avoided = new Set(["agent-research-handler-throw"]);
async function replay(item: Case, options: Options): Promise<void> {
  const expected = avoided.has(item.id) ? { ...item, packageOutput: undefined } : item;
  for (const transport of ["stdio", "socket"] as const) {
    const [result] = await runTranscripts([expected], options, transport);
    expect(result, `${item.id} on ${transport}`).toBeDefined();
    expect(result!.actual, `${item.id} on ${transport}`).toBe(result!.expected);
  }
}

test("core and stateless transcripts pass against the package fixture configuration", async () => {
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
  const stateless = cases("2026-07-28.jsonl");
  expect(stateless.map(item => item.id)).toContain("2026-07-28-unsupported-version-then-initialize");
  for (const item of stateless) {
    await replay(item, { ...options, tools: item.tools ?? options.tools, limits: { frameBytes: 512, resultBytes: 100 } });
  }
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
  expect(failureText("boom")).toBe('{"refused":true,"issues":[{"code":"ERROR","severity":"error","message":"operation failed"}]}');
  expect(failureText(new Error("y".repeat(600)))).toBe(JSON.stringify({ refused: true, issues: [{ code: "ERROR", severity: "error", message: "y".repeat(500) }] }));
});

test("#171 the generated conformance cases pass against the real ares tool table", async () => {
  const server = createAresMcp({}, fakeHttp(searchRoutes()).http);
  const results = await runConformance({ ...ares("ares", "test"), tools: server.tools, handlers: server.handlers });
  expect(results.length).toBeGreaterThan(10);
  expect(results.filter(result => !result.passed).map(result => result.id)).toEqual([]);
});

test.each([
  ["2025-11-25", { study: "fixture" }, { result: { isError: true, content: [{ type: "text", text: "plan: required" }] } }],
  ["2025-06-18", { study: "fixture", plan: { sections: [{ id: "Bad-ID", heading: "Fixture", cites: [] }] } },
    { error: { code: -32602, message: expect.stringContaining("plan.sections[0].id") } }],
] as const)("#171 %s refuses invalid tool inputs before dispatch", async (protocolVersion, args, expected) => {
  const name = "ares_paper_plan_set";
  const server = createAresMcp({}, fakeHttp(searchRoutes()).http);
  const tool = server.tools.find(tool => tool.name === name)!;
  let calls = 0;
  const input = [
    { id: 1, method: "initialize", params: { protocolVersion, capabilities: {}, clientInfo: {} } },
    { method: "notifications/initialized" },
    { id: 2, method: "tools/call", params: { name, arguments: args } },
  ].map(message => JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n").join("");
  const [result] = await runTranscripts([{ id: protocolVersion, input, output: "" }], {
    ...ares(), tools: [tool], handlers: { [name]: () => { calls++; return { ok: true }; } },
  });
  const [initialized, rejected] = result!.actual.trimEnd().split("\n").map(line => JSON.parse(line));
  expect(initialized).toMatchObject({ id: 1, result: { protocolVersion } });
  expect(rejected).toMatchObject({ id: 2, ...expected });
  expect(calls).toBe(0);
});

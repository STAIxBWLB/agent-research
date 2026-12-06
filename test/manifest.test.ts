import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { PassThrough } from "node:stream";
import { version } from "../package.json";
import { COMMANDS } from "../src/commands-table.ts";
import * as ops from "../src/commands.ts";
import { run } from "../src/cli.ts";
import { ARES_TOOLS, createAresMcp } from "../src/mcp-tools.ts";
import { serveMcp } from "../src/mcp.ts";
import { readTextBounded } from "../src/study.ts";
import { MCP_ENV, mcpEnvironment } from "../src/session.ts";
import { fakeHttp } from "./helpers.ts";

test("manifest CLI and MCP publish the package version, all commands and implemented format versions without I/O", async () => {
  const expected = ops.manifest();
  expect(expected.v).toBe(1); expect(expected.version).toBe(version);
  expect(expected.commands).toEqual(COMMANDS.map(({ name, usage }) => ({ name, usage })));
  expect(expected.mcp).toEqual({ server: "ares", shared: true, env: [...MCP_ENV], tools: ARES_TOOLS.map(tool => ({ name: tool.name, readOnly: tool.annotations.readOnlyHint === true && tool.annotations.openWorldHint !== true })) });
  expect(expected.formats).toEqual({ manifest: 1, harnessRound: 1, lessonProposal: 1, harnessTransition: 1, harnessStream: 1, harnessExperience: 1, harnessFixtureProjection: 1, study: 2, paperEvidence: 4, paperPlan: 4, paperRender: 1, structuredRubric: 1, rubricJudgment: 1, rendererConfig: 1, skillProposal: 2, studyRegistry: 1, watchConfig: 1, studyPlan: 1, ledgerEvent: 1, experimentProtocol: 2, protocolScreen: 1, experimentSelection: 2, selectionCalibration: 1, pairedStatistics: 1, experimentFinalSeeds: 1, ablateResult: 1, finalResult: 1, investigateResult: 1, ideaCategories: 1, ideaReport: 1, lineageAggregation: 1, executor: 1, experimentAttempt: 3, studyBundle: 1, studyStream: 1 });
  const forbidden = async () => { throw new Error("manifest must not start a process"); };
  const cli = await run(["manifest", "--json"], {}, { http: fakeHttp([]).http, runner: forbidden });
  expect(cli.code).toBe(0); expect(JSON.parse(cli.text)).toEqual(expected);
  const server = createAresMcp({}, fakeHttp([]).http, { runner: forbidden });
  const tool = ARES_TOOLS.find(tool => tool.name === "ares_manifest")!;
  expect(tool.annotations).toEqual({ readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
  const input = new PassThrough(), output = new PassThrough(), chunks: string[] = [];
  output.on("data", chunk => chunks.push(String(chunk)));
  const done = serveMcp({ ...server, input, output });
  for (const frame of [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "synthetic", version: "1" } } },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "ares_manifest", arguments: {} } },
  ]) input.write(JSON.stringify(frame) + "\n");
  input.end(); await done;
  const reply = chunks.join("").split("\n").filter(Boolean).map(line => JSON.parse(line)).find(reply => reply.id === 2);
  expect(reply.error).toBeUndefined(); expect(JSON.parse(reply.result.content[0].text)).toEqual(expected);
  // A caller cannot alter later discovery results by modifying a returned manifest.
  expected.commands.length = 0; Object.assign(expected.formats, { study: 999 });
  expected.mcp.tools[0]!.name = "changed"; expected.mcp.tools[0]!.readOnly = false; expected.mcp.tools.length = 0;
  expect(ops.manifest().commands.length).toBe(COMMANDS.length); expect(ops.manifest().formats.study).toBe(2);
  expect(ops.manifest().mcp.tools).toEqual(ARES_TOOLS.map(tool => ({ name: tool.name, readOnly: tool.annotations.readOnlyHint === true && tool.annotations.openWorldHint !== true })));
});

test("manifest names a bounded UTF-8 instruction block without dotfiles markers", () => {
  const { instructionBlock } = ops.manifest();
  expect(instructionBlock).toBe("src/instructions.md");
  const text = readTextBounded(fileURLToPath(new URL(`../${instructionBlock}`, import.meta.url)), 1024 * 1024);
  expect(text).toStartWith("## Research\n");
  expect(text).toContain("read ares_playbook first");
  expect(text).not.toMatch(/<!--\s*dotfiles:/);
});

test("manifest rejects positional arguments and unsupported options", async () => {
  await expect(run(["manifest", "/synthetic"])).rejects.toThrow("usage:");
  await expect(run(["manifest", "--file", "synthetic"])).rejects.toThrow("unknown or repeated option");
});


test("manifest read-only grants exclude every open-world tool, including executor log reads", () => {
  const tools = ops.manifest().mcp.tools;
  expect(tools.map(tool => tool.name)).toEqual(ARES_TOOLS.map(tool => tool.name));
  for (const tool of ARES_TOOLS) expect(tools.find(row => row.name === tool.name)!.readOnly).toBe(tool.annotations.readOnlyHint === true && tool.annotations.openWorldHint !== true);
  for (const tool of ARES_TOOLS.filter(tool => tool.annotations.openWorldHint === true)) expect(tools.find(row => row.name === tool.name)!.readOnly).toBe(false);
  for (const name of ["ares_archive", "ares_lit_search", "ares_lit_verify", "ares_executor_check", "ares_attempt_run", "ares_attempt_cancel", "ares_attempt_reconcile", "ares_plan_control"]) {
    expect(tools.find(tool => tool.name === name)?.readOnly).toBe(false);
  }
  expect(tools.find(tool => tool.name === "ares_status")?.readOnly).toBe(true);
  expect(tools.find(tool => tool.name === "ares_lessons")?.readOnly).toBe(false);
  expect(tools.find(tool => tool.name === "ares_attempt_logs")?.readOnly).toBe(false);
});


test("manifest env is the same allowlist enforced on each transport session", () => {
  const { env } = ops.manifest().mcp;
  const supplied = Object.fromEntries(env.map(key => [key, "fixture"]));
  expect(new Set(env).size).toBe(env.length);
  expect(mcpEnvironment({ ...supplied, UNDECLARED_FIXTURE_KEY: "ignored" })).toEqual(supplied);
});

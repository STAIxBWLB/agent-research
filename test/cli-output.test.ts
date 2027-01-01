import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { expect, test } from "bun:test";
import { join } from "node:path";
import { ROLE_SGR, cellWidth, paint } from "@staix/cli-output";
import { status } from "../src/commands.ts";
import { readTextBounded, STUDY_BYTES } from "../src/study.ts";
import { tempDir } from "./helpers.ts";

const cli = join(import.meta.dir, "..", "bin", "ares.js");
const esc = ROLE_SGR.header[0]!;
const utf8 = { LANG: "C.UTF-8" };
function invoke(args: string[], overrides: NodeJS.ProcessEnv = {}) {
  const env = { PATH: process.env.PATH, ...utf8, ...overrides };
  const result = Bun.spawnSync([process.execPath, cli, ...args], { env, stdout: "pipe", stderr: "pipe" });
  return { stdout: result.stdout.toString(), stderr: result.stderr.toString(), code: result.exitCode };
}

test("status color and ASCII policy, stable JSON bytes and pipe width", () => {
  const dir = join(tempDir(), "study");
  expect(invoke(["init", dir, "--question", "Study question"]).code).toBe(0);
  const result = invoke(["status", dir, "--color=auto"], { NO_COLOR: "1", FORCE_COLOR: "1" });
  expect(result.code).toBe(0);
  expect(result.stderr).toBe("");
  expect(result.stdout).not.toContain(esc);
  expect(result.stdout.split("\n").slice(0, 7)).toEqual([
    " ares Status", "", "▸ Study",
    "  Question:  Study question",
    "  Mode:      survey",
    "  Scope:     Unset",
    "",
  ]);
  const colored = invoke(["status", dir, "--color=always"], { NO_COLOR: "1" });
  expect(colored.stdout.split("\n")[0]).toBe(paint([{ text: " ares Status", role: "header" }], true));
  expect(colored.stdout).toContain(ROLE_SGR.section);
  expect(invoke(["status", dir], { FORCE_COLOR: "1" }).stdout).toBe(colored.stdout);
  const json = invoke(["status", dir, "--json", "--color=always"], { FORCE_COLOR: "1" });
  expect(json).toEqual({ stdout: JSON.stringify(status(dir)) + "\n", stderr: "", code: 0 });
  expect(json.stdout).not.toContain(esc);
  const narrow = invoke(["status", dir], { LANG: "C", COLUMNS: "80" });
  expect(narrow.stdout).toContain("> Gates (");
  for (const line of narrow.stdout.split("\n")) expect(cellWidth(line)).toBeLessThanOrEqual(80);
  expect(invoke(["gate", "list", dir]).stdout).toContain("ares Gate list");
  expect(invoke(["autonomy", "show", dir]).stdout).toContain("ares Autonomy show");
});

test("an option value outside its set or range is a usage error in text and JSON", () => {
  const dir = join(tempDir(), "study"); expect(invoke(["init", dir, "--question", "Synthetic question"]).code).toBe(0);
  const search = ["lit", "search", dir, "query"], cases: [string[], string][] = [
    [[...search, "--source", ""], "--source: openalex, s2, arxiv, kci or all"], [[...search, "--source", "unknown"], "--source: openalex, s2, arxiv, kci or all"],
    [[...search, "--intent", "unknown"], "--intent: unknown query intent"], [[...search, "--limit", "51"], "--limit: 1..50"], [[...search, "--year-from", "999"], "--year-from: year 1000..2100"],
    [[...search, "--source", "kci", "--limit", "51"], "--limit: 1..50"], [[...search, "--source", "kci", "--year-from", "999"], "--year-from: year 1000..2100"],
    [["lit", "list", dir, "--status", ""], "--status: new, included or excluded"], [["lit", "list", dir, "--status", "unknown"], "--status: new, included or excluded"], [["lit", "list", dir, "--limit", "501"], "--limit: 1..500"],
    [["watch", "show", dir, "--limit", "0"], "--limit: 1..500"], [["watch", "show", dir, "--limit", "501"], "--limit: 1..500"],
  ];
  // The same refusal without a study: option values are checked before it is opened.
  const missing = join(tempDir(), "missing");
  for (const [args, message] of cases) for (const extra of [[], ["--json"], null]) {
    const refused = invoke(extra ? [...args, ...extra] : args.map(arg => arg === dir ? missing : arg));
    expect(refused).toMatchObject({ code: 2, stdout: "" });
    expect(refused.stderr).toContain(message); expect(refused.stderr).toContain("\nUsage: ares ");
  }
  const noScope = invoke(search); expect(noScope.code).toBe(1); expect(noScope.stderr).not.toContain("Usage: ares ");
  mkdirSync(join(dir, "literature"), { recursive: true }); writeFileSync(join(dir, "literature", "watch.json"), '{"v":2}\n');
  expect(invoke(["watch", "show", dir, "--limit", "501"])).toMatchObject({ code: 2, stderr: expect.stringContaining("--limit: 1..500") });
  expect(invoke(["watch", "show", dir])).toMatchObject({ code: 1, stderr: expect.stringContaining("unsupported version") });
});

test("init refuses an empty or unknown mode or autonomy and creates nothing", () => {
  const parent = tempDir(), dir = join(parent, "study"), init = ["init", dir, "--question", "Synthetic question"];
  for (const [option, message] of [["--mode", "--mode: survey or experiment"], ["--autonomy", "--autonomy: auto, gates, copilot or step"]] as const)
    for (const value of ["", "unknown"]) for (const extra of [[], ["--json"]]) {
      const refused = invoke([...init, option, value, ...extra]);
      expect(refused).toMatchObject({ code: 2, stdout: "" });
      expect(refused.stderr).toContain(message); expect(refused.stderr).toContain("\nUsage: ares init ");
      expect(readdirSync(parent)).toEqual([]);
    }
  expect(invoke(init).code).toBe(0);
  expect(JSON.parse(readTextBounded(join(dir, "study.json"), STUDY_BYTES))).toMatchObject({ v: 1, mode: "survey", autonomy: "gates" });
});

test("usage and operational failures stay on stderr and preserve the next step", () => {
  const missing = join(tempDir(), "missing");
  const operational = invoke(["status", missing]);
  expect(operational.code).toBe(1);
  expect(operational.stdout).toBe("");
  expect(operational.stderr).toStartWith("ares: ");
  expect(operational.stderr).toContain("\n  → ares init first");
  for (const args of [["missing-command"], ["status"], ["status", missing, "--bad"], ["status", missing, "--color=bad"]]) {
    const usage = invoke(args);
    expect(usage.code).toBe(2);
    expect(usage.stdout).toBe("");
    expect(usage.stderr).toStartWith("ares: ");
    expect(usage.stderr).toContain("\nUsage: ares ");
  }

  const dir = join(tempDir(), "study");
  expect(invoke(["init", dir, "--question", "Study question"]).code).toBe(0);
  const next = invoke(["watch", "run", dir], { LANG: "C" });
  expect(next.code).toBe(1);
  expect(next.stdout).toBe("");
  expect(next.stderr).toContain("\n  -> ares watch set");
});

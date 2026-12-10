import { expect, test } from "bun:test";
import { readdirSync, readlinkSync } from "node:fs";
import { join } from "node:path";
import * as ops from "../src/commands.ts";
import { COMMANDS } from "../src/commands-table.ts";
import { run } from "../src/cli.ts";
import type { ProcessRequest, ProcessRunner } from "../src/exp/executor.ts";
import { readBytesBounded } from "../src/study.ts";
import { fakeHttp, fakeRunner } from "./helpers.ts";
import { setup as archiveStudy } from "./archive-fixture.ts";
import { ARX, study as cardStudy } from "./card-reuse-fixture.ts";
import { composition, contrast, decision, fixture as harnessStudy, ref, source, view } from "./harness-transition-fixture.ts";
import { existing, fakeVault, study as refsStudy } from "./lit-export-refs-fixture.ts";
import { refs, study as retentionStudy, transport } from "./retention-command-fixture.ts";

function snapshot(dir: string): unknown[] {
  return readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)).map(entry => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return [entry.name, "dir", snapshot(path)];
    if (entry.isSymbolicLink()) return [entry.name, "link", readlinkSync(path)];
    if (!entry.isFile()) throw new Error(`Unexpected study entry: ${path}`);
    return [entry.name, "file", Buffer.from(readBytesBounded(path, 64 * 1024 * 1024)).toString("base64")];
  });
}

interface Scenario {
  dir: string;
  args?: string[];
  input?: unknown;
  runner?: ProcessRunner;
  check?: (result: Record<string, unknown>, requests: ProcessRequest[]) => void;
}

const scenarios: Record<string, () => Promise<Scenario>> = {
  "retention prune": async () => {
    const dir = await retentionStudy(), fake = transport();
    return {
      dir, input: refs, runner: fake.runner,
      check(result, requests) {
        expect(requests.map(request => request.command)).toEqual(["python3"]);
        expect(result.pruned).toBe(0);
        expect(fake.requests).toHaveLength(1);
        expect(fake.requests[0]).toMatchObject({ op: "prune", refs });
        expect(fake.requests[0]).not.toHaveProperty("fingerprint");
      },
    };
  },
  "harness close": async () => {
    const { dir } = await harnessStudy("auto");
    return { dir, args: ["round-one"], input: decision(dir) };
  },
  "harness adopt": async () => {
    const { dir, ctx } = await harnessStudy();
    await ops.harnessContrast(dir, "round-one", contrast(dir), ctx);
    await ops.harnessCompose(dir, "round-one", composition(dir, source("candidate").guidanceHash), ctx);
    return { dir, args: ["round-one"], input: {
      v: 1, id: "adopt-identical-successor", fingerprint: view(dir).transitions.fingerprint,
      decision: "adopt", arm: "successor", reason: "Synthetic reuse of identical executed guidance",
      checks: [ref(dir, "candidate")], independentCheck: { state: "unavailable", source: { kind: "unavailable", refs: [] } },
    } };
  },
  "archive": async () => ({ dir: await archiveStudy() }),
  "lit card export": async () => {
    const { dir, ctx } = await cardStudy();
    await ops.card(dir, ARX, { summary: "Synthetic summary.", claims: ["Synthetic claim."], datasets: "Synthetic dataset." }, ctx);
    return { dir, args: [ARX, "--vault", "test-vault"] };
  },
  "lit export-refs": async () => {
    const { dir } = await refsStudy(), vault = fakeVault({ "arxiv-ref.md": existing("arxiv_id", "2502.04321") });
    return {
      dir, args: ["--vault", "test-vault"], runner: vault.runner,
      check(_result, requests) {
        expect(requests.length).toBeGreaterThan(0);
        for (const { command, args: [verb, subcommand] } of requests) {
          expect(command).toBe("vmem");
          expect(verb === "search" || verb === "show" || (verb === "vaults" && subcommand === "list")).toBe(true);
        }
      },
    };
  },
};

const commands = COMMANDS.filter(row => "--confirm" in row.options).map(row => row.name);
test("every --confirm command has a preview scenario", () => {
  expect(Object.keys(scenarios).sort()).toEqual([...commands].sort());
});

test.each(commands)("unconfirmed %s previews without changing study bytes", async name => {
  const scenario = await scenarios[name]!();
  const before = snapshot(scenario.dir), http = fakeHttp([]);
  const blockedRunner = fakeRunner([]).runner, requests: ProcessRequest[] = [];
  const { dir, args = [], input } = scenario;
  const invocation = [...name.split(" "), dir, ...args, ...(input === undefined ? [] : ["--file", "-"]), "--json"];
  const output = await run(invocation, {}, {
    http: http.http,
    runner(request) {
      requests.push(request);
      return (scenario.runner ?? blockedRunner)(request);
    },
    readStdin: async () => JSON.stringify(input),
  });
  expect(output.code).toBe(0);
  const result = JSON.parse(output.text) as Record<string, unknown>;
  expect(result.fingerprint).toMatch(/^[a-f0-9]{64}$/);
  expect(snapshot(dir)).toEqual(before);
  expect(http.requested).toEqual([]);
  if (scenario.check) scenario.check(result, requests);
  else expect(requests).toEqual([]);
});

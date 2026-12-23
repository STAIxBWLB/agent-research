import { expect, spyOn, test } from "bun:test";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { changes, mask, runMcp, sh, snapshot } from "../scripts/aot-measure.ts";
import { compileCommand } from "../scripts/aot-build.ts";
import * as compiled from "../src/compiled.ts";
import * as study from "../src/study.ts";
import { producerSemantics, PRODUCER_SOURCES } from "../src/exp/reuse-runtime.ts";
import { tempDir } from "./helpers.ts";

function fixture() {
  const root = realpathSync(tempDir());
  return { root, repo: root, env: { HOME: root, AGENTHUB_HOME: join(root, "hub") }, studyId: "fixture-id" };
}

test("AOT equivalence preserves playbook polling limits", () => {
  const fx = fixture();
  expect(mask("1 s to 30 s", fx, "jit")).not.toBe(mask("1 s to 90 s", fx, "aot"));
});

test("AOT output and files must not leak virtual paths, even outside the package root", () => {
  const fx = fixture();
  expect(() => mask("/$bunfs/root/a", fx, "aot")).toThrow("/$bunfs");
  writeFileSync(join(fx.root, "output"), "/$bunfs/other");
  expect(() => snapshot(fx, "aot")).toThrow("/$bunfs");
});

test("a FIFO written by one variant is a difference without opening it", () => {
  const fx = fixture(), before = snapshot(fx, "aot");
  expect(sh(["mkfifo", "pipe"], fx.root).status).toBe(0);
  expect(changes(before, snapshot(fx, "aot"))).toEqual(["<FX>/pipe=special:10000"]);
});

test("only producer sources are embedded and a missing compiled source names the npm remedy", () => {
  const fx = fixture();
  expect(PRODUCER_SOURCES).toHaveLength(8);
  expect(compileCommand(join(fx.root, "ares")).slice(3, -2)).toEqual(
    PRODUCER_SOURCES.flatMap(file => ["--asset", "src/exp/" + file]));
  const build = spyOn(compiled, "compiledBuild").mockReturnValue(true);
  const read = spyOn(study, "readBytesBounded").mockImplementation(() => { throw new Error("missing"); });
  try {
    expect(producerSemantics()).toEqual({ reason: "compiled-producer-source-unavailable-use-npm-entry" });
    build.mockReturnValue(false);
    expect(producerSemantics()).toEqual({ reason: "producer-source-unavailable" });
  } finally { read.mockRestore(); build.mockRestore(); }
});

for (const kind of ["cli", "mcp"]) test(`${kind} deadline reaps a silent child that ignores SIGTERM`, async () => {
  const stage = realpathSync(tempDir()), fx = fixture(), exe = join(stage, "run", "ares");
  mkdirSync(join(stage, "run"));
  // The finite sleep also bounds a broken implementation with no deadline.
  writeFileSync(exe, "#!/bin/sh\ntrap '' TERM\necho $$ > pid\nexec /bin/sleep 6\n", { mode: 0o700 });
  const start = performance.now();
  if (kind === "cli") expect(() => sh([exe, "playbook"], fx.root, fx.env, 400)).toThrow("playbook");
  else await expect(runMcp(stage, fx, "aot", 400)).rejects.toThrow("initialize");
  expect(performance.now() - start).toBeLessThan(4000);
  const pid = Number(study.readTextBounded(join(fx.root, "pid"), 32));
  expect(pid).toBeGreaterThan(1);
  expect(() => process.kill(pid, 0)).toThrow(/ESRCH|No such process/i);
}, 10000);

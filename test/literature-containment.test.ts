import { expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, readdirSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as ops from "../src/commands.ts";
import { run } from "../src/cli.ts";
import { commit, readTextBounded } from "../src/study.ts";
import { createAresMcp } from "../src/mcp-tools.ts";
import { candidatesPath } from "../src/lit/candidates.ts";
import { watchPath } from "../src/lit/watch.ts";
import { fakeHttp, ok, tempDir } from "./helpers.ts";

const id = "doi:10.0000/synthetic-alpha";
const config = { v: 1, queries: [{ id: "alpha", query: "synthetic", source: "openalex" }] };
const actor = { kind: "person" as const };
const ledger = (dir: string) => readTextBounded(join(dir, "ledger.jsonl"), 65_536);
async function study() {
  const dir = tempDir(), fake = fakeHttp([["https://api.openalex.org/works", ok(JSON.stringify({
    results: [{ title: "Synthetic paper", doi: "https://doi.org/10.0000/synthetic-alpha", publication_year: 2024, authorships: [] }],
  }))]]);
  const ctx = { actor, http: fake.http };
  ops.init(dir, { question: "Synthetic study", autonomy: "auto" }, ctx);
  await ops.scope(dir, { question: "Synthetic study" }, ctx);
  return { dir, ctx, fake };
}

test("AC1: lit list, flow, screen and both watch operations refuse a linked literature directory", async () => {
  const source = await study(), target = await study();
  await ops.watchSet(target.dir, config, target.ctx);
  await ops.watchRun(target.dir, target.ctx);
  const link = join(source.dir, "literature");
  renameSync(link, join(source.dir, "original-literature"));
  symlinkSync(join(target.dir, "literature"), link);
  const targetNames = readdirSync(join(target.dir, "literature")).sort();
  const before = [ledger(source.dir), ledger(target.dir), ...[candidatesPath(target.dir), watchPath(target.dir)].map(file => readTextBounded(file, 65_536))];
  const input = join(source.dir, "watch-input.json");
  writeFileSync(input, JSON.stringify({ ...config, rubric: "different from the target" }));
  const commandArgs = [["lit", "list", source.dir], ["lit", "flow", source.dir], ["lit", "screen", source.dir, id, "--include", "--reason", "fixture"],
    ["watch", "run", source.dir], ["watch", "set", source.dir, "--file", input]];
  for (const args of commandArgs)
    await expect(run(args, {}, { http: source.ctx.http })).rejects.toThrow("literature must be a readable physical directory and cannot be a link or special file; restore physical directories and retry");
  const mcp = createAresMcp({}, source.ctx.http);
  await expect(Promise.resolve().then(() => mcp.handlers.ares_watch_run!({ study: source.dir }))).rejects.toThrow("restore physical directories");
  expect(source.fake.requested).toHaveLength(0);
  expect(lstatSync(link).isSymbolicLink()).toBe(true);
  expect(readdirSync(join(target.dir, "literature")).sort()).toEqual(targetNames);
  expect([ledger(source.dir), ledger(target.dir), ...[candidatesPath(target.dir), watchPath(target.dir)].map(file => readTextBounded(file, 65_536))]).toEqual(before);
  expect(existsSync(join(source.dir, ".ares.lock"))).toBe(false);
});

test("AC2: a fresh physical literature directory is created and preserves watch and candidate operations", async () => {
  const f = await study(), path = join(f.dir, "literature");
  renameSync(path, join(f.dir, "original-literature"));
  expect(existsSync(path)).toBe(false);
  expect(ops.list(f.dir, {}).total).toBe(0);
  expect(ops.flow(f.dir)).toMatchObject({ unique: 0 });
  expect(ops.watchShow(f.dir).config).toBeNull();
  await ops.watchSet(f.dir, config, f.ctx);
  expect(lstatSync(path).isDirectory()).toBe(true);
  await ops.watchRun(f.dir, f.ctx);
  await ops.screen(f.dir, [id], "include", "fixture", f.ctx);
  expect(ops.list(f.dir, {}).candidates).toMatchObject([{ id, status: "included" }]);
  expect(ops.flow(f.dir)).toMatchObject({ unique: 1, included: 1 });
  expect(await ops.watchSet(f.dir, config, f.ctx)).toMatchObject({ changed: false });
});

test("commit preflights every literature path and refuses links in parents or the final component", async () => {
  const f = await study(), dir = join(f.dir, "literature"), other = tempDir(), outside = join(other, "outside.json");
  mkdirSync(dir, { recursive: true });
  writeFileSync(outside, "original");
  symlinkSync(outside, candidatesPath(f.dir));
  symlinkSync(join(other, "missing.json"), watchPath(f.dir));
  expect(() => ops.list(f.dir, {})).toThrow("candidates.json holds a link or special file");
  await expect(ops.watchSet(f.dir, config, f.ctx)).rejects.toThrow("watch.json holds a link or special file");
  symlinkSync(other, join(dir, "nested"));
  const earlier = join(f.dir, "safe.json");
  const before = ledger(f.dir);
  for (const unsafe of [candidatesPath(f.dir), join(dir, "nested", "outside.json")]) {
    expect(() => commit(f.dir, [[earlier, "unwritten", 128], [unsafe, "new", 128]], [{ actor, type: "fixture", data: {} }])).toThrow("restore");
    expect(existsSync(earlier)).toBe(false);
    expect(ledger(f.dir)).toBe(before);
    expect(readTextBounded(outside, 128)).toBe("original");
  }
});

import { expect, test } from "bun:test";
import { appendFileSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as ops from "../src/commands.ts";
import { run } from "../src/cli.ts";
import { createAresMcp } from "../src/mcp-tools.ts";
import { readLedger } from "../src/study.ts";
import { tempDir } from "./helpers.ts";

const ctx = { actor: { kind: "person" as const } };
function study() {
  const dir = tempDir();
  ops.init(dir, { question: "Synthetic regression study", mode: "experiment", autonomy: "auto" }, ctx);
  return dir;
}
const item = (id: string, input: unknown = { prompt: `synthetic case ${id}` }, extra: Record<string, unknown> = {}) => ({ id, input, target: { pass: true }, tags: ["timeout"], ...extra });

test("AC1: add refuses secrets, host paths, URLs and env values with nothing written", async () => {
  const dir = study();
  const before = readLedger(dir);
  const bad: [unknown, string][] = [
    [item("a", "read /etc/synthetic/config"), "absolute path"],
    [item("b", { note: "C:\\synthetic\\file" }), "absolute path"],
    [item("c", "token sk-SYNTHETICsynthetic0123456789"), "key-like token"],
    [item("d", "see https://example.invalid/x"), "url"],
    [item("e", "SYNTHETIC_TOKEN=abc"), "env value"],
    [item("f", { "~/synthetic": 1 }), "absolute path"],
    [item("g", "ok", { sourceRef: { path: "/var/synthetic" } }), "absolute path"],
  ];
  for (const [value, marker] of bad) await expect(ops.datasetAdd(dir, "regressions", [item("ok"), value], ctx)).rejects.toThrow(marker);
  for (const [value, message] of [[{ input: 1 }, "needs an id"], [{ id: "x" }, "no input"], [{ id: "x", input: 1, addedAt: "t" }, "unknown field addedAt"], [item("x", 1, { tags: ["Bad Tag"] }), "tags"]] as const)
    await expect(ops.datasetAdd(dir, "regressions", value, ctx)).rejects.toThrow(message);
  await expect(ops.datasetAdd(dir, "Bad_Name", item("x"), ctx)).rejects.toThrow("dataset name");
  expect(readLedger(dir)).toEqual(before);
  expect(ops.datasetList(dir)).toEqual({ datasets: [] });
});

test("AC1: add dedupes by id, conflicting ids refuse, and freeze pins a SHA-256 verified on later reads", async () => {
  const dir = study();
  const first = await ops.datasetAdd(dir, "regressions", [item("case-1"), item("case-2"), item("case-1")], ctx);
  expect(first).toMatchObject({ name: "regressions", added: 2, skipped: 1, count: 2 });
  const again = await ops.datasetAdd(dir, "regressions", item("case-2"), ctx);
  expect(again).toMatchObject({ added: 0, skipped: 1, count: 2, sha256: first.sha256 });
  await expect(ops.datasetAdd(dir, "regressions", item("case-2", "different"), ctx)).rejects.toThrow("already exists with different content");
  expect(readLedger(dir).filter(e => e.type === "dataset.added")).toHaveLength(1);

  const frozen = await ops.datasetFreeze(dir, "regressions", ctx);
  expect(frozen).toMatchObject({ name: "regressions", count: 2, sha256: first.sha256, changed: true });
  expect(readLedger(dir).at(-1)).toMatchObject({ type: "dataset.frozen", data: { name: "regressions", count: 2, sha256: first.sha256 } });
  expect(await ops.datasetFreeze(dir, "regressions", ctx)).toMatchObject({ changed: false });
  expect(readLedger(dir).filter(e => e.type === "dataset.frozen")).toHaveLength(1);
  await expect(ops.datasetAdd(dir, "regressions", item("case-3"), ctx)).rejects.toThrow("is frozen");
  expect(ops.datasetShow(dir, "regressions")).toMatchObject({ frozen: true, count: 2, items: [{ id: "case-1", tags: ["timeout"] }, { id: "case-2" }] });

  const path = join(dir, "datasets", "regressions.jsonl");
  appendFileSync(path, readFileSync(path, "utf8").split("\n")[0]!.replace("case-1", "case-9") + "\n");
  expect(() => ops.datasetShow(dir, "regressions")).toThrow("changed since dataset freeze");
  expect(() => ops.datasetList(dir)).toThrow("changed since dataset freeze");
});

test("unfrozen reads refuse malformed or linked files; missing frozen files refuse", async () => {
  const dir = study();
  await ops.datasetAdd(dir, "one", item("x"), ctx);
  await ops.datasetFreeze(dir, "one", ctx);
  mkdirSync(join(dir, "datasets"), { recursive: true });
  writeFileSync(join(dir, "datasets", "two.jsonl"), "not json\n");
  expect(() => ops.datasetShow(dir, "two")).toThrow("not JSON");
  symlinkSync(join(dir, "datasets", "one.jsonl"), join(dir, "datasets", "three.jsonl"));
  expect(() => ops.datasetShow(dir, "three")).toThrow("linked");
  await expect(ops.datasetFreeze(dir, "missing", ctx)).rejects.toThrow("does not exist");
  writeFileSync(join(dir, "datasets", "one.jsonl"), "");
  expect(() => ops.datasetShow(dir, "one")).toThrow("changed since dataset freeze");
});

test("CLI and MCP reach the same dataset operations", async () => {
  const dir = study(), input = join(tempDir(), "items.json");
  writeFileSync(input, JSON.stringify([item("cli-1")]));
  const added = await run(["dataset", "add", dir, "regressions", "--file", input, "--json"]);
  expect(JSON.parse(added.text)).toMatchObject({ added: 1, count: 1 });
  const server = createAresMcp({});
  await expect(server.handlers.ares_dataset_add!({ study: dir, name: "regressions", items: [item("mcp-1")] })).resolves.toMatchObject({ added: 1, count: 2 });
  const frozen = await server.handlers.ares_dataset_freeze!({ study: dir, name: "regressions" }) as { sha256: string };
  const listed = await run(["dataset", "list", dir, "--json"]);
  expect(JSON.parse(listed.text)).toEqual({ datasets: [{ name: "regressions", count: 2, sha256: frozen.sha256, frozen: true }] });
  await expect(Promise.resolve(server.handlers.ares_dataset_show!({ study: dir, name: "regressions" }))).resolves.toMatchObject({ count: 2, frozen: true });
  const shown = await run(["dataset", "show", dir, "regressions", "--json"]);
  expect(JSON.parse(shown.text).items.map((i: { id: string }) => i.id)).toEqual(["cli-1", "mcp-1"]);
});

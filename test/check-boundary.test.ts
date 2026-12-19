import { expect, test } from "bun:test";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempDir } from "./helpers.ts";

test("boundary rejects TTY input in source and bootstrap files", () => {
  const root = tempDir();
  mkdirSync(join(root, "src"));
  mkdirSync(join(root, "bin"));
  copyFileSync(join(import.meta.dir, "../package.json"), join(root, "package.json"));
  writeFileSync(join(root, "src", "input.ts"), 'import "node:readline";\nawait import("node:readline/promises");\n');
  writeFileSync(join(root, "bin", "input.js"), 'require("node:tty");\nprocess.stdin["setRawMode"]?.(true);\n');
  const result = Bun.spawnSync([process.execPath, join(import.meta.dir, "../scripts/check-boundary.ts"), root]);
  expect(result.exitCode).toBe(1);
  const errors = result.stderr.toString();
  for (const subject of ["node:readline", "node:readline/promises", "node:tty"]) {
    expect(errors.split("\n").some(line => line.endsWith(`forbidden TTY dependency ${subject}`))).toBe(true);
  }
  expect(errors).toContain("input.js: forbidden TTY call setRawMode");
});

test("boundary rejects Bun.fetch, which the test preload cannot guard on Bun 1.5 (#300)", () => {
  const root = tempDir();
  mkdirSync(join(root, "src"));
  mkdirSync(join(root, "bin"));
  copyFileSync(join(import.meta.dir, "../package.json"), join(root, "package.json"));
  writeFileSync(join(root, "src", "net.ts"), 'export const get = (url: string) => Bun.fetch(url);\n');
  writeFileSync(join(root, "bin", "net.js"), 'Bun["fetch"]("https://example.invalid/");\n');
  writeFileSync(join(root, "src", "ok.ts"), 'export const get = (url: string) => fetch(url);\n');
  const result = Bun.spawnSync([process.execPath, join(import.meta.dir, "../scripts/check-boundary.ts"), root]);
  expect(result.exitCode).toBe(1);
  const errors = result.stderr.toString().trim().split("\n");
  expect(errors.filter(line => line.endsWith("use the global fetch, not Bun.fetch")).map(line => line.split("/").at(-1)))
    .toEqual(["net.ts: use the global fetch, not Bun.fetch", "net.js: use the global fetch, not Bun.fetch"]);
});

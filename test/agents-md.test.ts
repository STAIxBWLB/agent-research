import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

// Root instructions, generated hub blocks included, share one client input with the personal file (#297).
const ROOT_MAX = 12_000, COMBINED_MAX = 32 * 1024;
const bytes = (text: string) => Buffer.byteLength(text, "utf8");
const combined = (personal: string, root: string) => `<!-- From: /personal/AGENTS.md -->\n${personal}\n\n<!-- From: /project/AGENTS.md -->\n${root}`;
function checkSize(root: string, personal = "") {
  if (bytes(root) > ROOT_MAX) throw new Error(`AGENTS.md is ${bytes(root)} bytes, over the ${ROOT_MAX} byte budget; shorten or remove instructions, do not truncate them`);
  const total = bytes(combined(personal, root));
  if (total > COMBINED_MAX) throw new Error(`personal and project instructions are ${total} bytes together, over ${COMBINED_MAX}`);
}
const root = readFileSync(new URL("../AGENTS.md", import.meta.url), "utf8");
const personal = "가".repeat(4096); // synthetic, 12 KiB of UTF-8; no real home file is read

test("AGENTS.md fits its byte budget, alone and with a 12 KiB personal file", () => {
  expect(bytes(personal)).toBe(12 * 1024);
  expect(() => checkSize(root, personal)).not.toThrow();
});

test("the size check counts UTF-8 bytes and catches one byte too many", () => {
  const full = root + "x".repeat(ROOT_MAX - bytes(root));
  expect(() => checkSize(full)).not.toThrow();
  expect(() => checkSize(full + "x")).toThrow("12000 byte budget");
  expect(() => checkSize(full.slice(0, -1) + "가")).toThrow("12000 byte budget");
  const room = COMBINED_MAX - bytes(combined("", root));
  expect(() => checkSize(root, "x".repeat(room))).not.toThrow();
  expect(() => checkSize(root, "x".repeat(room + 1))).toThrow(`over ${COMBINED_MAX}`);
});

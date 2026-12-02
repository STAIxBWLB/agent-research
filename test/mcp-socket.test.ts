import { expect, test } from "bun:test";
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { createConnection } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { version } from "../package.json";
import { tempDir } from "./helpers.ts";

const bootstrap = fileURLToPath(new URL("../bin/ares.js", import.meta.url));

async function preview(socket: string, cwd: string, family: string) {
  const connection = createConnection(socket);
  try {
    await new Promise<void>((accept, reject) => {
      connection.once("connect", accept);
      connection.once("error", reject);
    });
    const frames = [
      { v: 1, tool: "ares", version, cwd, env: { HOME: cwd, AGENTHUB_HOME: family }, pid: process.pid },
      { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "fixture", version: "1" } } },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "ares_setup", arguments: { target: "agy" } } },
    ];
    connection.write(frames.map(frame => JSON.stringify(frame) + "\n").join(""));
    connection.setTimeout(3_000, () => connection.destroy(new Error("MCP fixture socket timed out")));
    let pending = "";
    for await (const chunk of connection.setEncoding("utf8")) {
      pending += chunk;
      let newline;
      while ((newline = pending.indexOf("\n")) >= 0) {
        const frame = JSON.parse(pending.slice(0, newline));
        pending = pending.slice(newline + 1);
        if (frame.id !== 2) continue;
        expect(frame.error).toBeUndefined();
        expect(frame.result.isError).toBeUndefined();
        return JSON.parse(frame.result.content[0].text);
      }
    }
    throw new Error("MCP fixture socket closed without a setup response");
  } finally { connection.destroy(); }
}

test("one ares listener isolates cwd and declared env on concurrent sockets", async () => {
  const root = realpathSync(tempDir());
  const socket = join(root, "m.sock");
  const processHome = join(root, "backend"), first = join(root, "first"), second = join(root, "second");
  for (const dir of [processHome, first, second]) mkdirSync(dir);
  const a = join(first, "hub"), b = join(second, "hub");
  const child = Bun.spawn([process.execPath, bootstrap, "mcp", "--listen", socket, "--idle-exit-ms", "250"], {
    cwd: processHome, env: { ...process.env, HOME: processHome, AGENTHUB_HOME: join(processHome, "hub") },
    stdout: "pipe", stderr: "pipe",
  });
  const stdout = new Response(child.stdout).text(), stderr = new Response(child.stderr).text();
  try {
    for (let i = 0; i < 150 && !existsSync(socket) && child.exitCode === null; i++) await Bun.sleep(10);
    expect(existsSync(socket)).toBe(true);
    const [left, right] = await Promise.all([preview(socket, first, a), preview(socket, second, b)]);
    for (const [reply, cwd, family] of [[left, first, a], [right, second, b]] as const) {
      expect(reply.applied).toBe(false);
      expect(reply.actions[0].file).toBe(join(cwd, ".agents", "mcp_config.json"));
      expect(reply.actions[0].receipt.startsWith(join(family, "research", "setup"))).toBe(true);
      expect(existsSync(reply.actions[0].file)).toBe(false);
    }
    expect(await child.exited).toBe(0);
    expect(await stdout).toBe("");
    expect(await stderr).toBe("");
    expect(existsSync(socket)).toBe(false);
  } finally {
    if (child.exitCode === null) child.kill();
    await child.exited;
  }
});

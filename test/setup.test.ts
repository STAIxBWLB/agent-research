import { expect, test, spyOn } from "bun:test";
import * as fs from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { applyEntry, planEntry, resolveHostPaths, SETUP_CONFIG_BYTES } from "@staix/agent-hosts";
import * as compiled from "../src/compiled.ts";
import { runSetup } from "../src/setup.ts";
import { run } from "../src/cli.ts";
import { ARES_TOOLS, createAresMcp } from "../src/mcp-tools.ts";
import { validArguments } from "../src/mcp.ts";
import { readTextBounded, sha256 } from "../src/study.ts";
import { tempDir, fakeHttp, fakeRunner } from "./helpers.ts";
function fixture() {
  const home = fs.realpathSync(tempDir()), family = join(home, "family"), cwd = join(home, "workspace"); fs.mkdirSync(cwd);
  const env = { HOME: home, AGENTHUB_HOME: family }, options = { env, cwd };
  return { home, family, cwd, env, options };
}
function root(version = "9.0.0", location = fs.realpathSync(tempDir())) {
  fs.mkdirSync(join(location, "bin"), { recursive: true });
  fs.writeFileSync(join(location, "package.json"), JSON.stringify({ name: "@staix/agent-research", version })); fs.writeFileSync(join(location, "bin", "ares.js"), "// synthetic bootstrap\n"); return location;
}
const json = (file: string) => JSON.parse(fs.readFileSync(file, "utf8"));
function refuse(report: ReturnType<typeof runSetup>) { expect(report.actions.some(action => action.change === "refused")).toBe(true); expect(report.applied).toBe(false); }

test("dry run lists every config/receipt and MCP entry without creating anything", () => {
  const f = fixture(), before = fs.readdirSync(f.home), report = runSetup("all", "dry-run", f.options);
  expect(report.actions.map(action => action.target)).toEqual(["claude", "codex", "kimi", "pi", "qwen", "jcode"]);
  expect(report.entry.command).toBe("bun"); expect(report.entry.args[0]).toBe("--smol"); expect(report.entry.args.at(-1)).toBe("mcp");
  for (const action of report.actions) {
    expect(action.change).toBe("add"); expect(action.receiptChange).toBe("add"); expect(action.entry.endsWith(".ares")).toBe(true);
    expect(action.receipt.startsWith(join(f.family, "research", "setup"))).toBe(true); expect(fs.existsSync(action.file)).toBe(false); expect(fs.existsSync(action.receipt)).toBe(false);
  }
  expect(fs.readdirSync(f.home)).toEqual(before); expect(report.applied).toBe(false);
});

test("all client shapes match vmem, apply is private/idempotent and undo removes setup-created files", () => {
  const f = fixture(), report = runSetup("all", "apply", f.options); expect(report.applied).toBe(true);
  for (const action of report.actions) {
    const expected = action.target === "codex" ? (Bun.TOML.parse(fs.readFileSync(action.file, "utf8")) as any).mcp_servers.ares : json(action.file)[action.target === "jcode" ? "servers" : "mcpServers"].ares;
    expect(expected).toEqual(report.entry); expect(fs.statSync(action.file).mode & 0o777).toBe(0o600); expect(fs.statSync(action.receipt).mode & 0o777).toBe(0o600);
    expect(json(action.receipt)).toMatchObject({ version: 1, host: action.target, name: "ares" });
  }
  const snapshots = report.actions.map(action => [fs.readFileSync(action.file), fs.readFileSync(action.receipt)]);
  expect(runSetup("all", "apply", f.options).actions.every(action => action.change === "unchanged")).toBe(true);
  report.actions.forEach((action, index) => { expect(fs.readFileSync(action.file)).toEqual(snapshots[index]![0]!); expect(fs.readFileSync(action.receipt)).toEqual(snapshots[index]![1]!); });
  expect(runSetup("all", "undo", f.options).applied).toBe(true);
  for (const action of report.actions) { expect(fs.existsSync(action.file)).toBe(false); expect(fs.existsSync(action.receipt)).toBe(false); }
});

test("JSON replacement/undo preserves unrelated settings, empty parent and a prior null entry", () => {
  for (const prior of [{ command: "prior", args: ["old"], env: { PRIVATE_VALUE: "synthetic" } }, null]) {
    const f = fixture(), file = join(f.home, ".claude.json"), original = { keep: { enabled: true }, mcpServers: { other: { command: "other" }, ares: prior } }; fs.writeFileSync(file, JSON.stringify(original));
    const report = runSetup("claude", "apply", f.options); expect(report.applied).toBe(true); expect(json(file).mcpServers.other).toEqual(original.mcpServers.other);
    const current = json(file); current.keep.later = "user addition"; fs.writeFileSync(file, JSON.stringify(current));
    expect(runSetup("claude", "undo", f.options).applied).toBe(true); expect(json(file)).toEqual({ ...original, keep: { enabled: true, later: "user addition" } });
  }
  const f = fixture(), file = join(f.home, ".claude.json"); fs.writeFileSync(file, '{"mcpServers":{}}'); runSetup("claude", "apply", f.options); runSetup("claude", "undo", f.options); expect(json(file)).toEqual({ mcpServers: {} });
});

test("config directory overrides and workspace-local agy stay inside the fake home", () => {
  const f = fixture(), env = { ...f.env, CLAUDE_CONFIG_DIR: join(f.home, "claude-profile"), CODEX_HOME: join(f.home, "codex-profile"), KIMI_CODE_HOME: join(f.home, "kimi-profile"), PI_CODING_AGENT_DIR: join(f.home, "pi-profile"), QWEN_HOME: join(f.home, "qwen-profile"), JCODE_HOME: join(f.home, "jcode-profile") };
  const all = runSetup("all", "apply", { env, cwd: f.cwd }); expect(all.actions[0]!.file).toBe(join(env.CLAUDE_CONFIG_DIR, ".claude.json"));
  const agy = runSetup("agy", "apply", { env, cwd: f.cwd }); expect(agy.actions[0]!.file).toBe(join(f.cwd, ".agents", "mcp_config.json")); expect(json(agy.actions[0]!.file).mcpServers.ares).toEqual(agy.entry);
});

test.each(["claude", "codex"] as const)("managed Orca %s setup uses the personal config and honors suite ownership", host => {
  const f = fixture();
  const orca = join(f.home, "Library", "Application Support", "orca");
  const claude = host === "claude";
  const profile = join(orca, claude ? "claude-profiles" : "codex-accounts", "fixture", "home");
  const env = { ...f.env, [claude ? "CLAUDE_CONFIG_DIR" : "CODEX_HOME"]: profile };
  const options = { ...f.options, env };
  const config = claude ? join(f.home, ".claude.json") : join(f.home, ".codex", "config.toml");
  const profileConfig = join(profile, claude ? ".claude.json" : "config.toml");
  const profileContents = claude ? "{}" : "# profile copy";
  fs.mkdirSync(profile, { recursive: true });
  fs.writeFileSync(profileConfig, profileContents);

  const paths = resolveHostPaths({ home: f.home, env: f.env, hosts: [host] });
  const plan = planEntry({ host, paths, name: "ares", owner: "asuite", entry: { command: "asuite", args: ["mcp-shim", "ares"] } });
  const suite = applyEntry(plan, { receiptDir: paths.suiteReceipts! });
  const before = [config, suite.receipt].map(file => fs.readFileSync(file));
  for (const mode of ["dry-run", "apply"] as const) {
    const report = runSetup(host, mode, options);
    expect(report).toMatchObject({ applied: false, actions: [{ file: config, change: "refused", code: "suite-managed" }] });
    expect(fs.existsSync(report.actions[0]!.receipt)).toBe(false);
  }
  expect([config, suite.receipt].map(file => fs.readFileSync(file))).toEqual(before);
  fs.unlinkSync(suite.receipt);

  const preview = runSetup(host, "dry-run", options);
  expect(preview).toMatchObject({ applied: false, actions: [{ file: config, change: "replace" }] });
  expect(fs.readFileSync(config)).toEqual(before[0]!);
  const report = runSetup(host, "apply", options);
  expect(report).toMatchObject({ applied: true, actions: [{ file: config, change: "replace" }] });
  expect(fs.readFileSync(config, "utf8")).toContain(report.entry.args[1]!);
  expect(fs.readFileSync(profileConfig, "utf8")).toBe(profileContents);
});

test.each([
  ["claude", "run asuite sync"],
  ["agy", "run asuite sync --hosts agy --workspace . from the workspace"],
] as const)("a suite installation refuses %s setup even before a suite receipt exists", (host, nextStep) => {
  const f = fixture();
  const installRoot = root("9.0.0", join(f.family, "suite", "pkgs", "ares", "9.0.0", "node_modules", "@staix", "agent-research"));
  for (const mode of ["dry-run", "apply"] as const) {
    const report = runSetup(host, mode, { ...f.options, root: installRoot });
    expect(report).toMatchObject({ applied: false, actions: [{ change: "refused", code: "suite-managed" }] });
    expect(report.actions[0]!.reason).toContain("ares is running from an asuite install");
    expect(report.actions[0]!.reason).toEndWith(nextStep);
    expect(fs.existsSync(report.actions[0]!.file)).toBe(false);
    expect(fs.existsSync(report.actions[0]!.receipt)).toBe(false);
  }
});

test("Kimi setup uses the literal home override", () => {
  const f = fixture();
  for (const override of [" " + join(f.home, "kimi-profile"), "   "]) {
    const report = runSetup("kimi", "apply", { ...f.options, env: { ...f.env, KIMI_CODE_HOME: override } });
    expect(report.actions[0]).toMatchObject({ change: "refused", code: "relative-override" });
    expect(report.applied).toBe(false);
  }
  const empty = runSetup("kimi", "dry-run", { ...f.options, env: { ...f.env, KIMI_CODE_HOME: "" } });
  expect(empty.actions[0]?.file).toBe(join(f.home, ".kimi-code", "mcp.json"));
  const override = join(f.home, "kimi-profile");
  const alternate = fs.realpathSync(tempDir());
  const resolved = resolveHostPaths({ home: alternate, env: { ...f.env, KIMI_CODE_HOME: override }, hosts: ["kimi"] });
  expect(resolved.paths.kimi).toEqual([join(override, "mcp.json")]);
});

test("suite-managed entries refuse preview and apply with asuite recovery guidance", () => {
  const f = fixture();
  const paths = resolveHostPaths({ home: f.home, env: f.env, hosts: ["claude"], redirectManagedProfiles: false });
  const plan = planEntry({ host: "claude", paths, name: "ares", owner: "asuite", entry: { command: "synthetic-suite-launcher" } });
  const receipt = applyEntry(plan, { receiptDir: paths.suiteReceipts! });
  const config = plan.file!;
  const before = fs.readFileSync(config), receiptBefore = fs.readFileSync(receipt.receipt);
  for (const mode of ["dry-run", "apply"] as const) {
    const report = runSetup("claude", mode, f.options);
    expect(report.actions[0]).toMatchObject({ change: "refused", code: "suite-managed", reason: expect.stringContaining("run asuite sync") });
    expect(report.applied).toBe(false);
  }
  expect(fs.readFileSync(config)).toEqual(before);
  expect(fs.readFileSync(receipt.receipt)).toEqual(receiptBefore);
});

test.each(["suite-managed", "relative-override", "invalid-receipt"] as const)("setup reports %s and preserves the config and both receipts", code => {
  const f = fixture();
  expect(runSetup("claude", "undo", f.options)).toMatchObject({ applied: false, actions: [{ change: "none" }] });
  const caller = runSetup("claude", "apply", f.options).actions[0]!;
  expect(caller.change).toBe("add");
  const paths = resolveHostPaths({ home: f.home, env: f.env, hosts: ["claude"], redirectManagedProfiles: false });
  const suite = applyEntry(planEntry({ host: "claude", paths, name: "ares", owner: "asuite", entry: { command: "synthetic-suite-launcher" } }), { receiptDir: paths.suiteReceipts! });
  const target = join(f.home, "suite-receipt.json");
  if (code === "invalid-receipt") {
    fs.renameSync(suite.receipt, target);
    fs.symlinkSync(target, suite.receipt);
  }
  const files = [caller.file, caller.receipt, suite.receipt];
  const before = files.map(file => fs.readFileSync(file));
  const options = code === "relative-override" ? { ...f.options, env: { ...f.env, AGENT_SUITE_HOME: "relative" } } : f.options;
  const reason = { "suite-managed": "run asuite sync", "relative-override": "supply an absolute directory", "invalid-receipt": "repair or restore the suite receipt" }[code];
  const modes = code === "suite-managed" ? ["undo"] as const : ["dry-run", "apply", "undo"] as const;
  for (const mode of modes) {
    const report = runSetup("claude", mode, options);
    expect(report.applied).toBe(false);
    const action = report.actions[0]!;
    expect(action.change).toBe("refused");
    expect(action.code).toBe(code);
    expect(action.reason ?? "").toContain(reason);
    expect(action.reason ?? "").not.toContain("restore its setup receipt");
    expect(files.map(file => fs.readFileSync(file))).toEqual(before);
    if (code === "invalid-receipt") expect(fs.readlinkSync(suite.receipt)).toBe(target);
  }
  const noReceipt = runSetup("claude", "undo", { ...options, env: {
    ...options.env,
    AGENTHUB_HOME: join(f.home, "fresh-family"),
    AGENT_SUITE_HOME: code === "relative-override" ? "relative" : dirname(paths.suiteReceipts!),
  } });
  expect(noReceipt.applied).toBe(false);
  expect(noReceipt.actions[0]?.change).toBe("none");
  expect(noReceipt.actions[0]?.code).toBeUndefined();
  expect(files.map(file => fs.readFileSync(file))).toEqual(before);
  if (code === "invalid-receipt") expect(fs.readlinkSync(suite.receipt)).toBe(target);
});

test("TOML quoted headers, env subtables, comments and unrelated bytes survive apply/undo", () => {
  const f = fixture(), file = join(f.home, ".codex", "config.toml"); fs.mkdirSync(join(f.home, ".codex"));
  const prior = '# owned\r\n["mcp_servers" . \'ares\'] # comment\r\ncommand = "old"\r\nargs = ["old"]\r\n[mcp_servers.ares.env]\r\nSYNTHETIC = "kept"\r\n';
  const unrelated = '# preserve these bytes\r\n[model]\r\nname = "synthetic"\r\n';
  fs.writeFileSync(file, prior + '\r\n' + unrelated);
  const applied = runSetup("codex", "apply", f.options); expect(applied.actions.filter(action => action.change === "refused")).toEqual([]); expect(applied.applied).toBe(true); expect(fs.readFileSync(file, "utf8")).toContain(unrelated);
  expect((Bun.TOML.parse(fs.readFileSync(file, "utf8")) as any).mcp_servers.ares).toEqual(applied.entry);
  expect(runSetup("codex", "undo", f.options).applied).toBe(true);
  const restored = fs.readFileSync(file, "utf8"); expect(restored).toContain(unrelated); expect((Bun.TOML.parse(restored) as any).mcp_servers.ares).toEqual({ command: "old", args: ["old"], env: { SYNTHETIC: "kept" } });
});

test("TOML multiline strings containing fake ares headers remain untouched", () => {
  const f = fixture(), file = join(f.home, ".codex", "config.toml"); fs.mkdirSync(join(f.home, ".codex"));
  const prefix = 'prompt = """\n[mcp_servers.ares]\ncommand = "not an entry"\n"""\n'; fs.writeFileSync(file, prefix);
  expect(runSetup("codex", "apply", f.options).applied).toBe(true); expect(fs.readFileSync(file, "utf8").startsWith(prefix)).toBe(true);
  expect((Bun.TOML.parse(fs.readFileSync(file, "utf8")) as any).prompt).toContain("not an entry");
});

test("inline TOML refusal and malformed/oversized configs leave no receipts or writes", () => {
  for (const content of ['mcp_servers = { ares = { command = "old" } }\n', "not valid TOML ]", "x".repeat(SETUP_CONFIG_BYTES + 1)]) {
    const f = fixture(), file = join(f.home, ".codex", "config.toml"); fs.mkdirSync(join(f.home, ".codex")); fs.writeFileSync(file, content);
    refuse(runSetup("codex", "apply", f.options)); expect(fs.readFileSync(file, "utf8")).toBe(content); expect(fs.existsSync(f.family)).toBe(false);
  }
});

test("undo preserves user edits and consumes the receipt when the installed entry is absent", () => {
  for (const remove of [false, true]) {
    const f = fixture(), first = runSetup("claude", "apply", f.options), file = first.actions[0]!.file, receipt = first.actions[0]!.receipt;
    const edited = json(file); if (remove) delete edited.mcpServers.ares; else edited.mcpServers.ares.args.push("changed"); fs.writeFileSync(file, JSON.stringify(edited));
    const before = fs.readFileSync(file), saved = fs.readFileSync(receipt);
    const undone = runSetup("claude", "undo", f.options);
    if (remove) {
      expect(undone.applied).toBe(true);
      expect(fs.existsSync(receipt)).toBe(false);
    } else {
      refuse(undone);
      expect(fs.readFileSync(receipt)).toEqual(saved);
    }
    expect(fs.readFileSync(file)).toEqual(before);
  }
});

test("release roots pin the requested install and relocation keeps the original undo value", () => {
  const f = fixture(), one = root("1.0.0"), two = root("2.0.0"), file = join(f.home, ".claude.json"), original = { mcpServers: { ares: { command: "original" } } }; fs.writeFileSync(file, JSON.stringify(original));
  expect(runSetup("claude", "apply", { ...f.options, root: one }).entry.args[1]).toBe(join(one, "bin", "ares.js"));
  expect(runSetup("claude", "apply", { ...f.options, root: two }).applied).toBe(true); expect(json(file).mcpServers.ares.args[1]).toBe(join(two, "bin", "ares.js"));
  runSetup("claude", "undo", f.options); expect(json(file)).toEqual(original);
  expect(() => runSetup("claude", "apply", { ...f.options, root: "relative" })).toThrow("absolute");
  const badOverride = { ...f.options, env: { ...f.env, CODEX_HOME: "relative" } };
  expect(runSetup("codex", "dry-run", badOverride).actions[0]).toMatchObject({ change: "refused", code: "relative-override" });
  expect(runSetup("claude", "dry-run", badOverride).actions[0]?.change).toBe("replace");
});

test("config, ancestor and receipt links are refused without touching their targets", () => {
  for (const kind of ["config", "parent", "receipt"]) {
    const f = fixture(), target = join(f.home, "target");
    if (kind === "parent") { fs.mkdirSync(target); fs.symlinkSync(target, join(f.home, ".codex")); refuse(runSetup("codex", "apply", f.options)); expect(fs.readdirSync(target)).toEqual([]); }
    else if (kind === "config") { fs.writeFileSync(target, "{}"); fs.symlinkSync(target, join(f.home, ".claude.json")); refuse(runSetup("claude", "apply", f.options)); expect(fs.readFileSync(target, "utf8")).toBe("{}"); }
    else { const action = runSetup("claude", "dry-run", f.options).actions[0]!; fs.mkdirSync(dirname(action.receipt), { recursive: true }); fs.writeFileSync(target, "{}"); fs.symlinkSync(target, action.receipt); refuse(runSetup("claude", "apply", f.options)); expect(fs.existsSync(action.file)).toBe(false); expect(fs.readFileSync(target, "utf8")).toBe("{}"); }
  }
});

test("ownership is checked on config paths and bounded-reader descriptors", () => {
  const f = fixture(), file = join(f.home, ".claude.json"); fs.writeFileSync(file, "{}");
  expect(() => readTextBounded(file, 100, { noFollow: true, uid: process.getuid!() + 1 })).toThrow("owned by another user");
  const original = fs.lstatSync, uid = process.getuid!();
  const spy = spyOn(fs, "lstatSync").mockImplementation(((value: fs.PathLike, ...rest: unknown[]) => {
    const info = (original as any)(value, ...rest); return String(value) === file ? new Proxy(info, { get: (target, key) => key === "uid" ? uid + 1 : Reflect.get(target, key) }) : info;
  }) as typeof fs.lstatSync);
  try { refuse(runSetup("claude", "apply", f.options)); } finally { spy.mockRestore(); }
  expect(fs.readFileSync(file, "utf8")).toBe("{}"); expect(fs.existsSync(f.family)).toBe(false);
});

test("a failed config rename retains a pending receipt and setup can retry", () => {
  const f = fixture(), action = runSetup("claude", "dry-run", f.options).actions[0]!, original = fs.renameSync;
  const spy = spyOn(fs, "renameSync").mockImplementation(((from: fs.PathLike, to: fs.PathLike) => {
    if (String(to) === action.file) { expect(json(action.receipt).pending.kind).toBe("apply"); throw new Error("synthetic config rename failure"); }
    return original(from, to);
  }) as typeof fs.renameSync);
  try { refuse(runSetup("claude", "apply", f.options)); } finally { spy.mockRestore(); }
  expect(fs.existsSync(action.file)).toBe(false); expect(fs.existsSync(action.lock)).toBe(false);
  expect(json(action.receipt).pending.kind).toBe("apply");
  expect(runSetup("claude", "apply", f.options).applied).toBe(true);
  expect(json(action.receipt).pending).toBeUndefined();
  expect(runSetup("claude", "undo", f.options).applied).toBe(true);
  expect(fs.existsSync(action.receipt)).toBe(false);
});

test("retry finalizes a pending apply after the config was already published", () => {
  const f = fixture(), action = runSetup("claude", "dry-run", f.options).actions[0]!, original = fs.renameSync;
  const spy = spyOn(fs, "renameSync").mockImplementation(((from: fs.PathLike, to: fs.PathLike) => {
    if (String(to) === action.receipt && fs.existsSync(action.file)) throw new Error("synthetic receipt finalization failure");
    return original(from, to);
  }) as typeof fs.renameSync);
  try { refuse(runSetup("claude", "apply", f.options)); } finally { spy.mockRestore(); }
  expect(json(action.receipt).pending.kind).toBe("apply");
  expect(runSetup("claude", "apply", f.options)).toMatchObject({
    applied: true, actions: [{ change: "unchanged", receiptChange: "replace" }],
  });
  expect(json(action.receipt).pending).toBeUndefined();
});

test("CLI preview/apply/undo use only temp HOME and reject incompatible options or unsupported targets", async () => {
  const f = fixture(), location = root();
  const preview = await run(["setup", "claude", "--root", location, "--json"], f.env); expect(preview.code).toBe(0); expect(fs.existsSync(f.family)).toBe(false);
  expect((await run(["setup", "claude", "--root", location, "--apply", "--json"], f.env)).code).toBe(0);
  expect((await run(["setup", "claude", "--undo", "--json"], f.env)).code).toBe(0);
  await expect(run(["setup", "claude", "--apply", "--undo"], f.env)).rejects.toThrow("conflict");
  expect((await run(["setup", "console", "--json"], f.env)).code).toBe(0);
  await expect(run(["setup", "unknown"], f.env)).rejects.toThrow("use claude|codex|kimi|pi|qwen|jcode|agy|all|console");
});

test("preexisting matching entries are not adopted, and invalid receipts stay untouched", () => {
  const f = fixture(), preview = runSetup("claude", "dry-run", f.options), action = preview.actions[0]!;
  fs.writeFileSync(action.file, JSON.stringify({ mcpServers: { ares: preview.entry } }));
  expect(runSetup("claude", "apply", f.options).actions[0]!.change).toBe("unchanged"); expect(fs.existsSync(action.receipt)).toBe(false);
  expect(runSetup("claude", "undo", f.options).applied).toBe(false); expect(json(action.file).mcpServers.ares).toEqual(preview.entry);
  fs.mkdirSync(dirname(action.receipt), { recursive: true }); fs.writeFileSync(action.receipt, '{"v":2}');
  const before = fs.readFileSync(action.file), saved = fs.readFileSync(action.receipt); refuse(runSetup("claude", "undo", f.options));
  expect(fs.readFileSync(action.file)).toEqual(before); expect(fs.readFileSync(action.receipt)).toEqual(saved);
});

test("a client edit after receipt publication is preserved with the pending receipt", () => {
  const f = fixture(), action = runSetup("claude", "dry-run", f.options).actions[0]!, original = fs.renameSync;
  fs.writeFileSync(action.file, '{"keep":"original"}');
  const spy = spyOn(fs, "renameSync").mockImplementation(((from: fs.PathLike, to: fs.PathLike) => {
    original(from, to);
    if (String(to) === action.receipt) fs.writeFileSync(action.file, '{"keep":"concurrent client edit"}');
  }) as typeof fs.renameSync);
  try { refuse(runSetup("claude", "apply", f.options)); } finally { spy.mockRestore(); }
  expect(json(action.file)).toEqual({ keep: "concurrent client edit" });
  expect(json(action.receipt).pending.kind).toBe("apply");
});

test("a multiline TOML closing line beginning with # belongs to the saved entry, not an outside comment", () => {
  const f = fixture(), file = join(f.home, ".codex", "config.toml"); fs.mkdirSync(join(f.home, ".codex"));
  const content = '[mcp_servers.ares]\ncommand = "old"\n[mcp_servers.ares.env]\nNOTE = """\nhello\n# closing"""\n\n# user comment\n[model]\nname = "synthetic"\n';
  fs.writeFileSync(file, content); const original = Bun.TOML.parse(content);
  expect(runSetup("codex", "apply", f.options).applied).toBe(true);
  expect(fs.readFileSync(file, "utf8")).not.toContain('# closing"""');
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace('# closing"""\n', '').replace('# user comment\n', ''));
  expect(runSetup("codex", "undo", f.options).applied).toBe(true); expect(Bun.TOML.parse(fs.readFileSync(file, "utf8"))).toEqual(original);
});

test("argument refusals give the relevant next step and file refusals are not double-suffixed", () => {
  const f = fixture();
  for (const [target, mode, options, expected] of [
    ["unknown", "dry-run", f.options, "use claude|codex"],
    ["claude", "dry-run", { ...f.options, root: "relative" }, "pass --root ABS"],
    ["claude", "invalid", f.options, "choose dry-run, apply or undo"],
  ] as const) {
    try { runSetup(target, mode as "dry-run", options); throw new Error("expected refusal"); }
    catch (error) { const message = (error as Error).message; expect(message).toContain(expected); expect(message).not.toContain("restore its setup receipt"); }
  }
  fs.writeFileSync(join(f.home, ".claude.json"), "not JSON");
  const action = runSetup("claude", "dry-run", f.options).actions[0]!;
  expect(action.code).toBe("invalid-configuration");
  const reason = action.reason!; expect(reason.match(/restore its setup receipt/g)).toHaveLength(1); expect(reason).not.toContain("correct the file or receipt and retry");
});

test("MCP setup previews, applies and undoes via the same operation with only fake HOME", async () => {
  const f = fixture(), location = root(), fake = fakeRunner([]), server = createAresMcp(f.env, fakeHttp([]).http, { runner: fake.runner });
  const tool = ARES_TOOLS.find(tool => tool.name === "ares_setup")!;
  expect(tool.annotations).toMatchObject({ readOnlyHint: false, openWorldHint: false });
  expect(tool.description).toContain("agent-client MCP entry or console plugin manifest {api,tool,module,sha256}");
  for (const promise of ["dry-run", "Root pins a release", "cwd selects the workspace", "Never changes instruction blocks or contacts the network"]) expect(tool.description).toContain(promise);
  expect(validArguments({ target: "claude" }, tool.inputSchema)).toBe(true);
  expect(validArguments({ target: "claude", mode: "invalid" }, tool.inputSchema)).toBe(false);
  const args = { target: "claude", root: location, cwd: f.cwd };
  const preview = await server.handlers.ares_setup!(args);
  expect(preview).toEqual(JSON.parse((await run(["setup", "claude", "--root", location, "--json"], f.env)).text));
  expect(fs.existsSync(f.family)).toBe(false);
  const applied = await server.handlers.ares_setup!({ ...args, mode: "apply" }) as ReturnType<typeof runSetup>;
  expect(applied.applied).toBe(true); expect(json(applied.actions[0]!.file).mcpServers.ares).toEqual(applied.entry);
  const undone = await server.handlers.ares_setup!({ ...args, mode: "undo" }) as ReturnType<typeof runSetup>;
  expect(undone.applied).toBe(true); expect(fs.existsSync(applied.actions[0]!.file)).toBe(false); expect(fake.requests).toEqual([]);
});

test("readable administrator-owned release files register without weakening config ownership checks", () => {
  const f = fixture(), location = root(), uid = process.getuid!(), foreign = uid === 0 ? 1 : 0;
  fs.chmodSync(location, 0o755); fs.chmodSync(join(location, "bin"), 0o755); fs.chmodSync(join(location, "package.json"), 0o644); fs.chmodSync(join(location, "bin", "ares.js"), 0o644);
  const originalStat = fs.lstatSync, originalFdStat = fs.fstatSync;
  const proxy = (info: fs.Stats) => new Proxy(info, { get: (target, key) => key === "uid" ? foreign : Reflect.get(target, key) });
  const stat = spyOn(fs, "lstatSync").mockImplementation(((value: fs.PathLike, ...rest: unknown[]) => {
    const info = (originalStat as any)(value, ...rest); return String(value).startsWith(location) ? proxy(info) : info;
  }) as typeof fs.lstatSync);
  // Only the release package is read from an fd in this first registration; configs/receipts do not exist yet.
  const fdStat = spyOn(fs, "fstatSync").mockImplementation(((fd: number, ...rest: unknown[]) => proxy((originalFdStat as any)(fd, ...rest))) as typeof fs.fstatSync);
  try { expect(runSetup("claude", "apply", { ...f.options, root: location }).applied).toBe(true); }
  finally { stat.mockRestore(); fdStat.mockRestore(); }
  expect(json(join(f.home, ".claude.json")).mcpServers.ares.args[1]).toBe(join(location, "bin", "ares.js"));
});

test("overlapping applies are serialized per client and cannot roll back a successful receipt", () => {
  const f = fixture(), one = root("1.0.0"), two = root("2.0.0"), action = runSetup("claude", "dry-run", { ...f.options, root: one }).actions[0]!;
  const original = fs.renameSync; let nested: ReturnType<typeof runSetup> | undefined, crossFamily: ReturnType<typeof runSetup> | undefined, triggered = false;
  const spy = spyOn(fs, "renameSync").mockImplementation(((from: fs.PathLike, to: fs.PathLike) => {
    original(from, to);
    if (String(to) === action.receipt && !triggered) {
      triggered = true; nested = runSetup("claude", "apply", { ...f.options, root: two });
      crossFamily = runSetup("claude", "apply", { ...f.options, env: { ...f.env, AGENTHUB_HOME: join(f.home, "other-family") }, root: two });
    }
  }) as typeof fs.renameSync);
  try { expect(runSetup("claude", "apply", { ...f.options, root: one }).applied).toBe(true); } finally { spy.mockRestore(); }
  expect(nested!.applied).toBe(false); expect(nested!.actions[0]!.reason).toContain("locked"); expect(crossFamily!.actions[0]!.reason).toContain("locked"); expect(fs.existsSync(join(f.home, "other-family"))).toBe(false); expect(fs.existsSync(action.lock)).toBe(false);
  expect(JSON.parse(Buffer.from(json(action.receipt).after.bytes, "base64").toString())).toEqual(json(action.file));
  expect(runSetup("claude", "apply", { ...f.options, root: two }).applied).toBe(true);
  expect(JSON.parse(Buffer.from(json(action.receipt).after.bytes, "base64").toString())).toEqual(json(action.file));
  expect(runSetup("claude", "undo", f.options).applied).toBe(true); expect(fs.existsSync(action.receipt)).toBe(false); expect(fs.existsSync(action.lock)).toBe(false);
});

test("undo restores TOML datetime and nonfinite values from the raw table, not JSON", () => {
  const f = fixture(), file = join(f.home, ".codex", "config.toml"); fs.mkdirSync(dirname(file));
  const original = '[mcp_servers.ares]\ncommand = "old"\nstarted = 1979-05-27T07:32:00Z\npositive = inf\nnegative = -inf\nnot_number = nan\n\n[model]\nname = "synthetic"\n';
  fs.writeFileSync(file, original); expect(runSetup("codex", "apply", f.options).applied).toBe(true);
  const undone = runSetup("codex", "undo", f.options); expect(undone.actions.filter(action => action.change === "refused")).toEqual([]); expect(undone.applied).toBe(true);
  expect(Bun.TOML.parse(fs.readFileSync(file, "utf8"))).toEqual(Bun.TOML.parse(original)); expect(fs.existsSync(undone.actions[0]!.lock)).toBe(false);
});

test("stale setup lock refusal names its path and safe manual cleanup, then setup proceeds", () => {
  const f = fixture(), action = runSetup("claude", "dry-run", f.options).actions[0]!;
  fs.writeFileSync(action.lock, "synthetic exited owner\n", { mode: 0o600 });
  const lockBytes = fs.readFileSync(action.lock);
  for (const mode of ["dry-run", "apply", "undo"] as const) {
    const report = runSetup("claude", mode, f.options); refuse(report);
    expect(report.actions[0]!.reason).toContain(action.lock);
    expect(report.actions[0]!.reason).toContain(`if no ares setup is running, remove ${action.lock} and rerun ares setup`);
    expect(fs.readFileSync(action.lock)).toEqual(lockBytes); expect(fs.existsSync(action.file)).toBe(false); expect(fs.existsSync(action.receipt)).toBe(false);
  }
  fs.unlinkSync(action.lock);
  const applied = runSetup("claude", "apply", f.options); expect(applied.applied).toBe(true);
  expect(json(action.file).mcpServers.ares).toEqual(applied.entry); expect(fs.existsSync(action.lock)).toBe(false);
});

const hostFixtures = fileURLToPath(new URL("../fixtures/", import.meta.resolve("@staix/agent-hosts")));
const parseHostConfig = (text: string, host: string) => host === "codex" ? Bun.TOML.parse(text) : JSON.parse(text);

test("replay the package copy fixtures through ares preview, apply and undo", () => {
  type Image = { text: string; mode: number } | null;
  type CopyCase = {
    id: string; host: string; file: string; env: Record<string, string>; plan: { change: string };
    workspaceRoot?: string; before: Record<string, Image>; afterApply: Record<string, Image>; afterUndo: Record<string, Image>;
  };
  const { cases } = json(join(hostFixtures, "copies", "agent-research.json")) as { cases: CopyCase[] };
  for (const row of cases) {
    const f = fixture(), expand = (value: string) => value.replaceAll("$FIXTURE", f.home);
    const env = Object.fromEntries(Object.entries(row.env).map(([name, value]) => [name, expand(value)]));
    const location = root();
    const options = { env, root: location, cwd: row.workspaceRoot ? expand(row.workspaceRoot) : f.cwd };
    const file = expand(row.file), before = row.before[row.file];
    if (before) {
      fs.mkdirSync(dirname(file), { recursive: true });
      fs.writeFileSync(file, expand(before.text), { mode: before.mode });
    }
    const preview = runSetup(row.host, "dry-run", options);
    if (row.id === "jcode-empty-home") {
      expect(preview.actions[0]).toMatchObject({ change: "refused", code: "empty-override" });
      refuse(runSetup(row.host, "apply", options));
      expect(fs.existsSync(file)).toBe(false);
      continue;
    }
    expect(preview.actions[0]).toMatchObject({ file, change: row.id === "qwen-tilde-home" ? "add" : row.plan.change });
    expect(runSetup(row.host, "apply", options).applied).toBe(true);
    const expected = row.id === "qwen-tilde-home" ? null : row.afterApply[row.file];
    if (expected) {
      const text = expand(expected.text).replace(join(f.home, "release"), location);
      expect(parseHostConfig(fs.readFileSync(file, "utf8"), row.host)).toEqual(parseHostConfig(text, row.host));
    } else {
      expect(json(file)).toMatchObject({ mcpServers: { ares: preview.entry, other: { command: "/fixture/keep" } } });
    }
    expect(fs.statSync(file).mode & 0o777).toBe(before?.mode ?? 0o600);
    expect(runSetup(row.host, "undo", options).applied).toBe(true);
    expect(before && fs.readFileSync(file, "utf8")).toEqual(before && expand(before.text));
  }
});

test("replay legacy user and project receipts, including reapply before undo", () => {
  for (const fixtureName of ["v1.json", "agy-v1.json"]) {
    for (const migrate of [false, true]) {
      const f = fixture();
      const input = fs.readFileSync(join(hostFixtures, "receipts", "agent-research", fixtureName), "utf8");
      const row = JSON.parse(input.replaceAll("$FIXTURE", f.home));
      const options = { env: { HOME: f.home, AGENTHUB_HOME: join(f.home, "hub") }, cwd: row.workspaceRoot ?? f.cwd };
      const receipt = join(row.receiptDir, `${row.host}-${sha256(row.file).slice(0, 16)}.json`);
      fs.mkdirSync(dirname(row.file), { recursive: true });
      fs.mkdirSync(row.receiptDir, { recursive: true });
      fs.writeFileSync(row.file, row.after, { mode: row.mode });
      fs.writeFileSync(receipt, JSON.stringify(row.receipt), { mode: 0o600 });
      if (migrate) {
        const applied = runSetup(row.host, "apply", options);
        expect(applied.applied).toBe(true);
        expect(applied.actions[0]?.receipt).not.toBe(receipt);
        expect(fs.existsSync(receipt)).toBe(false);
      }
      const undone = runSetup(row.host, "undo", options);
      expect(undone.actions[0]).toMatchObject({ change: "restore", receiptChange: "remove" });
      expect(undone.applied).toBe(true);
      expect(fs.readFileSync(row.file, "utf8")).toBe(row.before);
      expect(fs.readdirSync(row.receiptDir)).toEqual([]);
    }
  }
});

test("legacy Codex undo restores raw TOML values and preserves unrelated live bytes", () => {
  const f = fixture(), file = join(f.home, ".codex", "config.toml");
  const receiptDir = join(f.family, "research", "setup");
  const receipt = join(receiptDir, `codex-${sha256(file).slice(0, 16)}.json`);
  const installed = { command: "bun", args: ["--smol", "/fixture/release/bin/ares.js", "mcp"] };
  const priorToml = '[mcp_servers.ares]\ncommand = "prior"\nstarted = 1979-05-27T07:32:00Z\nvalue = nan\n';
  const current = `[mcp_servers.ares]\ncommand = "bun"\nargs = ${JSON.stringify(installed.args)}\n`;
  const unrelated = '\n# keep this user edit\n[model]\nname = "synthetic"\n';
  fs.mkdirSync(dirname(file));
  fs.mkdirSync(receiptDir, { recursive: true });
  fs.writeFileSync(file, current + unrelated);
  fs.writeFileSync(receipt, JSON.stringify({
    v: 1, target: "codex", file, existed: true, keyExisted: true, priorPresent: true,
    prior: { command: "prior", started: "1979-05-27T07:32:00Z", value: null }, priorToml, installed,
  }));
  const report = runSetup("codex", "undo", f.options);
  expect(report.actions[0]).toMatchObject({ change: "restore", receiptChange: "remove" });
  const restored = fs.readFileSync(file, "utf8");
  expect(restored).toContain(unrelated);
  expect(Bun.TOML.parse(restored)).toEqual(Bun.TOML.parse(priorToml + unrelated));
  expect(fs.existsSync(receipt)).toBe(false);
});

test.each(["claude", "codex"] as const)("compiled %s setup registers the executable unless an npm root is explicit", host => {
  const f = fixture(), npm = root();
  const spy = spyOn(compiled, "compiledBuild").mockReturnValue(true);
  try {
    const report = runSetup(host, "apply", f.options);
    expect(report.applied).toBe(true);
    const file = report.actions[0]!.file;
    const text = readTextBounded(file, 65536);
    const saved = host === "codex" ? (Bun.TOML.parse(text) as { mcp_servers: { ares: unknown } }).mcp_servers.ares : JSON.parse(text).mcpServers.ares;
    expect(saved).toEqual({ command: process.execPath, args: ["mcp"] });
    expect(runSetup(host, "undo", f.options).applied).toBe(true);
    expect(runSetup(host, "apply", { ...f.options, root: npm }).entry).toEqual({
      command: "bun", args: ["--smol", join(npm, "bin", "ares.js"), "mcp"],
    });
  } finally { spy.mockRestore(); }
});

test("compiled setup refuses an executable linked from a suite installation even with an explicit npm root", () => {
  const f = fixture(), executable = join(f.family, "suite", "pkgs", "ares", "9.0.0", "compiled", "ares");
  fs.mkdirSync(dirname(executable), { recursive: true });
  fs.writeFileSync(executable, "synthetic");
  const link = join(f.home, "ares"), original = process.execPath;
  fs.symlinkSync(executable, link);
  const spy = spyOn(compiled, "compiledBuild").mockReturnValue(true);
  try {
    process.execPath = link;
    for (const options of [f.options, { ...f.options, root: root() }]) {
      expect(runSetup("claude", "apply", options)).toMatchObject({
        applied: false, actions: [{ change: "refused", code: "suite-managed" }],
      });
    }
    expect(fs.existsSync(join(f.home, ".claude.json"))).toBe(false);
  } finally { process.execPath = original; spy.mockRestore(); }
});

test("compiled console setup requires an npm root for registration but can undo both forms", () => {
  const f = fixture(), npm = root(), options = { ...f.options, root: npm };
  fs.mkdirSync(join(npm, "src", "ui"), { recursive: true });
  fs.writeFileSync(join(npm, "src", "ui", "plugin.ts"), "export default {};");
  const preview = runSetup("console", "dry-run", options);
  const spy = spyOn(compiled, "compiledBuild").mockReturnValue(true);
  try {
    for (const mode of ["dry-run", "apply"] as const) {
      expect(() => runSetup("console", mode, f.options)).toThrow("agent-console must import plugin.ts from disk; run ares setup console --apply --root ABS");
      expect(fs.existsSync(f.family)).toBe(false);
    }
    expect(runSetup("console", "dry-run", options)).toEqual(preview);
    expect(runSetup("console", "apply", options).applied).toBe(true);
    expect(runSetup("console", "undo", options).applied).toBe(true);
    expect(fs.existsSync(preview.actions[0]!.file)).toBe(false);
    spy.mockReturnValue(false);
    const previous = runSetup("console", "apply", f.options);
    expect(previous.applied).toBe(true);
    spy.mockReturnValue(true);
    expect(runSetup("console", "undo", f.options).applied).toBe(true);
    expect(fs.existsSync(previous.actions[0]!.file)).toBe(false);
  } finally { spy.mockRestore(); }
});

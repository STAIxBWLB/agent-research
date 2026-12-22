# Bun compile (AOT) measurement for ares — issue #299, T1–T3

Measurement only. No `src/`, `bin/`, or `package.json` changes are made by this
task; the only new files are `scripts/aot-measure.ts` (the measurement) and
this receipt. The script was measured at commit
`8348255ebc431a4b3f62f81cecde626b89ada167` (branch
`test/299-bun-compile-measure` on `b6274ce`, origin/main after the Bun 1.5.0
pin). The macOS run used `991f57d`, which differs only in the `rules` timing
op that the Linux run removed (see T3 note); every other number in this receipt
is unaffected by that one-line change.

JIT is `bun --no-env-file bin/ares.js` (the `bin/ares.js` shebang's command).
AOT is `bun compile bin/ares.js --asset src/ui --asset src/exp --asset package.json`,
then the executable is moved out of its build tree before it is run, so no
result depends on the build directory. Both variants run against the same
synthetic fixture: a fresh study created by the JIT variant
(`init <study> --question "Fixture question" --mode survey --json`) in a
per-variant temporary stage with its own `HOME`, `AGENTHUB_HOME`, and `TMPDIR`
and a `PATH` of only the fixture bin plus `/usr/bin:/bin`. No network, no real
home. Equivalence compares exit status, stdout and stderr (masked for paths and
timestamps) and the files written; MCP equivalence compares the whole masked
transcript of a session (initialize, `tools/list`, one call per tool family)
plus exit status and files written. `--check` runs T1 and the equivalence pass
once, without timing, and exits 1 on any unexpected difference; release jobs
(T4) will run it.

## T1: `bun check --aot bin/ares.js`

Exit 0. Output:

```text
src/lit/sources.ts(62,60): warning TS100058: the pattern of this regular expression isn't a constant, so it may be compiled when the program runs
src/memory/vault-cards.ts(84,64): warning TS100058: the pattern of this regular expression isn't a constant, so it may be compiled when the program runs
src/memory/vault-cards.ts(87,52): warning TS100058: the pattern of this regular expression isn't a constant, so it may be compiled when the program runs
             note  1 regular expression in @staix/mcp-stdio is compiled at run time (--explain lists them)
✓ No type errors in 127 files, 22,222 lines, 48.2k lines/s, 12 files compiled without types
```

Classification:

| finding | kind | verdict |
|---|---|---|
| `src/lit/sources.ts:62` | TS100058 — `new RegExp` from a template with a runtime `name` | warning only; works in the AOT build (exercised by the equivalence calls that parse XML), falls back to run-time compilation |
| `src/memory/vault-cards.ts:84`, `:87` | TS100058 — `new RegExp` from a template with a runtime `key` | warning only; same treatment |
| 1 regular expression in `@staix/mcp-stdio` | run-time compiled note | dependency, not ares source; MCP equivalence passes with it |

No type errors. T1 passes; the three warnings are accepted as-is for a first
AOT build and are not fixed in this task.

## T2: build and source-assumption items

`bun compile bin/ares.js --asset src/ui --asset src/exp --asset package.json`
builds on both platforms (macOS arm64: 69.2 MB in 0.5 s; Linux x64: 85.9 MB in
0.9 s). Without the `--asset` flags, disk reads at `import.meta.url`-relative
paths fail in the compiled build; with them, the files are embedded. Outcomes
per source-assumption item from #299:

| item | assumption | outcome |
|---|---|---|
| `src/exp/reuse-runtime.ts:50` | `producerSemantics()` hashes 8 producer sources (`attempts.ts`, `pipeline.ts`, `executor.ts`, `retention-script.ts`, `reuse.ts`, `reuse-runtime.ts`, `reuse-admission.ts`, `metrics.ts`) read next to the module via `import.meta.url` | Resolved by `--asset src/exp`: the sources are embedded and the hash is computed from the embedded bytes. No equivalence call in this task exercises reuse admission (its only caller is `src/exp/reuse-admission.ts`), so the receipt records the mechanism but does not claim an exercised equivalence; T4 should add a reuse-admission equivalence call before shipping. |
| `src/setup.ts:20` | `OWN_ROOT = fileURLToPath(new URL("..", import.meta.url))` | Not resolvable in a compiled build: `import.meta.dir` is under `/$bunfs/root/`, so `OWN_ROOT` becomes `/$bunfs/root`. `setup` still exits 0 and passes the `install()` guard (`package.json` is embedded via `--asset package.json`), but the entry it writes points at `/$bunfs/root/bin/ares.js`, which is not usable on disk. This is the one real difference found; it needs a code change or a JIT fallback and is the T4 decision. |
| `src/ui/plugin.ts:322` | `createPlugin().open()` reads `./panel.js` and `./panel.css` next to the module | Resolved by `--asset src/ui`: both files are embedded. The plugin is only read when the console loads it from disk; `setup console` registers `/$bunfs/root/src/ui/plugin.ts` (same `/$bunfs/root` cause as `setup.ts`), and the plugin's own `sha256` matches between variants. |

## T3: timing and peak RSS

25% p50-wall gate per op and platform (owner decision 2026-12-19: reported
here, does not block shipping; equivalence blocks). 15 timed runs per op and
variant after 2 warm-ups, variants interleaved, cwd the fixture repository.
Peak RSS is the maximum over the samples for CLI ops and the p50/p95 of the
per-session high-water mark for MCP.

### macOS arm64 (18 CPUs, kernel 27.2.0, Bun 1.5.0, commit `991f57d`)

| op | JIT p50 / p95 wall ms | AOT p50 / p95 wall ms | JIT p50 CPU ms | AOT p50 CPU ms | JIT peak RSS MiB | AOT peak RSS MiB | p50 wall change | >=25% lower |
|---|---|---|---|---|---|---|---|---|
| `--version` | 50.4 / 57.5 | 12.1 / 13.8 | 65.4 | 10.1 | 45.6 | 22.1 | -76% | met |
| `--help` | 50.0 / 60.9 | 12.7 / 14.8 | 67.0 | 10.4 | 50.4 | 23.9 | -75% | not gated |
| `status study` | 50.7 / 68.1 | 12.5 / 14.7 | 64.7 | 10.1 | 47.0 | 24.5 | -75% | met |

| MCP over stdio | JIT p50 / p95 | AOT p50 / p95 |
|---|---|---|
| start to `tools/list` ms | 54.0 / 65.2 | 13.1 / 18.6 |
| idle RSS MiB (300 ms after `tools/list`) | 50.7 / 52.8 | 24.7 / 24.7 |
| one call (`ares_status study`) ms | 2.0 / 2.4 | 0.9 / 1.3 |
| peak RSS MiB over the session | 51.6 / 53.5 | 26.2 / 26.3 |

MCP start to `tools/list` p50 change -76%: met.

### Linux x64 (dgx01, 224 CPUs, kernel 6.8.0-147-generic, Bun 1.5.0, commit `8348255`)

| op | JIT p50 / p95 wall ms | AOT p50 / p95 wall ms | JIT p50 CPU ms | AOT p50 CPU ms | JIT peak RSS MiB | AOT peak RSS MiB | p50 wall change | >=25% lower |
|---|---|---|---|---|---|---|---|---|
| `--version` | 46.2 / 47.0 | 7.0 / 7.8 | 57.1 | 6.7 | 29.8 | 26.3 | -85% | met |
| `--help` | 50.4 / 51.3 | 8.1 / 9.4 | 66.0 | 7.9 | 31.5 | 29.8 | -84% | not gated |
| `status study` | 50.2 / 51.7 | 7.5 / 8.5 | 61.6 | 7.2 | 29.8 | 28.0 | -85% | met |

| MCP over stdio | JIT p50 / p95 | AOT p50 / p95 |
|---|---|---|
| start to `tools/list` ms | 51.8 / 53.3 | 9.3 / 11.4 |
| idle RSS MiB (300 ms after `tools/list`) | 41.9 / 42.3 | 30.9 / 31.1 |
| one call (`ares_status study`) ms | 2.4 / 3.2 | 0.9 / 2.3 |
| peak RSS MiB over the session | 42.4 / 42.7 | 32.0 / 32.2 |

MCP start to `tools/list` p50 change -82%: met.

Note: the remote mirror has no `node_modules`; the Linux run first executes
`bun install --frozen-lockfile`, otherwise `bun compile` fails with
`Cannot find module '@staix/cli-output' from '/$bunfs/root/src/cli-output.ts'`.

## Equivalence differences

Every CLI and MCP call is identical between variants except the four `setup`
calls, on both platforms, and every difference has the same cause: the
compiled build's `import.meta.dir` is `/$bunfs/root`. `--version`, `--help`,
`manifest --json`, `playbook`, `status study --json`, the whole MCP family
session (initialize, `tools/list`, `ares_manifest`, `ares_status`, `ares_gate`,
`ares_playbook`, `ares_console_list`), MCP exit status, files written, and the
tool list all match. The four setup differences:

| call | difference | cause |
|---|---|---|
| `setup codex --json` | stdout differs | `root` and MCP entry args use `/$bunfs/root` instead of the package root |
| `setup codex --apply --json` | stdout and written files differ | same; the config and receipt embed the `/$bunfs/root` entry |
| `setup console --json` | stdout differs | `root`, entry args, and plugin `module` use `/$bunfs/root`; the plugin `sha256` matches |
| `setup console --apply --json` | stdout and written files differ | same |

`--check` accepts exactly these four as expected (both variants exit 0, the
same written-path stems, and `/$bunfs/root` present in the AOT stdout) and
exits 1 on anything else. No unexplained difference was found on either
platform.

## Reproduce

```sh
bun run scripts/aot-measure.ts --runs 15 --warmup 2 --out /tmp/ares-aot.json
bun run scripts/aot-measure.ts --check
```

Linux x64, via `dot remote run` (the remote mirror has no `.git`, so the
commit is passed through an environment variable):

```sh
dot remote run .worktrees/299-bun-compile-measure -- 'bun install --frozen-lockfile; ARES_MEASURE_COMMIT=<commit> bun run scripts/aot-measure.ts --runs 15 --warmup 2 --out /tmp/ares-aot-linux.json'
```

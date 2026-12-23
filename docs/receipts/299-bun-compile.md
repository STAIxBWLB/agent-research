# Bun compile (AOT) measurement for ares — issue #299, T1–T3

This receipt records T1 to T3 at commit
`801036297eb61c8a4b08ef6e36ff16089f18182c` on both platforms. That revision
measured the existing product without changing its package. The build flags,
T2 table, timing results and equivalence differences below all describe
`8010362`. T4 (#302) changed setup and the release build. See
[Current equivalence check](#current-equivalence-check) for the behavior of
the current checkout.

At `8010362`, JIT ran `bun --smol --no-env-file bin/ares.js`. The AOT build used
`bun compile bin/ares.js --asset src/ui --asset src/exp --asset package.json`.
The script moved the executable out of its build tree before running it.
For each variant, JIT created a fresh synthetic study with
`init <study> --question "Fixture question" --mode survey --json`. Each
fixture had its own `HOME`, `AGENTHUB_HOME` and `TMPDIR`, with only the fixture
bin and `/usr/bin:/bin` on `PATH`. The runs used no network or real home.
At that revision, `bun run scripts/aot-measure.ts --check` ran T1 and the
equivalence pass without timing and exited 0.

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

| finding | kind | source fixability | build-flag requirement | compilation impact |
|---|---|---|---|---|
| `src/lit/sources.ts:62` | TS100058 — `new RegExp` from a template with a runtime `name` | Fixable in source: hoist the pattern to a constant or build the `RegExp` from a precompiled literal. Not fixed in this task (measurement only). | None; the build succeeds with the warning. | Warning only; the pattern falls back to run-time compilation in the AOT build. |
| `src/memory/vault-cards.ts:84`, `:87` | TS100058 — `new RegExp` from a template with a runtime `key` | Fixable in source: same hoist-to-constant treatment. Not fixed in this task. | None; the build succeeds with the warning. | Warning only; run-time compilation fallback, same as above. |
| 1 regular expression in `@staix/mcp-stdio` | run-time compiled note | Not ares source: fixable only in the pinned `@staix/mcp-stdio` 1.2.1 dependency (a dependency bump, not an ares change). | None. | Note only; MCP equivalence passes with it. |

No type errors. T1 passes; the three warnings are accepted as-is for a first
AOT build and are not fixed in this task.

## T2: build and source-assumption items at `8010362`

`bun compile bin/ares.js --asset src/ui --asset src/exp --asset package.json`
built on both platforms (macOS arm64: 69.2 MB in 0.5 s; Linux x64: 85.9 MB in
0.8 s). Without the `--asset` flags, disk reads at `import.meta.url`-relative
paths fail in the compiled build; with them, the files are embedded. Outcomes
per source-assumption item from #299:

| item | assumption | outcome |
|---|---|---|
| `src/exp/reuse-runtime.ts:50` | `producerSemantics()` hashes 8 producer sources (`attempts.ts`, `pipeline.ts`, `executor.ts`, `retention-script.ts`, `reuse.ts`, `reuse-runtime.ts`, `reuse-admission.ts`, `metrics.ts`) read next to the module via `import.meta.url` | Resolved by `--asset src/exp`: the sources are embedded and the hash is computed from the embedded bytes. No equivalence call in this task exercises reuse admission (its only caller is `src/exp/reuse-admission.ts`), so the receipt records the mechanism but does not claim an exercised equivalence. |
| `src/setup.ts:20` | `OWN_ROOT = fileURLToPath(new URL("..", import.meta.url))` | Not resolvable in a compiled build: `import.meta.dir` is under `/$bunfs/root/`, so `OWN_ROOT` becomes `/$bunfs/root`. `setup` still exits 0 and passes the `install()` guard (`package.json` is embedded via `--asset package.json`), but the entry it writes points at `/$bunfs/root/bin/ares.js`, which is not usable on disk. The equivalence pass normalizes `/$bunfs/root` to the package root (and the receipt `intent` digest and path-derived receipt names that depend on it), so the four setup calls compare identical after that one normalization; the unusable entry was left for T4. |
| `src/ui/plugin.ts:322` | `createPlugin().open()` reads `./panel.js` and `./panel.css` next to the module | Resolved by `--asset src/ui`: both files are embedded. The plugin is only read when the console loads it from disk; `setup console` registers `/$bunfs/root/src/ui/plugin.ts` (same `/$bunfs/root` cause as `setup.ts`), and the plugin's own `sha256` matches between variants. |

## T3: timing and peak RSS

25% p50-wall gate per op and platform (owner decision 2026-12-19: reported
here, does not block shipping; equivalence blocks). 15 timed runs per op and
variant after 2 warm-ups, variants interleaved; CLI cwd is the fixture root
(so `status study` resolves the relative study path) and MCP cwd is the
fixture repository with the study passed as an absolute path.
Peak RSS is the maximum over the samples for CLI ops and the p50/p95 of the
per-session high-water mark for MCP.

### macOS arm64 (18 CPUs, kernel 27.2.0, Bun 1.5.0, commit `8010362`)

| op | JIT p50 / p95 wall ms | AOT p50 / p95 wall ms | JIT p50 CPU ms | AOT p50 CPU ms | JIT peak RSS MiB | AOT peak RSS MiB | p50 wall change | >=25% lower |
|---|---|---|---|---|---|---|---|---|
| `--version` | 61.4 / 66.9 | 12.7 / 14.3 | 78.5 | 10.2 | 49.3 | 22.1 | -79% | met |
| `--help` | 62.3 / 70.5 | 13.6 / 14.5 | 81.5 | 11.1 | 54.2 | 23.9 | -78% | not gated |
| `status study` | 63.4 / 84.9 | 13.2 / 15.7 | 83.0 | 10.6 | 50.7 | 24.5 | -79% | met |

| MCP over stdio | JIT p50 / p95 | AOT p50 / p95 |
|---|---|---|
| start to `tools/list` ms | 61.6 / 67.5 | 12.6 / 16.7 |
| idle RSS MiB (300 ms after `tools/list`) | 55.3 / 56.4 | 24.7 / 24.7 |
| one call (`ares_status study`) ms | 1.9 / 2.4 | 0.7 / 0.9 |
| peak RSS MiB over the session | 56.0 / 57.2 | 26.3 / 26.3 |

MCP start to `tools/list` p50 change -79%: met.

### Linux x64 (224 CPUs, kernel 6.8.0-147-generic, Bun 1.5.0, commit `8010362`)

| op | JIT p50 / p95 wall ms | AOT p50 / p95 wall ms | JIT p50 CPU ms | AOT p50 CPU ms | JIT peak RSS MiB | AOT peak RSS MiB | p50 wall change | >=25% lower |
|---|---|---|---|---|---|---|---|---|
| `--version` | 51.1 / 52.7 | 8.6 / 9.1 | 67.5 | 8.3 | 29.8 | 26.3 | -83% | met |
| `--help` | 54.7 / 57.7 | 9.6 / 10.3 | 75.3 | 9.3 | 33.3 | 29.8 | -82% | not gated |
| `status study` | 54.5 / 58.7 | 8.3 / 9.5 | 70.0 | 8.1 | 31.5 | 28.0 | -85% | met |

| MCP over stdio | JIT p50 / p95 | AOT p50 / p95 |
|---|---|---|
| start to `tools/list` ms | 56.7 / 58.8 | 10.0 / 11.3 |
| idle RSS MiB (300 ms after `tools/list`) | 41.9 / 42.3 | 30.9 / 31.1 |
| one call (`ares_status study`) ms | 3.1 / 3.6 | 1.1 / 1.4 |
| peak RSS MiB over the session | 42.4 / 42.9 | 32.0 / 32.1 |

MCP start to `tools/list` p50 change -82%: met.

Note: the remote mirror has no `node_modules`; the Linux run first executes
`bun install --frozen-lockfile`, otherwise `bun compile` fails with
`Cannot find module '@staix/cli-output' from '/$bunfs/root/src/cli-output.ts'`.

## Equivalence differences

At `8010362`, neither platform showed an unexplained difference. Every CLI call
(`--version`, `--help`, `manifest --json`, `playbook`, `status study`, `status study --json`,
and all four `setup` calls) and every MCP call was identical between variants
after masking. The MCP family session made one call per registered read-only tool
(45 calls: all 44 tools in `src/mcp-tools.ts` with `readOnlyHint`, plus
`ares_gate` with `action: "list"`, a read-only action on a write-annotated
tool). A completeness guard checked coverage against the registered tools.
The script validated successful results and expected structured refusals,
including their reasons. It masked durations after timing. The masked
transcript, exit status, files written and tool list matched.

Before normalization, the four `setup` calls differed because the compiled
build resolved `import.meta.dir` under `/$bunfs/root`. That path appeared in
`root`, MCP entry arguments and the plugin module path. The measured script
normalized `/$bunfs/root` to the package root and verified the entry's
`intent` digest and path-derived receipt names before normalizing them.
All four calls then matched, even though the compiled `setup --apply` wrote
an unusable entry pointing to `/$bunfs/root/bin/ares.js`.

The measured script also verified study-derived digests before masking
them. It kept the event count in the `study_stream` cursor and checked the
digest against the fixture ledger. It recomputed provenance hashes from
`study.json` and `ledger.jsonl` on the fresh survey fixture and checked each
provenance cursor's SHA-256 against its decoded payload. Unverified values
remained visible to the comparison.

## Current equivalence check

T4 (#302) shares the release build flags with the comparator. It embeds only
the eight producer sources listed in T2. The current check preserves durations,
including the playbook polling limits. Any `/$bunfs` path in compiled CLI or
MCP output or a written file fails the check.

After masking fixture-specific values, `--check` accepts three differences
between JIT and compiled runs:

- For standalone host setup without `--root`, compiled `root` is the executable's
  directory and `entry` runs that executable with `mcp` as its only argument.
  The check verifies both fields against each build's expected values. On
  apply it also verifies the exact Codex and Claude configs and receipts,
  including the entry digest and saved bytes. Both clients must register the
  same command, which the check uses for the compiled MCP session.
- Without `--root`, compiled `setup console` preview and apply must exit 1
  with empty stdout, the expected diagnostic about loading `plugin.ts` from
  disk and no writes. With an explicit npm root, preview, apply and undo
  must match JIT.
- The compiled reuse probe must return the JIT producer identity or the exact
  miss `compiled-producer-source-unavailable-use-npm-entry` when it cannot
  read the embedded sources.

The check also requires a Suite-managed executable to refuse host setup
with `suite-managed` and leave the fixture unchanged. It exits 0 when all
checks pass and 1 on any unexpected difference.

## Reproduce

On either platform, run the equivalence check from the current checkout.
Add `--keep-stage` to inspect the synthetic fixtures after a failure.

```sh
set -e
bun install --frozen-lockfile
bun run scripts/aot-measure.ts --check
```

To reproduce the timing tables, use the measured commit reachable through
`refs/pull/304/head`. The script on `main` has no timing mode. Run the
following from the repository root on each platform with Bun 1.5.0.

```sh
set -e
git fetch origin refs/pull/304/head
git worktree add --detach .worktrees/299-timing 801036297eb61c8a4b08ef6e36ff16089f18182c
cd .worktrees/299-timing
bun install --frozen-lockfile
ARES_MEASURE_COMMIT=801036297eb61c8a4b08ef6e36ff16089f18182c bun run scripts/aot-measure.ts --runs 15 --warmup 2
```

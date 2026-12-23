# Bun compile (AOT) measurement for ares — issue #299, T1–T3

Measurement only. No `src/`, `bin/`, or `package.json` changes are made by this
task; the only new files are `scripts/aot-measure.ts` (the measurement) and
this receipt. Both platforms were measured at commit
`968ffa8b1d166eff8a348b753acd3cdb4c7eb6bf` (branch
`test/299-bun-compile-measure` on `b6274ce`, origin/main after the Bun 1.5.0
pin), with the corrected measurement script. `bun run scripts/aot-measure.ts --check`
exits 0 at that head: T1 plus the full equivalence pass, no timing.

JIT is `bun --smol --no-env-file bin/ares.js` (the `bin/ares.js` shebang's
command, plus `--no-env-file`).
AOT is `bun compile bin/ares.js --asset src/ui --asset src/exp --asset package.json`,
then the executable is moved out of its build tree before it is run, so no
result depends on the build directory. Both variants run against the same
synthetic fixture: a fresh study created by the JIT variant
(`init <study> --question "Fixture question" --mode survey --json`) in a
per-variant temporary stage with its own `HOME`, `AGENTHUB_HOME`, and `TMPDIR`
and a `PATH` of only the fixture bin plus `/usr/bin:/bin`. No network, no real
home. Equivalence compares exit status, stdout and stderr (masked for paths,
timestamps, and durations) and the files written; MCP equivalence compares the
whole masked transcript of a session (initialize, `tools/list`, one call per
tool family)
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
| `src/lit/sources.ts:62` | TS100058 — `new RegExp` from a template with a runtime `name` | warning only; falls back to run-time compilation in the AOT build |
| `src/memory/vault-cards.ts:84`, `:87` | TS100058 — `new RegExp` from a template with a runtime `key` | warning only; same treatment |
| 1 regular expression in `@staix/mcp-stdio` | run-time compiled note | dependency, not ares source; MCP equivalence passes with it |

No type errors. T1 passes; the three warnings are accepted as-is for a first
AOT build and are not fixed in this task.

## T2: build and source-assumption items

`bun compile bin/ares.js --asset src/ui --asset src/exp --asset package.json`
builds on both platforms (macOS arm64: 69.2 MB in 0.5 s; Linux x64: 85.9 MB in
0.8 s). Without the `--asset` flags, disk reads at `import.meta.url`-relative
paths fail in the compiled build; with them, the files are embedded. Outcomes
per source-assumption item from #299:

| item | assumption | outcome |
|---|---|---|
| `src/exp/reuse-runtime.ts:50` | `producerSemantics()` hashes 8 producer sources (`attempts.ts`, `pipeline.ts`, `executor.ts`, `retention-script.ts`, `reuse.ts`, `reuse-runtime.ts`, `reuse-admission.ts`, `metrics.ts`) read next to the module via `import.meta.url` | Resolved by `--asset src/exp`: the sources are embedded and the hash is computed from the embedded bytes. No equivalence call in this task exercises reuse admission (its only caller is `src/exp/reuse-admission.ts`), so the receipt records the mechanism but does not claim an exercised equivalence; T4 should add a reuse-admission equivalence call before shipping. |
| `src/setup.ts:20` | `OWN_ROOT = fileURLToPath(new URL("..", import.meta.url))` | Not resolvable in a compiled build: `import.meta.dir` is under `/$bunfs/root/`, so `OWN_ROOT` becomes `/$bunfs/root`. `setup` still exits 0 and passes the `install()` guard (`package.json` is embedded via `--asset package.json`), but the entry it writes points at `/$bunfs/root/bin/ares.js`, which is not usable on disk. The equivalence pass normalizes `/$bunfs/root` to the package root (and the receipt `intent` digest and path-derived receipt names that depend on it), so the four setup calls compare identical after that one normalization; the underlying limitation still needs a code change or a JIT fallback and is the T4 decision. |
| `src/ui/plugin.ts:322` | `createPlugin().open()` reads `./panel.js` and `./panel.css` next to the module | Resolved by `--asset src/ui`: both files are embedded. The plugin is only read when the console loads it from disk; `setup console` registers `/$bunfs/root/src/ui/plugin.ts` (same `/$bunfs/root` cause as `setup.ts`), and the plugin's own `sha256` matches between variants. |

## T3: timing and peak RSS

25% p50-wall gate per op and platform (owner decision 2026-12-19: reported
here, does not block shipping; equivalence blocks). 15 timed runs per op and
variant after 2 warm-ups, variants interleaved, cwd the fixture repository.
Peak RSS is the maximum over the samples for CLI ops and the p50/p95 of the
per-session high-water mark for MCP.

### macOS arm64 (18 CPUs, kernel 27.2.0, Bun 1.5.0, commit `968ffa8`)

| op | JIT p50 / p95 wall ms | AOT p50 / p95 wall ms | JIT p50 CPU ms | AOT p50 CPU ms | JIT peak RSS MiB | AOT peak RSS MiB | p50 wall change | >=25% lower |
|---|---|---|---|---|---|---|---|---|
| `--version` | 53.7 / 63.1 | 11.6 / 13.1 | 72.5 | 10.0 | 46.2 | 22.1 | -78% | met |
| `--help` | 54.6 / 67.1 | 12.2 / 15.0 | 74.3 | 10.3 | 51.6 | 24.0 | -78% | not gated |
| `status study` | 56.8 / 63.5 | 12.9 / 15.2 | 76.2 | 10.6 | 48.8 | 24.5 | -77% | met |

| MCP over stdio | JIT p50 / p95 | AOT p50 / p95 |
|---|---|---|
| start to `tools/list` ms | 57.9 / 94.7 | 12.9 / 17.4 |
| idle RSS MiB (300 ms after `tools/list`) | 52.0 / 53.4 | 24.7 / 24.7 |
| one call (`ares_status study`) ms | 1.9 / 3.3 | 0.9 / 1.6 |
| peak RSS MiB over the session | 52.9 / 54.1 | 26.3 / 26.3 |

MCP start to `tools/list` p50 change -78%: met.

### Linux x64 (dgx01, 224 CPUs, kernel 6.8.0-147-generic, Bun 1.5.0, commit `968ffa8`)

| op | JIT p50 / p95 wall ms | AOT p50 / p95 wall ms | JIT p50 CPU ms | AOT p50 CPU ms | JIT peak RSS MiB | AOT peak RSS MiB | p50 wall change | >=25% lower |
|---|---|---|---|---|---|---|---|---|
| `--version` | 50.9 / 52.5 | 7.3 / 9.5 | 66.6 | 7.1 | 29.8 | 26.3 | -86% | met |
| `--help` | 54.1 / 55.3 | 8.6 / 9.7 | 72.3 | 8.3 | 33.3 | 29.8 | -84% | not gated |
| `status study` | 54.1 / 56.3 | 7.8 / 9.0 | 69.2 | 7.6 | 31.5 | 28.0 | -85% | met |

| MCP over stdio | JIT p50 / p95 | AOT p50 / p95 |
|---|---|---|
| start to `tools/list` ms | 56.2 / 57.9 | 10.1 / 11.5 |
| idle RSS MiB (300 ms after `tools/list`) | 41.9 / 42.3 | 30.9 / 31.2 |
| one call (`ares_status study`) ms | 2.6 / 3.3 | 1.0 / 1.6 |
| peak RSS MiB over the session | 42.4 / 42.7 | 32.0 / 32.2 |

MCP start to `tools/list` p50 change -82%: met.

Note: the remote mirror has no `node_modules`; the Linux run first executes
`bun install --frozen-lockfile`, otherwise `bun compile` fails with
`Cannot find module '@staix/cli-output' from '/$bunfs/root/src/cli-output.ts'`.

## Equivalence differences

No unexplained difference was found on either platform. Every CLI call
(`--version`, `--help`, `manifest --json`, `playbook`, `status study --json`,
and all four `setup` calls) and every MCP call is identical between variants
after masking. The MCP family session makes one read-only call per tool family
(21 calls: `ares_manifest`, `ares_status`, `ares_gate`, `ares_playbook`,
`ares_console_list`, `ares_lit_list`, `ares_plan_show`, `ares_attempt_list`,
`ares_autonomy_show`, `ares_watch_show`, `ares_study_stream`,
`ares_idea_report`, `ares_investigate_show`, `ares_rubric_show`,
`ares_evidence_list`, `ares_dataset_list`, `ares_paper_plan_show`,
`ares_retention_inspect`, `ares_lesson_list`, `ares_skill_list`,
`ares_lineage_show`), with each result validated (success or the mode-gated
refusal the survey fixture produces) and compared; the whole masked transcript,
exit status, files written, and tool list match.

The four `setup` calls differ before normalization only by the compiled
build's `import.meta.dir` being `/$bunfs/root`: `root`, MCP entry args, and
the plugin `module` use `/$bunfs/root` instead of the package root, and the
setup receipts embed that entry, its `intent` digest, and path-derived receipt
names. The measurement normalizes `/$bunfs/root` to the package root, masks
the `intent` digest, and verifies receipt names against the fixture's config
path before comparing, so the calls compare identical in full. This
normalization is the only build-dependent difference; the entry an AOT
`setup --apply` writes is not usable on disk, which T4 must resolve by code
change or JIT fallback.

`--check` exits 0 only when every call matches after masking and exits 1 on
anything else, so release jobs (T4) catch a new build-dependent difference.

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

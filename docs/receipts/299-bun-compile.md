# Bun compile (AOT) measurement for ares — issue #299, T1–T3

Measurement only. No `src/`, `bin/`, or `package.json` changes are made by this
task; the only new files are `scripts/aot-measure.ts` (the measurement) and
this receipt. Both platforms were measured at commit
`a854b8dcabef1b65695371a788116e9094fe7c02` (branch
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

| finding | kind | source fixability | build-flag requirement | compilation impact |
|---|---|---|---|---|
| `src/lit/sources.ts:62` | TS100058 — `new RegExp` from a template with a runtime `name` | Fixable in source: hoist the pattern to a constant or build the `RegExp` from a precompiled literal. Not fixed in this task (measurement only). | None; the build succeeds with the warning. | Warning only; the pattern falls back to run-time compilation in the AOT build. |
| `src/memory/vault-cards.ts:84`, `:87` | TS100058 — `new RegExp` from a template with a runtime `key` | Fixable in source: same hoist-to-constant treatment. Not fixed in this task. | None; the build succeeds with the warning. | Warning only; run-time compilation fallback, same as above. |
| 1 regular expression in `@staix/mcp-stdio` | run-time compiled note | Not ares source: fixable only in the pinned `@staix/mcp-stdio` 1.2.1 dependency (a dependency bump, not an ares change). | None. | Note only; MCP equivalence passes with it. |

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
| `src/setup.ts:20` | `OWN_ROOT = fileURLToPath(new URL("..", import.meta.url))` | Not resolvable in a compiled build: `import.meta.dir` is under `/$bunfs/root/`, so `OWN_ROOT` becomes `/$bunfs/root`. `setup` still exits 0 and passes the `install()` guard (`package.json` is embedded via `--asset package.json`), but the entry it writes points at `/$bunfs/root/bin/ares.js`, which is not usable on disk. The equivalence pass normalizes `/$bunfs/root` to the package root (and the receipt `intent` digest and path-derived receipt names that depend on it), so the four setup calls compare identical after that one normalization; the underlying limitation still needs a code change or a JIT fallback and is the T4 decision. |
| `src/ui/plugin.ts:322` | `createPlugin().open()` reads `./panel.js` and `./panel.css` next to the module | Resolved by `--asset src/ui`: both files are embedded. The plugin is only read when the console loads it from disk; `setup console` registers `/$bunfs/root/src/ui/plugin.ts` (same `/$bunfs/root` cause as `setup.ts`), and the plugin's own `sha256` matches between variants. |

## T3: timing and peak RSS

25% p50-wall gate per op and platform (owner decision 2026-12-19: reported
here, does not block shipping; equivalence blocks). 15 timed runs per op and
variant after 2 warm-ups, variants interleaved, cwd the fixture repository.
Peak RSS is the maximum over the samples for CLI ops and the p50/p95 of the
per-session high-water mark for MCP.

### macOS arm64 (18 CPUs, kernel 27.2.0, Bun 1.5.0, commit `a854b8d`)

| op | JIT p50 / p95 wall ms | AOT p50 / p95 wall ms | JIT p50 CPU ms | AOT p50 CPU ms | JIT peak RSS MiB | AOT peak RSS MiB | p50 wall change | >=25% lower |
|---|---|---|---|---|---|---|---|---|
| `--version` | 65.8 / 82.3 | 13.3 / 25.8 | 82.8 | 10.7 | 48.3 | 22.1 | -80% | met |
| `--help` | 58.6 / 70.6 | 12.7 / 14.4 | 79.6 | 10.4 | 53.0 | 23.9 | -78% | not gated |
| `status study` | 71.3 / 106.6 | 14.3 / 22.0 | 79.7 | 11.6 | 49.8 | 24.5 | -80% | met |

| MCP over stdio | JIT p50 / p95 | AOT p50 / p95 |
|---|---|---|
| start to `tools/list` ms | 76.5 / 99.7 | 15.0 / 17.8 |
| idle RSS MiB (300 ms after `tools/list`) | 51.4 / 54.8 | 24.7 / 24.7 |
| one call (`ares_status study`) ms | 2.2 / 3.2 | 1.1 / 2.3 |
| peak RSS MiB over the session | 52.0 / 55.7 | 26.3 / 26.3 |

MCP start to `tools/list` p50 change -80%: met.

### Linux x64 (dgx01, 224 CPUs, kernel 6.8.0-147-generic, Bun 1.5.0, commit `a854b8d`)

| op | JIT p50 / p95 wall ms | AOT p50 / p95 wall ms | JIT p50 CPU ms | AOT p50 CPU ms | JIT peak RSS MiB | AOT peak RSS MiB | p50 wall change | >=25% lower |
|---|---|---|---|---|---|---|---|---|
| `--version` | 50.4 / 52.8 | 6.9 / 8.0 | 64.9 | 6.7 | 29.8 | 26.3 | -86% | met |
| `--help` | 53.9 / 55.7 | 8.4 / 10.0 | 73.0 | 8.0 | 31.5 | 29.8 | -84% | not gated |
| `status study` | 54.3 / 56.4 | 7.5 / 8.3 | 69.4 | 7.3 | 33.3 | 28.0 | -86% | met |

| MCP over stdio | JIT p50 / p95 | AOT p50 / p95 |
|---|---|---|
| start to `tools/list` ms | 55.9 / 59.5 | 9.1 / 10.6 |
| idle RSS MiB (300 ms after `tools/list`) | 41.7 / 42.1 | 30.9 / 31.1 |
| one call (`ares_status study`) ms | 2.5 / 2.8 | 0.9 / 1.6 |
| peak RSS MiB over the session | 42.2 / 42.7 | 32.0 / 32.2 |

MCP start to `tools/list` p50 change -84%: met.

Note: the remote mirror has no `node_modules`; the Linux run first executes
`bun install --frozen-lockfile`, otherwise `bun compile` fails with
`Cannot find module '@staix/cli-output' from '/$bunfs/root/src/cli-output.ts'`.

## Equivalence differences

No unexplained difference was found on either platform. Every CLI call
(`--version`, `--help`, `manifest --json`, `playbook`, `status study --json`,
and all four `setup` calls) and every MCP call is identical between variants
after masking. The MCP family session makes one call per registered read-only tool
(45 calls: all 44 tools in `src/mcp-tools.ts` with `readOnlyHint`, plus
`ares_gate` with `action: "list"`, a read-only action on a write-annotated
tool). A completeness guard fails the check if the call list does not cover
exactly the registered read-only tools, so a new read-only tool cannot
silently escape equivalence. Each result is validated (success, or the
structured refusal the survey fixture produces for mode-gated tools) and
compared; the whole masked transcript, exit status, files written, and tool
list match.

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

Study-derived digests are likewise masked only after verification, never
wholesale: the `study_stream` nextCursor is normalized only when its digest
equals the fixture ledger's sha256; the provenance `sourceSha256`, proof
hashes, and cursor payloads are normalized only when they equal a
recomputation from the fixture study's captured files (`study.json` and
`ledger.jsonl` on a fresh survey fixture), done the same way
`src/provenance.ts` captures them. A digest that does not verify is left
untouched and fails the comparison.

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

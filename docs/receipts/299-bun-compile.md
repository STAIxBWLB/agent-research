# Bun compile (AOT) measurement for ares — issue #299, T1–T3

T1 to T3 leave the product and package unchanged. The current script runs
only the build and equivalence check. Its regression test imports the same
masking function without starting a build. Both platforms were timed at commit
`801036297eb61c8a4b08ef6e36ff16089f18182c` (branch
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
and timestamps) and the files written; MCP equivalence compares the
whole masked transcript of a session (initialize, `tools/list`, one call per registered
read-only tool plus gate list) plus exit status and files written. `--check` runs T1 and the equivalence pass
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
0.8 s). Without the `--asset` flags, disk reads at `import.meta.url`-relative
paths fail in the compiled build; with them, the files are embedded. Outcomes
per source-assumption item from #299:

| item | assumption | outcome |
|---|---|---|
| `src/exp/reuse-runtime.ts:50` | `producerSemantics()` hashes 8 producer sources (`attempts.ts`, `pipeline.ts`, `executor.ts`, `retention-script.ts`, `reuse.ts`, `reuse-runtime.ts`, `reuse-admission.ts`, `metrics.ts`) read next to the module via `import.meta.url` | Resolved by `--asset src/exp`: the sources are embedded and the hash is computed from the embedded bytes. No equivalence call in this task exercises reuse admission (its only caller is `src/exp/reuse-admission.ts`), so the receipt records the mechanism but does not claim an exercised equivalence. |
| `src/setup.ts:20` | `OWN_ROOT = fileURLToPath(new URL("..", import.meta.url))` | Not resolvable in a compiled build: `import.meta.dir` is under `/$bunfs/root/`, so `OWN_ROOT` becomes `/$bunfs/root`. `setup` still exits 0 and passes the `install()` guard (`package.json` is embedded via `--asset package.json`), but the entry it writes points at `/$bunfs/root/bin/ares.js`, which is not usable on disk. The equivalence pass normalizes `/$bunfs/root` to the package root (and the receipt `intent` digest and path-derived receipt names that depend on it), so the four setup calls compare identical after that one normalization; the underlying limitation still needs a code change or a JIT fallback and is the T4 decision. |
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

No unexplained difference was found on either platform. Every CLI call
(`--version`, `--help`, `manifest --json`, `playbook`, `status study`, `status study --json`,
and all four `setup` calls) and every MCP call is identical between variants
after masking. The MCP family session makes one call per registered read-only tool
(45 calls: all 44 tools in `src/mcp-tools.ts` with `readOnlyHint`, plus
`ares_gate` with `action: "list"`, a read-only action on a write-annotated
tool). A completeness guard fails the check if the call list does not cover
exactly the registered read-only tools, so a new read-only tool cannot
silently escape equivalence. Each result is validated: successes must carry a
result, and refusals must be the structured refusal the survey fixture
produces for that tool, including its expected reason (mode gate, missing
stored object, or the fixture PATH's missing `amem`), so a refusal for an
unrelated reason fails even when both variants refuse identically. The measured revision masked durations after timing. The current
check preserves durations, including the playbook polling limits. The whole masked transcript, exit status, files written, and
tool list match.

The four `setup` calls differ before normalization only by the compiled
build's `import.meta.dir` being `/$bunfs/root`: `root`, MCP entry args, and
the plugin `module` use `/$bunfs/root` instead of the package root, and the
setup receipts embed that entry, its `intent` digest, and path-derived receipt
names. The measurement normalizes `/$bunfs/root` to the package root, normalizes
the `intent` digest only after verifying it against the entry this fixture's
variant actually wrote (package root for JIT, `/$bunfs/root` for AOT), and
verifies receipt names against the fixture's config path before comparing,
so the calls compare identical in full. This
normalization is the only build-dependent difference; the entry an AOT
`setup --apply` writes is not usable on disk, which T4 must resolve by code
change or JIT fallback.

Study-derived digests are likewise masked only after verification, never
wholesale: the `study_stream` nextCursor keeps its event count and is
normalized only in its digest, which must equal the fixture ledger's sha256;
the provenance `sourceSha256`, proof hashes, and cursor payloads are
normalized only when they equal a recomputation from the fixture study's
captured files (`study.json` and `ledger.jsonl` on a fresh survey fixture),
done the same way `src/provenance.ts` captures them, and a provenance cursor
is normalized only after its sha256 checksum verifies against its decoded
payload. A digest that does not verify is left untouched and fails the
comparison.

`--check` exits 0 only when every call matches after masking and exits 1 on
anything else, so release jobs (T4) catch a new build-dependent difference.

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

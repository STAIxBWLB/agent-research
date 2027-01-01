# agent-research (`ares`)

Research engine for the agent family ([agent-hub](https://github.com/STAIxBWLB/agent-hub), [agent-mem](https://github.com/STAIxBWLB/agent-mem), [vault-mem](https://github.com/STAIxBWLB/vault-mem), [agent-console](https://github.com/STAIxBWLB/agent-console)). The plan and phases are in [#1](https://github.com/STAIxBWLB/agent-research/issues/1).

This checkout implements A1 literature studies, A2 container experiments and the A3 plan DAG: an append-only ledger, approval gates, verified reference identifiers, frozen candidate snapshots, separate evaluator containers, attempt records and a resumable controller with read-only hub task references. Investigation selection, idea decisions, winner/no-winner results, declared ablations, reserved-seed final evaluation and exploratory posthoc results are available. Paper check/build and build-bound review gates render evidence-backed Markdown. A5 adds amem lesson reads/archive and a reviewed skill proposal queue. A6 adds local client setup, registered-study console panels and confirmed decisions, and finite literature watch passes. Per-phase autonomy (`auto`, `gates`, `copilot`, `step`) sets how far each phase runs before a recorded approval, and `study export` writes a content-free dataset bundle. Automatic idea generation/writing/reviewing remains later work.

## Install

Choose either a standalone install or Suite management.

### Standalone install

Keep the directory printed by `bun pm bin -g` on `PATH` in new shells.

<!-- facts:install -->
Requires Bun 1.5.0 or newer. Install from npm:

```sh
bun add -g @staix/agent-research
ares --help
```
<!-- /facts:install -->

0.1.0 was the first npm release. v0.2.0 was tagged but never published because its release smoke failed; 0.2.1 carries the fix without moving that tag.

Or run from a checkout:

```sh
bun install --frozen-lockfile
bun bin/ares.js --help
```

### Install with asuite

On macOS or Linux, install [Agent Suite](https://github.com/STAIxBWLB/agent-suite#install) and make sure Bun 1.5.0 or newer is on `PATH`. Check `bun --version` before previewing the installation.

```sh
export PATH="$HOME/.local/bin:$PATH"
asuite install ares --dry-run
asuite install ares
command -v ares
ares --help
```

Keep `$HOME/.local/bin` on `PATH`. If Suite preserved an existing executable, check its owner. To switch, move your standalone file outside `PATH`, rerun `asuite install ares` and check `command -v ares` and `asuite list`. Use `asuite update ares` for the Suite-managed copy. Preview MCP registration with `asuite sync --tools ares --hosts claude`. Review the preview before adding `--apply`. Use a single owner for the host entry.

### Compiled executable

For macOS arm64 (`aarch64-apple-darwin`) and Linux x64 (`x86_64-unknown-linux-gnu`),
look for `ares-v<version>-<target>.tar.gz` and the matching `.sha256` on the
[release page](https://github.com/STAIxBWLB/agent-research/releases).
Download both into an empty directory. Run `shasum -a 256 -c ares-v<version>-<target>.sha256`
with the actual filename before extracting the single `ares` executable.
If the checksum fails, stop. If the pair is unavailable for your platform,
use the npm installation above to run with Bun (JIT).

The `bun --smol <root>/bin/ares.js` examples in `ares playbook` refer to
the npm entry. For a standalone native installation, replace that command
prefix with the absolute path to the executable.

Move the executable to its permanent location before setup. Standalone
`ares setup <host> --apply` registers that executable with `mcp` as its only
argument. With `--root ABS`, it registers the npm entry instead. The console
loads its plugin from disk, so use `ares setup console --apply --root ABS`
with the absolute npm package directory, or let Agent Suite register it.
For `compiled-producer-source-unavailable-use-npm-entry`, run stage reuse
from the npm installation.

### Standalone host setup

In the examples below, `ares` means the executable `bin/ares.js`; use `bun bin/ares.js` from the checkout when it is not on PATH. Register its MCP entry with an agent client using a write-free preview, then apply only the inspected plan:

```sh
ares setup all --json
ares setup all --apply --json
ares setup agy --apply --json
ares setup console --apply --json
```

Targets are `claude`, `codex`, `kimi`, `pi`, `qwen`, `jcode`, `agy`, `all` and `console`. `all` covers the six user-level agent clients; it excludes workspace-local `agy` and the separate console registration. Run `setup agy` from its workspace. Setup edits only the ares MCP server entry. The package supplies its research instruction block through the manifest, and host tooling installs that block. The npm command is `bun --smol <root>/bin/ares.js mcp`.

Setup is dry-run by default and lists config, receipt and lock paths plus the entry it would change. `--apply` writes a private receipt under `$AGENTHUB_HOME/research/setup/` before changing the client file, is idempotent, and preserves unrelated settings. `--undo` restores the prior entry while the installed entry is unchanged. If you removed the installed entry yourself, undo consumes its receipt and leaves the config as-is. Edits to the installed entry are refused and retained. Config/receipt links and foreign-owned mutable paths are refused. A per-config exclusive lock serializes writers; a stale lock requires checking that its owner is no longer active before manual cleanup. Setup refuses to preview or apply changes to an MCP entry managed by asuite and directs you to run `asuite sync`. When an ares receipt exists, `--undo` also refuses an asuite-managed entry and directs you to `asuite sync`. Preview, apply and receipt-backed undo refuse a relative `AGENT_SUITE_HOME` and unreadable or linked suite receipts. With no ares receipt, undo leaves the entry alone and reports `change: "none"` and `applied: false`, regardless of suite receipt state or `AGENT_SUITE_HOME`. `AGENTHUB_HOME`, if set, must be absolute for setup to locate its own receipts.

In an Orca-managed profile, setup redirects `CLAUDE_CONFIG_DIR` to the personal `~/.claude.json` and `CODEX_HOME` to the personal `~/.codex/config.toml`. Preview shows the personal file, and apply leaves the profile copy untouched. Agent setup from an asuite installation under `pkgs/ares/` refuses preview and apply with `suite-managed` even before a suite receipt exists. Use `asuite sync` to preview registration. For Antigravity, run `asuite sync --hosts agy --workspace .` from the workspace. Undo still follows the receipt rules above.

`--root ABS` selects and pins an existing agent-research release root, including its `package.json` and `bin/ares.js`; relative roots are refused. For example, preview `ares setup codex --root /absolute/releases/0.1.0 --json`, then add `--apply`. Console registration writes the API-1 `{api, tool, module, sha256}` manifest at `$AGENTHUB_HOME/console/plugins/ares.json`, or `ares@<version>.json` with `--root`. The module is the absolute `<root>/src/ui/plugin.ts` path. Re-run setup after a package change; use the same versioned root when undoing its console registration. The console loader verifies the module hash and trusted package tree. Setup starts no client or console process.

## Literature workflow

```sh
ares init study --question "How do research agents verify citations?"
ares scope study --file scope.json          # question, subquestions, include, exclude, yearFrom, yearTo, maxCandidates
ares gate approve study scope
ares lit search study "citation verification agents" --intent lexical
ares lit queries study                      # per-query yield by intent
ares lit list study
ares lit screen study <id>... --include --reason "on topic"
ares lit flow study --markdown              # selection flow table with {{n:lit.flow.*}} numbers
ares lit card study <id> --file card.json   # summary, claims, methods, findings, limitations, relevance, datasets, results, motivation, passages
ares lit verify study
ares gate approve study screen
ares lit bib study                          # writes study/refs/references.bib
ares cite check study draft.md              # exit 1 on unknown or unverified [@keys]
```

`ares init` starts a survey study in `gates` mode when `--mode` and `--autonomy` are omitted. An empty or unknown value for either is a usage error and creates nothing.

Generated BibTeX emits `doi` and `url` verbatim for biblatex/biber or a style that handles those fields verbatim.

`ares playbook` prints the full standalone workflow and its rules. Command results default to text. Views omit internal hashes and use relative times. Checks put findings first and list skipped executor prerequisites. Preview commands print the confirmation command for the reviewed inputs. The `lit list` table shows identifier, year, status, verification and title. Include `--json` when you need authors or abstracts. Use `--json` for compact machine output on commands that support it, `--color=auto|always|never` to control color, or `--ascii` for ASCII markers. Results go to stdout and diagnostics go to stderr. Usage errors exit 2. Run `ares --help` for the grouped overview or `ares help <command>` for usage, flags and examples.

`lit search --intent lexical|semantic|background` records why a query was issued: exact terms and acronyms, a concept description, or adjacent foundations. Without it the `lit.search` event keeps its earlier shape and reports as `unspecified`. Each candidate a search creates stores that search's id (`firstQuery`, `search-<n>` by order in the ledger); later merges never change it, and candidates from older studies have none. `lit queries` lists every search with its intent, sources, added/merged counts and how many of the candidates it first added are now included, excluded or still new, plus a per-intent summary, the queries with no included yield and the count of unattributed candidates. ares does not write, rank or embed queries. `study export --bundle` keeps query text out and adds the intent to `lit.search` rows and a per-intent summary to `counts.litQueries`.

`lit flow` reports the selection flow from the ledger and candidate file alone: search window (first and last search, `--year-from` values given, scope years), records per source, total records, duplicates merged, unique candidates, screened, excluded by code, unscreened, included, identifier-verified and with extraction cards. `scope.json` may declare `exclusionCodes: [{"code": "off-topic", "label": "Outside the review topic"}]` (at most 30, lower-case slugs); `lit screen --exclude --code off-topic` records one, an undeclared code is refused, and without codes every exclusion counts as one `uncoded` group. Manuscripts cite the counts as `{{n:lit.flow.records}}`, `duplicates`, `unique`, `screened`, `excluded`, `excluded.<code>`, `unscreened`, `included`, `verified` and `cards`; they resolve in survey and experiment studies only while the `screen` gate is approved for the current included set, and give `unresolved-ref` otherwise. `lit flow --markdown` prints a table whose numbers are those placeholders, ready to paste. Searches record `--year-from` only when it is given.

Tag include decisions with `ares lit screen <dir> <id>... --include --sq SQ1,SQ2`. IDs follow the scope's subquestion order. Supplied tags replace the candidate's tags, an include without tags preserves them, and an exclusion clears them. Tags stay bound to the text they were assigned to. `ares lit flow <dir> --by sq --json` groups included, verified and card counts by current subquestion and includes an untagged bucket. A paper tagged to two questions counts in both rows and only once in the totals. `ares gate list` shows the screen precheck for included papers with missing verification or missing or unreadable cards, up to 100 IDs per list plus full counts. The precheck is informational. The JSON candidate list shows active tags in `sq` and stale tags in `staleSq`.

`lit search --limit` is per source (1 to 50, default 20): each selected source is asked for that many records, so `--source all --limit 12` requests up to 36. It differs from the scope's `maxCandidates`, which caps the candidates stored in the study across all searches.

When `--source` is omitted, `lit search` uses the exact subquestion's `subquestionSources` entry, then scope `defaultSources`, then all sources. Each configured list has one to three unique values from `openalex`, `s2` and `arxiv`. Scope setup warns when Semantic Scholar is configured without `S2_API_KEY`. `--source kci` searches the Korea Citation Index Open API (articleSearch) and is opt-in only: it is never part of `all`, scope sources or watch queries, and without `KCI_API_KEY` the search refuses and names the variable. KCI records keep title, authors, year, journal, DOI and a KCI landing URL, never abstracts. A KCI article id is not a verification identifier: a KCI record verifies only through its DOI, so a record without a DOI stays unverified and cannot enter `references.bib`. A source that responds with HTTP 429 gets up to two retries with bounded waits. A `Retry-After` beyond 2.5 seconds skips that retry. Search results and the ledger report attempted and skipped sources, and `lit queries` includes per-source return and skip counts.

Use `ares lit add <dir> --doi DOI`, `--arxiv ID` or `--isbn ISBN` to add one exact candidate without a free-text search. DOI and arXiv use their verification lookups, and ISBN uses Open Library. An equivalent ISBN-10 or ISBN-13 points to the same candidate. Re-adding an identifier preserves screening and its existing ID. New candidates start unscreened and unverified. An ISBN alone is an intake identifier, while verification still requires a DOI or arXiv ID.

For a DOI- and arXiv-less document, run `ares lit document add <dir> --file document.json` (MCP `ares_lit_document_add`). Declare `url`, `title`, `publisher`, `type` (`misc` or `techreport`), and either `issueDate` (YYYY-MM-DD) or `version` with an integer `year`. Screen the returned `document:<sha256>` ID and run `ares lit verify <dir> <id>` to pin the exact file bytes. Explicitly approve that ID with `ares gate approve <dir> <id>` after reviewing the declaration and pin. An included and approved document can enter `lit bib` and pass plain citation checks. `lit list --json` shows `verificationGrade: "document"` and `lit flow` counts it under `documentVerified`, separately from DOI/arXiv.

Use a direct public HTTPS PDF or HTML URL. The lookup accepts up to 2 MiB in 20 seconds and stores the hash and check details. Run `lit verify` with the ID to recheck it. A failed fetch or differing bytes suspend eligibility and preserve the original pin. Use a stable URL for a replacement version. Metadata edits require a fresh explicit approval. Document verification establishes no claim support and does not satisfy passage verification.

Candidates and watch configuration require a physical `literature/` directory and regular files. Commands refuse linked directories or files with instructions to restore them. Card reads also require a physical `literature/cards/` directory. With a physical `literature/`, paper check reports cited cards behind a linked `cards/` directory as unreadable, and flow and status count only physical card files.

Cards can record `evidenceLevel` (`full-text`, `abstract` or `secondary`) and up to 20 `followUps`. Overwriting a card requires `--reason TEXT`; up to eight prior versions, hashes and reasons stay under `literature/card-history/`. Use `ares lit card export <dir> --format md|csv [--by sq]` for a local report. Report mode takes no vault options, and grouped reports give a row for each active subquestion or the untagged bucket. A leading organization appears as `corporateAuthor` in the citation label. BibTeX preserves mixed bylines in order and braces each organizational name. History drops the oldest version when it reaches the 1 MiB serialized limit. Report mode skips unreadable cards and lists their IDs in `unreadableCards` with `--json` or MCP.

Cards can be reused across studies through vault-mem reference notes, as a planning aid only. Both card commands need the current `scope` gate, like `lit card`. `lit card export <dir> <id>... --vault ID` previews the cards (own cards whose identifier is verified in this study) with provenance `{studySha256, extractedAt, extractor: {kind, modelFamily?}}`, where `extractedAt` and `extractor.kind` come from the `lit.card` event that recorded the card, not from the exporter; rerun with `--confirm FINGERPRINT` to write each one under an `ares card` section of the single reference note whose `doi` or `arxiv_id` matches, guarded by the note hash. vault-mem search indexes `doi` and `citekey` but not `arxiv_id`, so arXiv-only papers are found through their arXiv DOI, citekey, bare id or title and then matched on the frontmatter key exactly; a note whose frontmatter or card section does not fit in 64 KiB, or whose card section is duplicated or has no json block, is refused rather than skipped or appended to. Room for the export receipt is checked before any vault write, so a full ledger changes nothing. `lit card import <dir> <id>... --vault ID` copies a card back only for an included candidate whose identifier is verified in this study and stores it with `reused: {from: "vault", vault, note, at, provenance}`. A reused card never verifies a reference, screens a candidate, changes a gate or the bibliography, and never counts as support evidence. `lit card list` shows each card's fields and reuse record, and `paper check` (and so `review show`) lists cited candidates backed by reused cards under `reusedCards` and cited cards it cannot read under `unreadableCards`; each appears only when nonempty, so reports without them keep their bytes, and neither blocks the check. Cards also accept optional `datasets`, `results` and `motivation` (at most 4,000 characters each).

`lit export-refs <dir> [<id>...] --vault ID [--with-cards] [--confirm FINGERPRINT]` (MCP `ares_lit_export_refs`) archives verified references in vault-mem. It selects the given ids, or every included candidate with a verified DOI or arXiv identifier; an excluded, unverified or unknown id refuses. Existing `reference` notes are matched by the verified identifier (the DOI when the candidate has one, since `lit verify` checks the DOI first, otherwise the arXiv id), or by `citekey` when the note has neither `doi` nor `arxiv_id`; a note with the same citekey but a different identifier refuses as a conflict, and more than one match refuses, and so does a vault-mem search that returns its full page of 500 notes for one identifier. Each of `doi`, `arxiv_id` and `citekey` is read from one top-level line, with the key bare or quoted as vault-mem writes it (`"doi": "10.1/x"`) and a plain, single- or double-quoted single-line value; any other line naming the key (a block scalar, an anchor, a trailing comment, an explicit or flow key, a repeat) refuses instead of being read as missing. A missing note is planned as `create`: a validated `vmem new` with `type: reference`, `citekey`, the verified `doi` or `arxiv_id` (never both), `year`, `authors`, a description bounded to vault-mem's 200 characters, a note stem in vault-mem's `[a-z0-9-]` alphabet, and the `source` URI `ares:study/<SHA-256 of the study id>/candidate/<SHA-256 of the candidate id>`; the vault needs a `references` MOC note. Each create re-checks the vault just before writing and refuses if another writer added a matching note meanwhile. An existing note is never rewritten; with `--with-cards` it gains this study's own card under `ares card` only when it has none. Without `--confirm` the command is a write-free preview with a `fingerprint` that binds the plan, every matched note hash and the directory the vault id is registered to; confirm re-checks that directory before and after every vault write and stops if the vault was re-registered, keeping the receipt for a write that landed meanwhile. vault-mem addresses a vault by id only, so this narrows but cannot close that window; closing it needs a vault-mem write option that pins the directory. With `--confirm` it holds the study lock for the whole run, so screening or card changes wait until the receipt is written. It needs the `screen` gate (approved automatically in auto mode), refuses when the vault or the study changed since the preview, checks that the ledger has room for the receipt before any vault write, and records `lit.refs.exported` with each written note path and its hash; a created note is receipted even when its card append then fails, and an appended card is receipted from vmem's own write result. A write vault-mem applied but whose vault log entry failed is still receipted and reported as a `vault-log` warning. A confirm that fails partway keeps the receipt for what landed but records no gate approval. A confirm starts no vault call after 8 minutes, so it always finishes inside the study lock's 10-minute reclaim age; notes written before that bound are receipted and the next preview plans the rest. Vault refusals name only the vmem issue codes. It never writes vault files directly.

## Literature watch workflow

A watch is a saved, bounded search pass for either a survey or an experiment study. It is not a resident watcher. Configure an initialized study with a scope first; in gates mode, approve its current scope before running:

```json
{
  "v": 1,
  "queries": [
    {"id": "recent", "query": "synthetic research topic", "source": "all", "yearFrom": 2020, "limit": 20}
  ],
  "rubric": "Display this context beside new candidates for the human screener."
}
```

```sh
ares lessons study --for "refresh the literature watch"
ares watch set study --file watch.json
ares watch run study --json
ares watch show study --json
```

There are at most 20 uniquely named queries, each at most 500 characters, with source `openalex|s2|arxiv|all`, optional yearFrom and limit 1..50 (default 20). The rubric is at most 8,000 UTF-8 bytes and is display-only: ares never scores against it. `watch set` writes bounded `literature/watch.json` and `watch.set`; identical stored bytes are a no-op. Valid input can repair corrupt JSON and malformed version values, including string "1", null, a missing v or fractional 1.5; the refusal says to set v to 1. Only a safe integer v greater than 1 is an unsupported future version, which remains unchanged. Read failures name the file and set/restore recovery.

When a watch query omits its source, it uses the matching scope subquestion sources, then the scope default sources, then all sources.

A query's `limit` is per source, as in `lit search`: each selected source is asked for that many records. `watch set` and `watch show` report the consequence in `perRun`, with the sources, `limitPerSource` and `maxRecords` of each query and the sum for one run. A query with `"source": "all"` and `"limit": 12` therefore requests up to 36 records. The numbers count requested records, before duplicates merge, not new candidates; a source that ignores the requested page size can return more. The report follows the current scope and is not stored. Without a readable scope, a query that omits its source has `null` sources and maximum, and so does the run's sum.

`watch run` holds one study lock for the full pass, reusing the existing scope gate and `lit search` merge path for each query. Other mutating commands for that study, including another watch start, are refused until it finishes. At the maximum, sequential HTTP deadlines can total 20 minutes (20 queries x 3 sources x 20 seconds), plus parsing and local file work. Queries do not run in parallel and ares starts no timer, daemon or recurring process. Each query records `lit.search`, then one `watch.ran` records counts, source errors as host/status only, the stored config byte hash, and up to 500 surviving new candidate ids plus their full total. The rubric stays in config rather than being copied to every run. Aggregate `added` retains the per-query search counts, even when a later merge absorbs an earlier new record. CLI `watch run` waits for completion; a run where every source fails is still recorded and exits 1.

MCP `ares_watch_run` is always detached: after validating config, scope and query years under the study lock, it returns `{started:true,configSha256}`. This acknowledges admission, not completion. The same MCP process runs the finite pass while remaining responsive to ping and tool listing; no separate background daemon is spawned. Use `ares_watch_show` to inspect the eventual `watch.ran` outcome, including `ok:false` if every source failed. A second start while the study is locked refuses; wait for the recorded outcome before starting another pass.

Watch never includes, excludes or verifies candidates, and never approves the screen gate. New records remain `new`; existing screening states survive merges. Inspect `watch show`, then screen and verify through the normal literature workflow. Show is read-only, with current config/rubric, the `perRun` maximum, the ten most recent runs, and a bounded list of still-new candidates. That list holds up to 500; `--limit` (MCP `limit`, 1 to 500) shortens it and nothing else, which is how an MCP client gets the runs and `perRun` when the result is over 2 MiB. The `watch.run` plan step takes `{}` and returns `{added}`; an all-source failure fails the node.

## Scheduling watch passes

Recurrence belongs to the person. Ares does not register or enable a schedule. Choose one of these approaches and replace every absolute path, task class and peer with values for the intended project.

### Agent-hub schedule

Merge an entry into that project's machine-local `.agenthub/config.local.json` (not committed `config.json`):

```json
{
  "schedules": [
    {
      "id": "ares-watch",
      "every": "1h",
      "class": "implement",
      "title": "Run one saved literature watch",
      "owner": "codex",
      "queue": "ready",
      "detail": "Run one pass: /absolute/path/to/bun --smol /absolute/path/to/agent-research/bin/ares.js watch run /absolute/path/to/study --json. Inspect new candidates; do not screen automatically."
    }
  ]
}
```

Use an existing class and configured peer. Agent-hub requires intervals of at least 15 minutes; `every` accepts `<n>m`, `<n>h` or `<n>d`. This schedule proposes a board task for the peer, never executes the command itself. The peer must accept and perform the task through its normal workflow. A still-open task from the previous scheduled run prevents another proposal; held or missed periods do not replay as a burst. The person can inspect it with `ahub schedule list`. Only the person's local configuration enables this behavior.

### User cron

A user crontab can run one pass directly, without agent-hub. The absolute Bun executable and ares entrypoint avoid cron's restricted PATH:

```cron
0 * * * * /absolute/path/to/bun --smol /absolute/path/to/agent-research/bin/ares.js watch run /absolute/path/to/study --json >> /absolute/path/to/ares-watch.log 2>&1
```

Use the intended user's HOME/family configuration and required search environment, with the study scope already approved. This is a user crontab line, with no username column. Overlapping runs are refused by the study lock; cron does not bypass approval or screening. Neither recipe creates an ares resident watcher.

## Experiment workflow

Requires Docker on the executor host and, for SSH execution, a configured SSH alias that works with `BatchMode=yes`. Images must already contain dependencies; ares does not build them and experiments have no network access. Survey is the default mode; mode is fixed at init, so create a separate experiment study.

```sh
ares init experiment --question "Does this candidate improve the declared metric?" --mode experiment
# Write experiment/task/task.md and experiment/task/evaluator/ before setting the protocol.
ares protocol experiment --file protocol.json
ares executor set experiment --kind ssh --host gpu-host --workdir /private/owned/ares
# Or: ares executor set experiment --kind local --workdir /private/owned/ares
ares executor check experiment
ares gate approve experiment design
ares attempt run experiment --repo /absolute/candidate-repo --commit <full-40-hex-SHA> --seed 1 --run main --label baseline --detach
ares attempt reconcile experiment
ares attempt list experiment
ares attempt show experiment <id>
ares attempt logs experiment <id> --stage candidate --stream stderr --tail 16384
# To stop a running attempt:
ares attempt cancel experiment <id> --reason "stop this run"
```

Executor hosts need `tar --no-xattrs` support (GNU tar >=1.27 or bsdtar). Unsupported implementations such as BusyBox tar fail with the generic "stage log collection failed" executor error; ares does not fall back to archives containing metadata.

Create the executor workdir on that host, owned by its user with mode `0700`. The path is required and absolute; a shared `/tmp` default is not used. `executor check` reports the Docker server version, image availability and non-root uid:gid, and may pull missing images. Text mode reports independent probes and marks checks with failed prerequisites as skipped. The JSON and MCP paths stop on the first failure. It stores the alias, never SSH credentials.

The task contains `task.md`, evaluator entrypoint/data under `evaluator/`, and optional `rubric.md`. Use regular files only, at most 500 files and 64 MiB total; symlinks are refused. A protocol has this shape (the pinned BusyBox image below can run the synthetic shell fixtures):

```json
{
  "v": 1,
  "method": "Compare a frozen candidate using the declared evaluator",
  "candidate": {
    "image": "busybox@sha256:a7dbc319b1438115a207e11930dc4bb3e643dcb3ec0bdd694bb36cd8fad289ec",
    "command": ["sh", "/workspace/candidate.sh"]
  },
  "evaluator": {
    "image": "busybox@sha256:a7dbc319b1438115a207e11930dc4bb3e643dcb3ec0bdd694bb36cd8fad289ec",
    "command": ["sh", "/eval/evaluate.sh"]
  },
  "metrics": [{"name": "score", "unit": "points", "direction": "max"}],
  "seeds": [1],
  "limits": {"cpus": 1, "memoryMb": 64, "pidsLimit": 64, "wallSeconds": 30, "gpus": 0},
  "network": "none",
  "budget": {"maxAttempts": 4, "maxWallHours": 1, "maxGpuHours": 0}
}
```

Commands are argv arrays, never shell strings. An optional `candidate.env` accepts bounded strings; secret-like keys and `ARES_SEED`, `__proto__`, `constructor`, `prototype` are refused. The selected declared seed is supplied to both stages as `ARES_SEED`.

The candidate gets its frozen Git archive at `/workspace:ro` and writable `/out`, with no evaluator or `/result` mount. A different container gets `/eval:ro`, `/candidate:ro` and writable `/result`. Both use network none, read-only root filesystems, a temporary `/tmp`, dropped capabilities, no-new-privileges, protocol resource limits and the executor user's non-root uid:gid. The commit must be a full 40-hex SHA; the archive is capped at 256 MiB and ignores later HEAD/worktree edits.

V1 protocols can reference large or private inputs already on the executor, staged by a person or an external setup script. Hash a directory with `ares executor inputs hash experiment /absolute/staged/input --json` (MCP `ares_executor_inputs_hash`); ares never downloads inputs or copies their contents into the study. Declare optional protocol `inputs`, for example `{ "weights": { "path": "/absolute/staged/weights", "sha256": "<manifest digest>", "mount": { "candidate": "/in/weights", "evaluator": "/in/weights" } } }`. At most 8 names use `[a-z0-9_-]{1,32}`; `__proto__`, `prototype` and `constructor` are reserved. Mount targets are normalized, disjoint paths under `/in/`, always read-only; evaluator-only inputs are absent from the candidate. Sources must stay separate from the attempt workspace, and overlapping sources cannot cross stage or run privacy boundaries. Set `"final": true` on an input to verify and mount it only in `--run final`. Other runs omit its manifest verification, mount target and `verifiedInputs` entry. `ares executor check` lists final-only declarations and `ares executor check <dir> --run final` verifies their manifests.

For v1 protocols with inputs, `executor check` requires and reports Python3 on that host; v1 protocols without inputs require no Python. V2 stage retention requires Python3 separately, including when no external input is declared. The manifest is SHA-256 over UTF-8 byte-sorted compact JSON lines `[relativePath,size,sha256]`, each terminated by a newline. Only regular files/directories are read, without symlinks or special files. The input path and every ancestor directory must be symlink-free; on macOS use canonical `/private/tmp/...` rather than the `/tmp/...` symlink. Hashing streams in 1 MiB chunks, with ceilings of 100,000 files, 100,000 directories, 200,000 total entries, depth 64, 4,096 UTF-8 bytes per relative path and 5 minutes per input; only the bounded digest/count/byte summary crosses the transport. GB-sized files are not subject to the task or output byte cap. Keep staged inputs stable: read-only container mounts do not prevent an independent host writer changing them after verification.

Before admission and when preparing a stage launch, ares verifies input manifests outside the launch claim/control transaction and refuses mismatches naming the input. Inside the short launch claim it rechecks that current input identities still match the frozen attempt before starting the container. The design seal and protocol identity bind names, hashes, mounts and the final-only flag, so locator-only edits preserve approval; content-hash, mount or final-only flag edits require design approval again. Attempts freeze path-free descriptors plus `verifiedInputs`; stage receipts contain mount targets only. Reconciliation resolves locators from the current design only when its input identities match the frozen attempt, otherwise it names the restore step. Input inspection checks stage targets, read-only flags and source isolation rather than requiring the current locator to equal an already-running mount. An evaluator blocked before launch by input verification stays pending; after restoring the input, reconcile re-verifies and launches that stage instead of marking it lost. There is no locator store. Study bundles export input names and verified hashes only. V1 protocols without inputs retain their existing hashes, raw-byte design bindings and execution behavior; earlier readers refuse the optional inputs field rather than silently accepting it. Network remains none, and candidate outputs remain limited to 500 files / 256 MiB (pass adapters rather than full model weights).

A protocol may also refuse material held out from the candidate before any attempt starts: `screen: {"evaluatorInputs": true, "literals": ["<fixed string>"]}`. `evaluatorInputs` compares the git blob ids of each evaluator-only input or final-only evaluator input with the blob ids of `git ls-tree -r <commit>`, so a renamed byte copy is caught without reading any commit file content here; it needs a sha-1 object-format repository and refuses above 20,000 files per input. `literals` holds 1 to 64 fixed strings of 8 to 200 UTF-8 bytes, searched verbatim over the candidate commit's files. `attempt run` screens after the commit is resolved and before any attempt record, budget use or container exists: a hit appends `attempt.screen.refused {commit, hits: [{rule, path, line?}]}` with the rule and path only, never the matched text, and refuses with the remove-the-material-or-change-the-design step; a clean screen appears in `attempt.started` as `screen: {rules, sha256}`. Only verbatim material is caught, so transformed, compressed or paraphrased material passes. Stage protocols declare no protocol inputs and therefore screen `literals` only.

Only the evaluator's `/result/metrics.json` supplies metrics: at most 64 KiB, exactly the declared names with finite numeric values, for example `{"score": 7}`. Units and directions come from the protocol. Missing, malformed or undeclared metrics fail at the evaluator stage; candidate-printed scores never become metrics.

Task snapshot archives use the shared content-only tar rule (`COPYFILE_DISABLE=1 tar --no-xattrs`) and check streamed members against the staged task files. AppleDouble `._*` or unexpected/mismatched members are refused by name; frozen task tree hashes and receipt formats are unchanged. Offline archive checks do not establish native Docker isolation.

Without `--detach`, `attempt run` reconciles until finished. Detached runs and MCP `ares_attempt_run` return while running; call `attempt reconcile` again to advance stages and collect results. States progress from running candidate to running evaluator, then succeeded, failed, cancelled or unknown. A gone container without an exit record becomes unknown (`lost`); reconcile never creates a new attempt. One attempt may be active by default. Set `executor set --max-concurrent 2` (MCP `maxConcurrentAttempts`, range 1..4) to opt into more slots. A running record holds a slot from preparation through reconciliation. With parallel attempts enabled, each admission holds the full attempt wall limit and GPU count times that limit against the study budget. Terminal records use observed durations, and the watchdog enforces a shared deadline from attempt admission across all stages, including detached attempts. Reconciliation uses the observed evaluator finish time. A parallel reconcile continues through its siblings and can exit zero with a per-attempt error. Use attempt show to inspect the error and retry reconciliation.

New stage records store a container name derived from the study and attempt identities; two studies with the same attempt identity no longer share a container name. Inspection, reconciliation, cleanup and watchdogs use the recorded name. Older stage records without it keep their legacy name. Finish or reconcile running attempts before downgrading to 0.3.0, whose reader recomputes the legacy name.

The same protocol hash, commit/tree, seed and run return the same attempt. Use `--retry <id>` for a linked new attempt; a different commit or seed is a new attempt, not a reproduction. Every status counts toward study budgets (attempt count, wall hours, GPU hours). `attempt list` returns summaries and whole-study totals for every status regardless of filters or page; default page size 50, maximum 200, with `--offset` for later pages. `attempt show` returns the full record.

Raw outputs and logs stay in the private executor attempt directory. The study holds output paths, sha256 and byte counts (regular files only, at most 500 files and 256 MiB total), plus each log stream's path, hash, bytes and truncation flag. Each stdout/stderr copy is capped at 16 MiB; excess log volume does not fail an attempt. `attempt logs` checks the recorded copies and prints tails without changing the study; `--tail` accepts 0..65536 bytes per stream (default 16384), and omitted stage/stream filters return all recorded streams, including completed v2 candidates. Use `--candidate-stage NAME` (MCP `candidateStage`) to select one named current or completed candidate. Combined returned tails are capped at 256 KiB: defaults shrink across many streams, while an oversized explicit tail requires a narrower selection or smaller value. No log content is persisted in the study.


On a shared Linux NVIDIA executor, admission can be enabled explicitly:

```sh
ares executor set experiment --kind ssh --host ALIAS --workdir /private/owned/path --gpu-devices 0,1 --gpu-min-free-memory-mb 8192 --gpu-max-load-ratio 0.8
```

The equivalent MCP `ares_executor_set` setting is `gpu: { devices: [0, 1], minFreeMemoryMb: 8192, maxLoadRatio: 0.8 }`. All three fields are required together; omitting GPU settings preserves the existing behavior. The allow list has 1..64 device indexes or full `GPU-...` UUIDs. Memory is a per-device minimum in MB, and load ratio is the one-minute host load average divided by CPU count. Configuration itself performs no probe.

For a new attempt with GPUs and admission settings, ares makes one bounded read-only transport call to `nvidia-smi`, `/proc/loadavg` and `nproc` (or `getconf _NPROCESSORS_ONLN`). It picks the first eligible devices in allow-list order, deduplicating index/UUID aliases for the same device. Not enough free devices, excessive load, or missing/malformed telemetry returns `{status:"deferred",reason:"devices"|"load"|"probe",message,exitCode:75}`. The CLI exits 75 and MCP returns the same object. No attempt, approval event or budget is recorded, and no container starts. Ares never queues, waits for admission, automatically retries or preempts other jobs; invoke the command again explicitly when conditions improve. A plan step records a known failed node with a distinguishable `deferred:devices|load|probe` reason and an `ares plan control <dir> retry <node>` next step. The predicted attempt id is cleared, no Attempt or budget is consumed, and admission is not probed again without explicit recovery. In step autonomy, this failed node pauses as usual; no special step accounting is introduced.

Chosen UUIDs are frozen in `gpuDevices` and used for each candidate stage and the evaluator with explicit Docker device selection; inspection checks those UUIDs. Study bundles retain `gpuDeviceCount` only. Duplicate requests for an existing attempt do not probe again. Parallel GPU attempts require explicit GPU settings. Admission excludes UUIDs already held by running attempts in the same study, including attempts still preparing. An unpinned running GPU attempt blocks new parallel GPU admission until it is reconciled. External host pressure is checked at probe time. With a cap of one and no GPU settings, GPU argv uses `--gpus <n>`. CPU-only attempts do not probe, even when the executor has GPU settings. Missing telemetry is never treated as an idle host. Tests use fake transport responses; no live GPU admission or training run is claimed.

To share a remote GPU host with other `dot` users, run the attempt under a lease and without `--detach`:

```sh
dot remote hold --gpus N --gpu-min-free-mb MB -- ares attempt run <dir> --repo PATH --commit SHA
```

`dot remote hold` puts the leased UUIDs in `DOT_REMOTE_GPUS` (comma-separated). When that variable is set and non-empty, the candidates are exactly those UUIDs, in that order, instead of the allow-list order. Each one must also be in the executor allow-list, by index or UUID through the probed inventory. The probe, load check and per-device `minFreeMemoryMb` check run as usual. The first `protocol.limits.gpus` passing devices available to the study are used, and too few passing devices defer with `reason: "devices"` and exit 75. Each of these refuses with a usage error (exit 2) and never creates an attempt or event: a value that is not 1..64 distinct `GPU-...` UUIDs, fewer UUIDs than `protocol.limits.gpus`, a UUID outside the allow-list, or the variable set while the executor has no `gpu` settings. Every refusal comes before the probe, except allow-list membership when the allow-list has index entries: indexes need the inventory, so that check follows the one read-only probe. An unset or empty variable keeps the admission above. CPU-only attempts and duplicate requests do not read it. A detached run or MCP `ares_attempt_run` returns while the containers still run, so the hold would end early; use a foreground run. An MCP server started under a hold reads `DOT_REMOTE_GPUS` from its own environment, but holding detached or MCP attempts is not supported.

## Serial stage experiments and retained outputs

Opt-in protocol v2 uses 1..16 fresh candidate stages in declared order, named task/upstream-output inputs, digest-pinned images and a separate fresh evaluator. See [the schema and lifecycle contract](docs/design/stage-protocol.md). V1 protocols keep the existing execution and identity behavior. V2 needs Python3 on the executor and a compatible minor release for distribution; no release is performed by setting a protocol.

Each candidate receives frozen code at `/workspace`, named read-only inputs at `/in/<port>` and fresh writable `/out`. The evaluator receives all sealed stage trees at `/candidate/<stage>`, its private `/eval`, and fresh writable `/result`. Only evaluator metrics are parsed. By default every stage executes fresh. Eligible reuse requires the separate declaration and explicit controls below; retaining bytes alone does not enable reuse or create an independent sample.

The attempt shares 500 output files, 256 MiB payload, 256 KiB total output metadata including manifest sidecars, a 1 MiB record, and aggregate wall/compute budgets. Seals are published atomically after observed successful termination and bounded verification. Consumption rechecks code, task and parent snapshots and copies selected inputs to private read-only snapshots. Same-user/executor tampering is an integrity limit; permissions alone are not attestation.

Retention defaults to a 1 GiB study cap including in-flight reservations. Configure an explicit cap with `ares executor set <dir> --kind local --workdir PATH --retention-cap-bytes BYTES` (up to 1 TiB). Full capacity refuses admission and never evicts evidence. `ares retention inspect <dir> --json` returns a bounded page of identities, capacity, active reservations and archived-history counts; use `--offset N --limit N` to page through retained evidence and tombstones. Released history is preserved in immutable shards, keeping the active index bounded; administration bytes count against quota. Save selected `{attemptId,stage,sha256}` references as a JSON array, preview `ares retention prune <dir> --file refs.json --json`, then add `--confirm FINGERPRINT` for the exact reviewed selection. Active producers/consumers refuse disposal; tombstones preserve provenance. Current design approval is checked at confirmation.

After an interrupted release, explicit `ares attempt reconcile <dir>` can free terminal or orphan reservation holds only after the executor confirms no owned live container. Unknown work is never rerun. Prune commits executor tombstones before disposal; a crash before the local audit commit leaves authoritative remote tombstones and no false local success or automatic approval. Inspect and preview again before retrying. This is not an atomic transaction spanning the executor and study filesystem.

## Eligible stage-artifact reuse

Fresh execution is the default. To use deterministic candidate artifacts in an investigation, declare each eligible `stages[].reuse` contract in protocol v2, review its actual toolchain/complete inputs and approve the current design. The contract fields and safety limits are described in [Stage-artifact reuse](docs/design/stage-reuse.md). Its `kind: pure-artifact`, byte-exact determinism, declared-only inputs, no external state/model outputs and documented toolchain digest are required declarations, not automatic proof of purity.

```sh
ares attempt run experiment --repo ./candidate --commit FULL_SHA --run investigate --reuse eligible --detach
ares attempt reconcile experiment
# New explicit attempt, with reuse if a verified source is available:
ares attempt run experiment --repo ./candidate --commit FULL_SHA --run investigate --reuse eligible --retry SOURCE_ID --detach
# Recompute instead of consuming hits:
ares attempt run experiment --repo ./candidate --commit FULL_SHA --run investigate --reuse eligible --force-fresh --retry SOURCE_ID --detach
```

Eligible reuse requires the run to match the current selection rule. Outside a matching investigation run, the request still executes fresh and its CLI/MCP result adds `warnings[{code:"outside-investigation", cause, nextStep}]`, naming the cause and advising a matching selection run or dropping `--reuse`; the warning is not persisted. MCP `ares_attempt_run` accepts equivalent `reuse: off|eligible` and `forceFresh` fields. Plan `attempt.run` steps forward the corresponding `reuse` and `force-fresh` arguments admitted by the shared command table. Re-delivery with the same controls returns the existing running or terminal attempt, including force-fresh requests. Changing reuse/force-fresh controls on an existing identity is refused with its recorded controls and an explicit retry hint. Off-mode artifacts are not indexed retroactively. Evaluators, ablation, final and posthoc always execute fresh. Only a `succeeded` source attempt can supply a reuse hit; a cancelled or unknown source is an `ineligible-source` miss even if its stage bytes remain intact. Missing/pruned/corrupt/unsupported sources are reasoned misses with ordinary budget checks. GPU ABI reuse is currently unsupported and falls back to fresh execution.

Keys bind the study and frozen selection/reserved-seed population, protocol comparison domain, complete selected stage, full code tree and snapshot digest, exact declared input hashes, seed, producer version/source/runtime and observed executor/platform ABI. A changed code tree therefore misses even if only a downstream stage changed. Unavailable platform facts give a reasoned miss; caller assertions cannot supply them.

Hits revalidate and pin original bytes and record source references atomically with local stage admission. Current policy, gates and budgets are checked again; old approval is not inherited. Console/provenance/export separate original computation, current verification/materialization, executed/reused stages and independent counts. Reused work is not a new independent sample, and evaluator metrics are never reused. Unmeasured costs stay unknown. Source logs belong to the original attempt; the log reader reports that source id for a reused named stage. No measured speedup or adoption decision is claimed. Native container proof and the measured reuse pilot remain separate pending work; fake-runner equivalence checks are not that proof.

## Investigation workflow

Set the selection rule before running baseline and candidate attempts. It fixes the run, primary protocol metric, frozen baseline commit, minimum paired seeds and improvement margin. Save this as `selection.json`, replacing the synthetic baseline SHA with your full frozen commit:

```json
{"v": 1, "run": "investigate", "metric": "score", "baseline": {"commit": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}, "minSeeds": 1, "minDelta": 0.01}
```

Use the experiment setup above, then:

```sh
ares selection experiment --file selection.json
ares gate approve experiment design
# Run the frozen baseline and each candidate with --run investigate and declared seeds.
ares attempt run experiment --repo /absolute/candidate-repo --commit <baseline-40-hex-SHA> --seed 1 --run investigate --label baseline --detach
ares attempt reconcile experiment
# After it stops, run candidate commits the same way, then reconcile each one.
ares investigate show experiment --json
ares investigate close experiment --json
```

`metric` must be declared in the protocol; its unit and max/min direction come from there. `minSeeds` is 1..the number of declared seeds, and `minDelta` is finite and >=0 in that unit. A new or changed rule adds its raw file hash to the design seal and reopens approval. Identical validated bytes are a no-op, so they cannot erase earlier results by moving the cutoff. Protocol edits that invalidate an existing rule refuse before writing. Studies without selection retain the original design binding and approval.

Selection v2 optionally sets `guards: [{metric, maxRegression}]` (up to eight distinct declared nonprimary metrics) and `cost: {metric, free, perUnit}` (one declared `min` metric). A guard compares the direction-adjusted mean change across the paired seeds. Missing measurements make the candidate ineligible. The cost rule caps relative growth against a positive baseline at `free + perUnit * delta`, using the primary paired delta. Lower cost passes this rule. The same gates apply on reserved final seeds. Rules with no optional criteria keep v1 decision semantics.

Run `ares selection calibrate experiment --from-run baseline --json` (MCP `ares_selection_calibrate`) after recording the baseline on at least three non-reserved seeds. The default uses the sample standard deviation and assumes independent arms, a conservative assumption when pairing removes shared variation. Use `--null COMMIT` for paired A/A deltas from two commits with the same recorded tree. Both methods default to `--z 2`. Calibration records `runs/<run>/calibration.json` and retains a copy by digest so recalibration does not invalidate older bindings. Add the returned SHA-256 as `calibration: {sha256}` in selection v2 to report `belowNoise` when the sealed `minDelta` falls below the recommendation. The recommendation never changes the rule or restricts eligibility.

`investigate show` is read-only. Counting uses the selected run, current protocol hash and `attempt.started` ledger order after the latest recorded `selection.set`. Only the earliest successful attempt per commit/seed counts. Later successes, other-protocol, before-selection, undeclared-seed and missing-start attempts are listed with reasons; failed, cancelled, unknown and excluded records remain in run totals. Labels do not choose the baseline, its commit in the rule does.

Each candidate compares its mean primary metric against the baseline on their shared successful seeds. It needs at least `minSeeds` pairs, a direction-adjusted delta strictly above zero and at least `minDelta`. Eligible candidates rank by paired delta, not raw mean, because paired seed sets can differ. An exact best-delta tie yields no winner. Other no-winner reasons are `no-baseline`, `baseline-seeds`, `no-candidate`, `below-margin` and `constraints` for guard, cost or significance rejection. Candidate rows include `stats` with the number of shared seeds, a paired 95% percentile bootstrap interval from 2,000 draws, a two-sided sign-flip p-value, the method and seed. The p-value is exact through 20 pairs and uses 2,000 Monte Carlo draws above that. Fewer than three pairs yield a null interval and p-value. Final close reports the same statistics on the reserved pairs.

Selection v2 can set `maxPValue` in (0, 1]. A candidate that otherwise qualifies is marked `insignificant` when its p-value is missing or above the cutoff. The rule also applies to final qualification. Editing the cutoff reopens design approval. With the cutoff omitted, the paired statistics are advisory and winner rules stay the same.

The default bootstrap seed comes from the selection digest. Pass `--bootstrap-seed N` to investigate show, investigate close or final close to use an explicit uint32 (MCP `bootstrapSeed`). Default close receipts keep their existing format when the selection has no cutoff. A close with an explicit seed or cutoff stores the statistics with its receipt.

Before claiming a paired result, library callers can check that every planned pair is complete with `auditPairs(dir, manifest)`. It has no CLI command or MCP tool. The manifest is `{ v: 1, protocolHash, sealBinding, arms: [{ id, commit }], cases: [{ id, seed }] }`, declared before the runs; one arm must carry the rule's baseline commit. The report has a row per case and arm that lists every recorded attempt, excluded ones with their reasons, and `matched` is true only when every case is eligible. The checks and each row's usage cover only admitted attempts, those the current protocol and selection accept, with a second success still counted; the run totals also count excluded and undeclared ones. A `retryOf` chain is one sample. Admitted attempts recorded against a different task seal or none, second unlinked attempts, missing metrics or costs, and attempts on different executors, failed tries included, block their case. A manifest may plan at most 100,000 rows (arms times cases). Parent wall time and summed work are separate, in hours between recorded starts and ends rather than budget charges, and `null` when an attempt has no recorded end or one before its start. It writes nothing and does not choose a winner. It refuses, asking for a retry, while another ares command holds the study lock or when the ledger changes during the read.

Close refuses while any attempt in the selected run is running, including excluded attempts. It writes `runs/<run>/investigate.json` and `investigate.closed` together. The timestamp-free result includes rule/input hashes, baseline/candidate rows, paired values and means, exclusions, totals and a winner or `null` with its reason. Closing unchanged inputs writes nothing. Show/close starts no attempt, Docker process or hub; the tests use synthetic offline records.

### Idea journal

Ideas and their decisions live in ledger events, not a second file. An idea input for `ares idea add experiment --file idea.json` is:

```json
{"id": "variant-1", "title": "Synthetic candidate", "hypothesis": "The frozen candidate improves the declared metric", "commit": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"}
```

Replace that synthetic commit with your candidate's frozen SHA. `id` and optional `parent` use the run-name rule (1..64 characters, alphanumeric first, then letters/digits/underscore/hyphen). Ids are unique, parent must exist, and each commit has exactly one idea owner. Limits are 1,000 ideas, 500-character titles and 4,000-character hypotheses. After inspecting terminal attempts from that idea's existing commits, record a decision:

```sh
ares idea decide experiment variant-1 refine --reason "Test the next frozen candidate" --attempts <terminal-attempt-id> --commit <next-40-hex-SHA>
# To close a tested direction:
ares idea decide experiment variant-1 pivot --reason "Drop this direction" --attempts <terminal-attempt-id>
```

Pivot optionally records `--cause` and `--retry-when` (at most 2,000 UTF-8 bytes each); refine refuses these fields. Missing pivot fields export as `not recorded`. Refine adds the uniquely owned commit. Pivot refuses `--commit`, closes further decisions and keeps historical attempts and totals. Evidence is at most 200 existing, non-running, same-study attempt ids from the idea's commits; reasons are at most 2,000 bytes. An untested idea may omit `commit` when added, then omit `--attempts` for a first `refine --commit` or a pivot before testing. Once it has commits, nonempty evidence is required. Investigation rows and winner references carry the owning idea id; journal changes join the result's input hash. Survey studies refuse all selection, idea and investigate commands.

An idea may also declare what it expects to move. These fields are optional and older inputs stay valid:

```json
{"id": "aug-mixup", "title": "Synthetic", "hypothesis": "Mixup helps", "commit": "<40-hex>", "category": "data", "bundle": 1,
 "predicts": [{"metric": "accuracy", "expect": "improve", "minDelta": 0.01}, {"metric": "train_seconds", "expect": "no-change"}]}
```

`predicts` holds 1..4 entries, one per declared protocol metric, with `expect` `improve`, `no-change` or `regress` in that metric's direction and an optional finite `minDelta >= 0`. A `no-change` prediction on a metric other than the selection's primary metric requires `minDelta`. `bundle` (1..16) self-declares how many independent changes the commit holds. `idea decide` cannot add or edit predictions. `ares idea categories <dir> --file PATH` writes `design/idea-categories.json` `{v:1, categories:[...]}` (1..32 names) and one `idea.categories.set` event; once it exists, `idea add` refuses an unknown category and names the declared ones. The vocabulary is a planning aid outside the design seal.

`ares idea report <dir> [--run RUN] [--window 5]` (MCP `ares_idea_report`) is read-only and advisory: it opens no gate, refuses nothing and schedules nothing. Per idea it reports the investigation's own paired delta for the latest measured commit, prediction timing and outcomes, and unpredicted regressions. A prediction counts only when its idea was added before the first attempt of any of its commits started; later ones are `post-hoc` and never scored. `improve` hits when the delta is positive and at least its `minDelta`, `regress` when negative, `no-change` when the absolute delta is below the selection `minDelta` for the primary metric or the prediction's own `minDelta` otherwise. Per category it counts ideas, measured ideas and hits, with the best primary delta of the last `window` measured ideas and `noRecentGain` when that is <= 0. Ideas with `bundle > 1` are listed under `confounded` and left out of category and search counts. The search is `stalled` when the best eligible primary delta among the last `window` measured ideas is no better than before them (or none is positive), and `untried` lists declared categories without a measured idea. Failed, cancelled and unknown attempts stay in per-idea totals.

A conductor can put a no-argument `investigate.close` step after its agent-work hub unit, then bind a local plan gate to that result:

```json
{
  "v": 1,
  "nodes": [
    {"id": "agent-work", "kind": "hub", "campaign": "rc-0123456789ab", "unit": "candidates"},
    {"id": "close", "kind": "step", "command": "investigate.close", "args": {}, "needs": ["agent-work"]},
    {"id": "review-result", "kind": "gate", "needs": ["close"], "binds": ["close"]}
  ],
  "edges": []
}
```

Use your real campaign/unit ids, with unit completion covering all attempts reaching terminal states. The close step emits exactly `{sha256, winner}` for the saved result; `winner: null` is a valid completed outcome, and its file explains why. The plan gate binds that reference before any later research phase. Start/resume/approve the plan as below. Ares only observes hub work; it does not generate ideas, launch coding agents or perform hub writes. Live hub/executor DAG coverage has not been run for this investigation workflow.

## Ablation, final and posthoc workflow

Before collecting results, reserve unseen seeds with `ares final seeds experiment --file final-seeds.json`, where the input is `{"v":1,"seeds":[3,4]}` and all seeds are declared in the protocol. Reserve at least one and at most half of the protocol seeds. New or changed reservations refuse seeds used by any existing attempt, across all runs and statuses; identical bytes are a no-op. The file joins the design seal, so approve design again after a change. Protocol edits cannot drop reserved seeds or leave more than half reserved. Only run `final` may use them; investigate and ablate report reserved samples as excluded. Selection run names `ablate`, `final` and `posthoc` are reserved phase names and refused.

After `investigate close` has a current winner, declare each ablation with `ares ablate add experiment --file ablation.json`: `{"id":"without-component","commit":"<full-40-hex-SHA>","removes":"Component removed"}`. Ids and commits are unique, up to 200 declarations; `removes` is at most 2,000 bytes. The winner and baseline cannot be ablation commits. Run each declared commit and the winner replication using non-reserved seeds and `--run ablate`, then reconcile them. `ares ablate show experiment` pairs each declaration against the winner's own ablate-run successes on shared seeds, using the current protocol and earliest success after the selection cutoff. It never reuses investigate samples. Every declaration appears even without data, with all statuses/exclusions and no ranking. `ares ablate close experiment` requires a current closed investigate winner and no running ablate attempts; it writes timestamp-free `runs/ablate/ablate.json` and `ablate.closed`. Unchanged inputs record nothing.

Approve the global final gate after investigation and, if ablations were declared, ablation closure:

```sh
ares gate approve experiment final
# Repeat for every reserved seed and both the winner and baseline frozen commits:
ares attempt run experiment --repo /absolute/repo --commit <winner-or-baseline-SHA> --seed 3 --run final --detach
ares attempt reconcile experiment
ares final close experiment
```

The final gate binds SHA-256 of the investigate result sha, the ablate result sha or none, and the design binding. Approval requires current closed upstream results. Changed content reopens it; re-close changed upstream inputs and re-approve before final close. Start checks require a reserved seed, the current winner or selection baseline, and final-gate authorization before any Git resolution, record or container. In auto autonomy, final approval is recorded only with a verified candidate start, so failed preparation records no automatic approval.

Final is one shot: the first ledger-started attempt for each winner/baseline commit and reserved seed is decisive, whatever its status. Retries stay visible and never replace it. Close refuses running final attempts or missing decisive pairs. It requires the final gate currently approved even for a negative result. Every decisive attempt must succeed and the direction-adjusted paired delta must be positive and at least `minDelta`; otherwise the result is `not_qualified` with a named reason. When v2 declares `maxPValue`, final qualification also requires a non-null paired p-value at or below it. Reapproval keeps existing data fixed; old seal/input bindings alone never disqualify it. A changed comparable evaluation identity gives `protocol-changed`; input locator-only and budget-only edits do not change that identity. A winner change after any final attempt, including baseline-only trials, gives `winner-changed` without demanding new-winner pairs and blocks new final starts. Reason priority is winner change, protocol change, first decisive failure status, then below-margin and any v2 guard, cost or significance rejection. All three v2 checks use the decisive pairs. `runs/final/final.json` and `final.closed` are committed together; unchanged inputs record nothing, unsupported versions are preserved.

After a historical `final.closed` receipt exists, run additional non-reserved seeds/commits with `--run posthoc`. `ares posthoc show experiment` lists all posthoc statuses and metrics labeled `exploratory`. Posthoc work never changes final result bytes, the final input fingerprint or its close receipt, even while an exploratory attempt runs. These are experiment-only commands; survey studies refuse them on CLI and MCP.

A conductor can use no-argument `ablate.close` and `final.close` steps. Outputs are `{sha256,status}`, with the hash of the committed result bytes and status `closed` for ablate, or `qualified`/`not_qualified` for final. Both final outcomes complete the step normally. A downstream plan gate binds these references; the global `final` gate remains a separate prerequisite for final attempts and closure. Put attempt-completion dependencies before each close and approve the global final gate after ablate closure.

Final here means reserved seeds, the frozen Git snapshot and the sealed evaluator. Stage held-out data separately on the executor and declare it with `final: true` in the protocol before exploration. Only final attempts mount that input. Data already in `task/` remains visible to agents. Acceptance uses offline synthetic fixtures; no live hub campaign or live executor DAG coverage is claimed.

## Paper and review workflow

Use paper check and paper build with --doc slides to validate paper/slides.md using the same evidence placeholders, citation checks and negative-result requirements as the manuscript. The slides use separate rendered Markdown and evidence files. For external decks, use paper render record and paper render show with --doc slides. The manuscript plan and review workflow apply to the manuscript. The derived files are `paper/build/slides.md` and `paper/build/slides.evidence.json`. The slides render and its receipt go under `paper/build/slides.render/`. Slides share the existing `accept:paper` gate. The manifest lists both document names in `paperDocuments`. Slides receipts use `doc: "slides"` on the existing `paper.built` and `paper.rendered` events.

Optional paper plan v3 figures bind local files under paper/ to the build. Declare each image by id, file and kind; plots need current-study card/attempt references or a written waiver, and diagrams need neither. Paper check blocks undeclared or missing assets and unresolved plot evidence. Builds record figure hashes and provenance in paper evidence v3, so changed figures reopen review and make old render receipts stale. Each file is capped at 16 MiB, with at most 100 figures. An exact match to recorded artifact bytes is labelled `artifact`; a valid evidence pointer without a byte match is labelled `referenced`. These labels describe the source relationship.

A4 renders Markdown from recorded evidence; it does not write a manuscript or run reviewers for you. Write `paper/manuscript.md` (at most 2 MiB) and put measured values in `{{n:REF}}` placeholders, optionally `{{n:REF|.Nf}}` with N from 0 to 6. At most 5,000 numeric and literal placeholders are allowed together. Use `{{lit:TEXT}}` for a reviewer-visible literal such as a year or cohort label. Every literal is listed by the check; it is an explicit exception, not a measured-value match.

| Ref | Closed source |
| --- | --- |
| `final.status`, `final.reason`, `final.delta`, `final.mean`, `final.baselineMean`, `final.attempts.<status>` | current final result and all-final-attempt status counts |
| `investigate.winner`, `investigate.reason`, `investigate.winner.delta`, `investigate.winner.mean`, `investigate.baseline.mean`, `investigate.totals.<status>` | current closed investigate result |
| `ablate:<id>.delta`, `ablate:<id>.mean`, `ablate:<id>.referenceMean`, `ablate.totals.<status>` | current closed ablate result |
| `attempt:<id>.<metric>`, `posthoc:<id>.<metric>` | succeeded current-protocol attempt with a finite ares-observed metric; posthoc always appends ` (exploratory)` |

Status counts use `running`, `succeeded`, `failed`, `cancelled` or `unknown`. Text refs take no numeric format; an investigate winner renders as its 12-hex commit prefix. Missing, null, unclosed, stale or unsupported sources give `unresolved-ref`. Final refs also need the final gate currently approved. Metric names are exact declared names, including spaces and punctuation such as `accuracy (%)`; names containing `|` or `}` are unreferenceable in this grammar and need a new protocol/name. The ordinary `attempt:` prefix refuses posthoc records, and `posthoc:` refuses other runs.

```sh
ares paper check experiment --json
ares paper build experiment --json
```

The venue-formatted document is rendered outside ares. `paper render record` stores what was rendered from which build; it never runs a renderer or judges whether the rendering is faithful:

```sh
ares paper render record experiment --file paper.pdf --receipt receipt.json --json
ares paper render show experiment --json
```

The receipt is `renderReceipt` v1, renderer-agnostic: `{v, tool, version, environment, evidenceSha256, manuscriptSha256, template, outputs: [{name, sha256, pages}]}`. Recording refuses before any write unless the receipt's evidence and manuscript hashes equal the current build and the file's SHA-256 equals one receipt output. The file (regular file, at most 64 MiB) and the exact receipt bytes, unknown fields included, are stored under `paper/build/render/` and one `paper.rendered` event records the hashes, size and renderer identity. That path is derived output, so `accept:paper` stays unchanged. An identical file and receipt record nothing. A newer receipt version is refused and left unchanged. A rebuild with a new evidence hash makes the render stale without deleting it. `review show` and archive preview report `render.current`. With `requireRender = true` under `[paper]` in `study.toml`, review readiness needs a current render. `study export` carries the receipt hashes and closed renderer tokens, never the document bytes. MCP uses `ares_paper_render_record` (absolute `file` and `receipt`) and `ares_paper_render_show`.

A no-argument `paper.render` plan step runs a renderer and records its receipt through the same path. The renderer command is machine-local, like the executor settings: it is stored under the family home (`$AGENTHUB_HOME/research/renderers/<study-id>.json`), never in `plan.json` or any committed study file, and a `renderer.json` in the study is refused. For agent-tex:

```sh
ares renderer set study --command '["atex","ares","build","{study}","{out}"]' --timeout-s 600
ares renderer check study
```

`{study}` is the study directory and `{out}` a fresh output directory outside the study, where the renderer writes the document and `receipt.json`. The step requires a current `paper build`, runs the command in the study directory with the configured wall time (default 600 s), then records the render and emits `{sha256}` of the rendered output for a downstream `plan:<id>` gate. No renderer, a nonzero exit, a timeout, or a missing or mismatching receipt fails the step with the reason and writes nothing. A retry with an unchanged build and identical output records nothing. The step starts no agent and no network request of its own; isolation is the renderer's. `renderer check` reads the configuration and looks the program up on PATH without running it. MCP uses `ares_renderer_set`, `ares_renderer_show` and `ares_renderer_check`.

In experiment prose, other digits give `bare-number`; matching a free number against an existing metric is never allowed. Digits are allowed in link targets, placeholder/literal payloads and line-start ordered-list markers. Citation keys may contain digits, but bracket prose is checked: only locator terms (`p.`, `pp.`, `sec.`, `§`, `ch.`, `chap.`, `fig.`, `tbl.`, `table`, `eq.`, `l.`, `ll.`, `para.`) followed by integers, ranges or lists are exempt. `[@key, improved accuracy by 12.5%]` still fails. Inline/fenced/indented code numbers are nonblocking but listed as `codeNumbers` (first 500 values with line/column) and `codeNumberCount` (total). Paragraph and list continuations are prose. Unknown or unverified citation keys fail, including citations inside literal escapes; verification means identifier existence plus title/year match, never support for a claim.

Citation hygiene findings (both modes) carry `severity: "warning"`, a line/column and the section heading path: `adjacent-duplicate-citation` (a key twice in one bracket group or in two adjacent groups with no prose between), `citation-stack` (a group with more than `maxGroup` keys, default 6), `repeated-bundle` (the same set of 3+ keys in more than `maxBundleRepeats` places, default 2), `bare-identifier` (an arXiv id, DOI or URL in prose outside citations, link targets, code and reference definitions) and `duplicate-heading` (identical sibling headings). Warnings do not fail `paper check` or `paper build`. An optional `study.toml` next to `study.json` sets thresholds and makes listed codes blocking; unknown keys or codes refuse:

```toml
[paper]
maxGroup = 6
maxBundleRepeats = 2
blocking = ["citation-stack", "bare-identifier"]
```

Negative results must be visible: when final.json exists, include `{{n:final.status}}`; when the closed investigation has no winner, include `{{n:investigate.reason}}`. Code examples, link targets, HTML comments and reference-definition metadata cannot satisfy this rule. Include a reason or numeric ref only when that source field exists; null values stay unresolved. The check is read-only and reports positions for every finding; a failing CLI check exits 1. Survey studies check citations without the experiment bare-number rule and refuse experiment placeholders with `unresolved-ref`; they can build citation-only manuscripts.

An optional `paper/plan.json` declares section citation scopes and, in version 3, the experiment dependencies the manuscript must cite or waive. Assign bibliography keys first, then provide a version-1 JSON plan, for example:

```json
{"v":1,"sections":[{"id":"introduction","heading":"Introduction","cites":["synthetic2026"]}]}
```

```sh
ares paper plan set study --file routing.json
ares paper plan show study --json
```

For survey studies, `ares evidence add <dir> --file PATH|-` registers a non-literature source using a JSON record with `key` (such as `ev:interview-alpha`), `type` (`interview`, `document`, `case-record`, `observation`), `grade` (`direct-interview`, `indirect-statement`, `literature`, `practitioner-experience`), lowercase `sha256` and boolean `restricted`. Use `ares evidence list <dir>` to inspect the declarations. The matching MCP tools are `ares_evidence_add` and `ares_evidence_list`. Keep the original files outside the registry and use identifiers without participant names.

To keep screened failures as a regression set, `ares dataset add <dir> <name> --file PATH|-` appends one JSON item or an array of up to 500 items `{id, input, target?, sourceRef?, tags?}` to `datasets/<name>.jsonl`; ares sets `addedAt`. Every key and string is screened, and an item with an absolute path, URL, key-like token or env assignment refuses the whole call with nothing written. An identical item with an existing id is skipped, and a different item with an existing id refuses. A dataset holds at most 5,000 items and 16 MiB. `ares dataset freeze <dir> <name>` records `dataset.frozen {name, count, sha256}`; a frozen dataset refuses further adds, and `dataset list`/`dataset show` refuse a frozen file whose bytes no longer match. MCP: `ares_dataset_add`, `ares_dataset_list`, `ares_dataset_show`, `ares_dataset_freeze`. Screening fails closed: any `name=value` text, including code such as `x=1`, counts as an env assignment, so replace it with a placeholder before promoting. It is pattern-based and does not detect semantic personal data in free text.

Route these keys in plain section scopes and cite them as `[@ev:interview-alpha]` alongside bibliography keys. Unknown keys fail citation checks. `paper check --json` reports `evidenceGradeMix` with one count per distinct evidence key per heading. Grades describe declared provenance and do not establish support for claims. Evidence stays outside `references.bib` and `study export` includes only the key and hash, including for restricted records.

`--file -` reads bounded JSON from stdin; MCP uses `ares_paper_plan_set` with `plan` and `ares_paper_plan_show`. Plans with neither dependencies nor writing points store `v: 1`; a plan containing any point stores `v: 2`, and a plan containing any dependency stores `v: 3`. Authoring input may omit `v`, and empty `points`/`dependencies` arrays are removed so the lower-version bytes stay unchanged. Explicit v1 with points or v1/v2 with a nonempty `dependencies` refuses; unsupported stored versions are preserved and refused. A formatted plan is at most 64 KiB, with at most 64 unique section ids/headings, 300 distinct keys per section and 200 dependencies whose ids are unique. Ids are lowercase alphanumeric hyphenated slugs of at most 64 characters. Section keys must identify current included references with a verification grade or registered survey evidence. Experiment dependency keys require included references with current identifier or document verification. Unknown fields and stale or excluded references refuse before mutation. Show reports included references routed / total and dependency coverage cited / waived / total. Routing is declared by the caller, never generated or judged semantically by ares.

Heading content after ATX/Setext markers must match exactly, including inner whitespace and inline Markdown; multiline Setext content retains its LF/CRLF text. Code/comment headings are ignored. Text before the first planned heading has no scope restriction; ordinary citation verification still applies. Only another matching planned heading changes scope, so an unplanned heading does not silently clear the prior scope. `out-of-scope-citation` is blocking and includes the section id and source position. `unplanned-section` (unplanned level-2 heading) and `unrouted-reference` (once per included reference with no scope) are fixed warnings and do not block build; they are separate from the configurable hygiene codes above.

Sections may also declare optional writing points. Each point has a globally unique slug id, one single-line claim of at most 500 Unicode characters, and distinct `requires` keys drawn from that section's `cites`. There are at most 40 points per section, within the same 64 KiB plan bound. For example:

```json
{"v":2,"sections":[{"id":"introduction","heading":"Introduction","cites":["synthetic2026"],"points":[{"id":"method-boundary","claim":"Explain the synthetic method boundary.","requires":["synthetic2026"],"evidence":["card:doi:10.0000/synthetic"]}]}]}
```

Place a point's marker before its paragraph in its own planned section:

```markdown
## Introduction
<!-- point:method-boundary -->
Describe the boundary [@synthetic2026].
```

Every occurrence is checked from its anchor to the next well-formed point anchor or planned-section boundary, whichever comes first. Any well-formed next anchor ends the window, including an unknown id or an id in the wrong section. Only anchors in a point's own section count. A satisfied copy does not mask another occurrence missing citations; no separate duplicate-anchor finding is added. Escaped markers, code, ordinary-comment text, link destinations/titles, reference-definition metadata and placeholders do not create point anchors. `missing-point`, `missing-required-citation` and `unresolved-point-evidence` block check/build with point/section positions. Claims are validated for shape only: ares never matches them against prose or judges whether a reference supports them.

Optional `evidence` has at most 64 local `card:<paper-id>` or `attempt:<16-hex-id>` references per point, each at most 4,096 UTF-8 bytes. Set/show requires them to resolve; disappearance later is reported by paper check. Attempt lookup reads only the addressed payload and scans at most 4,096 physical run directories; archive an oversized study before retrying. Resolution establishes local record existence only, without a success, claim-support or citation-entailment assertion. Review report `location` may be the exact token `point:<id>` (apart from surrounding whitespace). For current-build reports containing such locations, review show adds `openByPoint` with unresolved finding ids and open/blocking counts; it does not resolve the id against the plan or infer support. Without points, section-scope checks and v1 plan behavior remain unchanged.

A version-4 plan lets a point declare `evidencePassages: [{citekey, passageId}]`, at most 20 unique entries, each naming one of its section's keys and a passage id on that reference's extraction card. Explicit v1-v3 with `evidencePassages` refuses; authoring input without `v` and with a non-empty `evidencePassages` stores v4. Paper check reports `unresolved-claim-passage`, which blocks check, build and the review gate, when the key is not cited inside that planned section of the manuscript, the reference is not a unique included and identifier-verified candidate, it has no card or only a reused card (reused cards never count as support), the card has no such passage, or the recorded hash does not match the quote. A resolved passage is reported in `claimPassages` with its card id and hash, and plan-bound builds then write paperEvidence v4 carrying the same `claimPassages`. This is identifier and recorded-passage-hash integrity only: ares never judges whether a quote supports the claim, which stays a reviewer check.

A card may also carry `passages: [{id, locator?, quote, sha256}]`: at most 20 verbatim quotes of 10..1000 characters each, with a unique slug `id` and an optional single-line `locator` of at most 200 characters (for example `p. 3`). `sha256` is the hex SHA-256 of the UTF-8 quote after whitespace runs are collapsed to one space and the ends trimmed; `lit card` refuses a mismatch before writing anything. Cards without `passages` are stored byte-for-byte as before. A passage hash proves only that this card records these quote bytes, never that the paper says them or that they support a claim.

A version-3 plan also declares the experiment dependencies a manuscript relies on, so results on a dataset, with a metric, against a baseline, on a base model, method or software cannot stay uncited. Each entry has a unique slug `id`, one `kind` (`dataset`, `metric`, `baseline`, `model`, `method` or `software`), a trimmed nonempty single-line `name`, and exactly one nonempty `cites` list or a written `waiver` of at most 500 UTF-8 bytes. Dependency keys pass the same included, identifier-verified and unique-key rules as section keys, and there are at most 200 entries. For example:

```json
{"v":3,"sections":[{"id":"introduction","heading":"Introduction","cites":["synthetic2026"]}],
 "dependencies":[
  {"id":"ds-main","kind":"dataset","name":"synthetic benchmark","cites":["synthetic2026"]},
  {"id":"m-acc","kind":"metric","name":"accuracy","waiver":"standard definition, stated in Section 4.1"}]}
```

With `dependencies` present, `paper check` adds two blocking findings. `uncited-dependency` fires when none of an entry's keys occurs in manuscript prose, or a cited key is no longer included with current verification; citing one of its keys or replacing `cites` with a `waiver` clears it. `undeclared-metric` fires in a study with a protocol when a protocol metric name has no `metric` dependency of the same trimmed name; a cited or waived metric dependency satisfies it. A plan without `dependencies` checks exactly as before, and dependencies are never inferred from the protocol or the manuscript.

Build refuses every blocking finding before writes. It commits `paper/build/manuscript.md` (rendered values), `paper/build/evidence.json` (`paperEvidence: 1` without a plan, v2 with a plan that omits figures, v3 with declared figures) and `paper.built` together. Plan-bound evidence includes the exact raw `paper/plan.json` SHA-256, so changing, adding or removing the plan invalidates the current build/review even if rendered prose is unchanged. Plan absence preserves the prior check report and v1 evidence bytes. The evidence map keeps the input manuscript hash and each active placeholder's syntax, value, rendering, position, source file and raw source hash; literal sources point to the input manuscript. Outputs are bounded to 2 MiB rendered Markdown and 8 MiB evidence. Identical outputs with a matching receipt are a no-op. Changed provenance rebuilds evidence even if rendered text is identical; unknown evidence versions preserve original bytes. The returned `manuscriptSha256` is the rendered output hash; `evidenceSha256` is the review's build identity.

Have reviewers inspect the current output, evidence, literals and code-number list. Save each report and add it against the current evidence hash:

```json
{
  "v": 1,
  "reviewer": {"id": "reviewer-a", "modelFamily": "family-a"},
  "buildSha256": "<current-evidenceSha256>",
  "checklist": {"negativeResults": true, "denominators": true, "limitations": true, "reproducibility": true},
  "findings": []
}
```

```sh
ares review add experiment --file review-a.json
# Add a report from a second, distinct model family with the same current evidence hash.
ares review add experiment --file review-b.json
ares review show experiment --json
# For an existing finding, using the review id returned by add:
ares review resolve experiment <review-id>/<finding-id> --reason "How the issue was resolved"
ares gate approve experiment review
```

A finding is `{id,kind,location,text,blocking}`; kinds are `contradiction`, `unsupported-claim`, `number`, `citation`, `method`, `clarity`, `other`. Contradictions are always blocking, even if submitted as false. A reasoned resolution records its actor; clean votes never resolve another review's finding. Direct reports use self-reported family labels normalized for surrounding whitespace and case. Ares launches no reviewers. Limits: 100 reports per build, 200 findings per report, 4,000-byte texts/reasons, 128-byte reviewer/family/finding identifiers. The existing ledger event ceiling also limits a combined report to 60 KiB; shorten a report rather than raising the ledger bound.

Import a single paper-review receipt with `ares review add <dir> --from arev receipt.json --sidecar sidecar.json`. Generate the receipt with `arev export --to ares --record ID` from arev 0.4.0 or later. The receipt's evidence hash must match the current build. The sidecar contains the review `checklist`, optional `readback.claims`, and optional `findings` keyed by original arev id with `kind` and `location`. A standalone `--checklist PATH` supplies the checklist when the sidecar omits it. Imported ids replace colons with hyphens and collisions refuse. Blocking and important findings are blocking, and advisory and nit findings follow the ordinary review rules. Unsupported claims retain their kind. Unspecified kinds and locations default to `other` and `manuscript`. The review record shows `arev.packetId` and `arev.ledgerEntrySha256` for traceability. A matching run attestation in the receipt records the family as `runner-recorded`. Receipts without it and direct reports are `self-reported`. Ares checks the exported reviewer and attestation fields for consistency. This classification describes the supplied runner record without cryptographic authentication. MCP `ares_review_add` accepts `from: "arev"`, `receiptFile`, and optional `sidecar` or `checklist` paths in place of `review`.

Use `ares rubric set <dir> --file rubric.json` to activate a structured assessment rubric, and `ares rubric show <dir> --json` to read its digest. A v1 rubric has 1–20 unique criteria with a lowercase hyphenated slug `id`, `description`, `scale` of `binary` or `ordinal-1-5`, and optional `blocking` boolean. All active criteria require exactly one `{id, score}` entry. Binary scores are boolean and ordinal scores are integers from 1 to 5. Blocking binary criteria require true and blocking ordinal criteria require at least 3 for review approval.

Include `rubricSha256` and `rubricScores` in direct reviews or in the arev paper review sidecar when the study has a rubric. Sidecar scores are supplied separately from the paper review attestation. The rubric hash binds review approval and scoring while the experiment design seal remains independent. When the rubric changes, only new or previously matching scores count toward the current rubric's two-family requirement. Existing open manuscript findings still block approval. `ares gate approve <dir> review --require-attested-family` requires two runner-recorded families among the qualifying reviews and refuses qualifying self-reported reviews. `review show` lists families in both categories.

`ares judge record <dir> --file PATH|-` records an external rubric grade on a dataset or attempt digest. Submit `{v:1, subject:{kind,sha256}, reviewer:{id,modelFamily}, rubricSha256, rubricScores}`, or use `{v:1, subject, arev}` with an exported rubric-profile receipt. The receipt binds the active rubric through its contract subject and the graded bytes through its artifact subject. An optional `contrast` declares `basis: "blinded-judgment"`, `baselineSha256`, `armSha256`, `outcome`, and two swapped `presentations` with `first` (baseline or arm) and `verdict` (first, second or tie). The arm digest must match the graded subject. The recorded outcome must agree with the two preferences. Ares validates the declaration without conducting the judgment. MCP exposes `ares_rubric_set`, `ares_rubric_show`, `ares_judge_record`, and `requireAttestedFamily` on `ares_gate`.

Study bundles export the rubric hash, criterion ids, scores, family labels and attestation enums for reviews and judgments. They omit rubric descriptions, presentation details, free-text rationales, and raw artifacts.

A finding may also carry `repair` (`edit`, `paragraph` or `section`; omitted means `edit`) and `section` (a plan section id or heading path, at most 256 bytes); other repair values refuse. A section's round count is the number of reports with at least one finding for it, across every evidence hash. A report with one or more unsectioned findings counts once in the study-level bucket (`section: null`). Set `section` explicitly for per-section accounting. `review show` lists `sections` (rounds, pass when no finding for it is open at the current hash, overBudget), `openBySection` (open findings grouped by section and repair scope) and `overBudget` for buckets past `[paper] reviewRounds` in `study.toml` (default 3). The advice is "replan the section or ask a person" for a named section and "review the study or ask a person" for the study-level bucket. The same advice appears under `info`, never under `unmet`: the budget does not change the gate. ares does not repair or choose a scope. `study export --bundle` adds `counts.reviewSections` (hashed section ids with rounds and pass, plus the repair-scope histogram) and per-report `repairs` counts, with no finding or section text.

Survey reviews can also answer `checklist.survey`, six booleans: `taxonomyPrinciple`, `noEnumeration`, `specificGaps`, `citationRelations`, `selectionReported`, `scopeControl`. `ares review checklist` (MCP `ares_review_checklist`) prints the question for each key, so every reviewer answers the same wording. `study.toml` `[review] surveyChecklist` is `off`, `show` or `require` (default `show` for survey studies, `off` for experiments). `show` lists each report's answers in `review show` under `surveyAnswers` and in its `checklists` row, including false answers; `off` returns an empty `surveyAnswers` array and omits the survey block from `checklists`. An unreadable `study.toml` keeps that default and adds one `review-survey-settings` note under `info`, never under `unmet`. `require` refuses a report without the block at `review add`; it requires the block to be present, not true. Answers never become a gate condition, and unknown keys inside `survey` refuse.

A report may carry an optional reviewer read-back, `"readback": {"claims": [...]}`: 1 to 8 single-line claims of at most 500 Unicode characters each, saying what the built manuscript claims to show. Reviewers write the read-back from the manuscript before reading the paper plan. `review show` lists `readbacks` (review id, reviewer, model family, claims) for current-build reports and, when the plan has writing points, `planClaims` (point id and claim) so a person reads the two lists together. ares never matches or scores them, and the read-back is not a finding and never changes readiness. `study.toml` `[review] readback` is `off`, `show` (default) or `require`: `off` returns an empty `readbacks` array, `require` refuses a report without the block at `review add`. An unreadable `study.toml` keeps `show` and adds one `review-readback-settings` note under `info`. Reports without the block keep their bytes and event hashes.

The global `review` gate needs a clean current check/build, at least two distinct model families for that evidence hash, and no open blocking finding. Checklist answers are shown, including false answers, rather than adding a separate approval condition. Readiness names every unmet condition. Approval is checked in the shared command under the study lock; reject still needs a reason but no readiness. No current command auto-requires the review gate. The gate binds both output hashes, sorted added/resolved event hashes for that build, and the active rubric hash when present. A changed build, added review or resolution reopens it; old reviews stay in the ledger but do not count toward a new build.

A no-argument `paper.build` conductor step emits `{sha256}` of the committed evidence file; a downstream `plan:<id>` gate binds it. That local gate does not replace the global manuscript `review` gate. MCP paper/review operations never start the controller loop. Claim-to-passage evidence and its contradictions await [agent-hub#931](https://github.com/STAIxBWLB/agent-hub/issues/931); readiness currently reports `claims: unavailable (STAIxBWLB/agent-hub#931)` without blocking on it. Claim verdicts stay outside ares. LaTeX/PDF container builds and venue templates are out of scope. Acceptance uses offline synthetic fixtures, not live hub/executor DAG proof.

## Memory and skill proposal workflow

Lessons and archive call the `amem` CLI on PATH (`search --json --explain`, `brief --json`, `note add - --json`). Its output parser was written against amem 0.20.3; the tests use a fake runner, so no amem version is tested live here. Start each phase with an intent-specific lesson read, then archive only at the end of the study:

```sh
ares lessons study --for "compare candidate hypotheses" --half-life 180 --limit 50 --json
ares skill propose study --file proposal.json
ares skill list study --json
ares skill check study reusable-procedure --json
ares skill decide study reusable-procedure accept --reason "Reviewed against recorded evidence" --pr https://github.com/example/project/pull/1
ares archive study --json
ares archive study --confirm <fingerprint> --json
```

`lessons` searches with `--for` text, otherwise with the study question, in the study's amem project. An intent also adds a typed `amem brief`. It reports age in fractional days (future timestamps clamp to zero), T1 relevance with amem recency removed, half-life-decayed score and 1-based rank. The formula is `score = relevance * 0.5^(age / halfLife)`; ties put fail notes first, then lexical id. Half-life defaults to 180 days, bounded to 1..3650; result limit defaults to 50, bounded to 1..50. The command is read-only and takes no study lock.

Archive derives fail notes from pivot decisions, findings from current closed investigation/final results and resolved review contradictions, and decisions from selection/final seeds. Fail fields use recorded cause/retryWhen or `not recorded`; outcomes retain negative reasons. Open contradictions stay out. Existing study-result notes start with study id/question; their evidence uses study-scoped attempt/run refs, split into consecutive notes of at most 16 refs so none are dropped. Preview writes nothing. Its fingerprint binds the full canonical note list and stays valid across receipts. Confirmation writes at most the first 200 pending notes in stable order, reports `remaining`, and records returned ids/content hashes in one `archive.exported` event. Repeat the same confirmation for later batches; already-exported hashes are skipped. Partial failures commit successful receipts and explain how to continue. Changed source notes invalidate confirmation. Receipt capacity is checked before any outward write, and confirmed calls hold the study lock. Errors never include amem stdout/stderr. Note text travels on stdin, and `--`-leading option values get one leading space for the amem parser. Agent markers and home/config context are allowlisted; API credentials stay stripped.

New proposals write `skillProposal: 2` by default, with no opt-in or downgrade. Input is `{name,summary,steps,evidence,applicability?,limitations?,counterevidence?}`. Name follows the run-name rule; summary is at most 4,000 UTF-8 bytes, steps 1..64 nonblank strings of at most 1,000 bytes, optional applicability at most 2,000 bytes, and limitations at most 16 strings of 1,000 bytes. Evidence requires a source; evidence plus counterevidence have at most 64 unique current-study typed refs or full 32-hex amem ids, including compatibility display strings. Caller-supplied inspections are refused. The source owner creates body-free inspection receipts before one file/event commit. The complete deterministic Markdown, including receipts, must fit 16 KiB. At most 100 proposals including terminal states are kept. Missing/unsupported evidence never becomes valid just because the proposal can be queued.

`ares skill check <dir> <name>` explicitly returns availability, integrity, recorded outcome and reviewer-support status separately. It reads sources without study writes or export. A check/accept has one aggregate 25-second/262,144-byte response budget across the shared local provenance projection and all amem stdout/stderr, not a fresh budget per ref. Local source files retain the provenance reader's existing bounds. Unsupported local record versions stay unsupported and require a compatible ares version or restoration of the local record, keeping original bytes unchanged; this is distinct from the amem >=0.22.1 screened-reader dependency. Local refs use one captured producer graph and a generation recheck rather than re-scanning it for every ref. The monotonic wall budget cannot be stretched by an injected observation clock. Expiry-normalized unavailable receipts clear the digest; proposal budget/journal failures identify skill propose and give retry/revise guidance.

V2 acceptance reruns all required evidence AND cited counterevidence under the owned study lock. Both must remain available with the same digest, integrity, recorded meaning and source version as the proposal's source-owned receipts. Missing, privacy-refused, changed, unsupported or over-budget sources refuse acceptance with a revised-proposal/honest-limitations next step; counterevidence cannot disappear silently and make a rule easier to accept. Local source/proposal generation is checked again before the single atomic decision commit. Before commit, the pending decision is replay-validated. Decision inspections are validated independently of the immutable proposal Markdown ceiling (and remain within the ledger bounds), so a longer valid observation timestamp does not corrupt a near-limit proposal. The receipt stores a fingerprint over the actual inspections, source generation and response observation times. Accepted v2 receipts require a 64-hex localGeneration whenever any evidence or counterevidence is an ares ref; amem-only receipts require null. A terminal proposal can still report available source inspections, but acceptReady is always false and a new/revised proposal is needed for new evidence. External observations are what the owner returned at those times, not an atomic cross-store snapshot. Negative/no-winner/unfinished results retain non-success meanings; even a recorded successful experiment does not establish support or entailment.

Accept requires a reviewed HTTP(S) PR URL without credentials, kept only as the actor's supplied reference; ares never opens, validates or merges the PR. Reject and withdraw need no source recheck. Every terminal state is final, and withdrawal is allowed only while proposed. Historical v1 Markdown and terminal decisions remain untouched and display `legacy-unresolved`; an explicit check reports that the old record lacks the v2 contract rather than retroactively rejecting its decision. Older readers refuse new v2 records with version guidance, so default v2 writes need a compatible minor release. No automatic installation, activation, vault promotion or new export path is added.

The console displays stored applicability, limitations, counterevidence and receipt strengths separately. Polling/listing never calls a source reader; proposal/check/accept are explicit source-inspection operations. Stored `inspection-required` receipts are not a current privacy check, and acceptance always rechecks. Synthetic executable tests exercise actual owned-process cleanup/spawn/output bounds without real amem, while provider/OS fixtures make no live interoperability or scientific-support claim.

A local ref is an `ExecutionReferenceV1` with the current study id as `projectKey`, a `PROVENANCE_KINDS` kind and the exact native id. Compatibility strings `ares:<study>/<kind>:<native-id>` map directly to that address; aliases such as `run` and arbitrary file/URL inference are unsupported. Wrong-study or ambiguous refs never trigger another study scan. The read-only resolver returns available, missing, changed, unavailable or unsupported, with permitted digest/version/status metadata only. Digests for ledger sources bind the relevant canonical record or folded idea/dispatch state, excluding unrelated later appends. Valid negative/no-winner results stay visible with their negative meaning; unfinished, corrupt, missing and historical-only sources cannot be represented as validated successful outcomes. An artifact inventory is receipt-only evidence, not a read of executor bytes. Availability or a recorded success never establishes scientific entailment or support for a reusable rule; that remains a reviewer judgment.

Amem exact-id inspection uses the screened `amem_show` MCP contract pinned to agent-mem 0.22.1 (`src/memory/amem-show.ts`), with a short-lived `amem mcp` child scoped by the startup study cwd. The reader requires advertised `{id}` support and serverInfo version >=0.22.1, sends the full 32-hex id, and requires a byte-for-byte returned-id match. Missing contract capabilities are unsupported and need a separately specified compatible dependency, never CLI show/search or storage fallback. A standalone session has a 25-second/262,144-byte cap, further reduced by the shared multi-source budget; it forwards only actual inherited identity/config environment values, never fabricates agent markers, and closes its owned process group. Hidden, absent and refused results, plus raw capture/repo response wrappers, collapse to the same unavailable projection. A curated View source label is provenance text rather than a curation discriminator. A permitted body is hashed transiently and discarded; only digest, version, kind and the actual response observation time may survive. No live amem/vault interoperability is claimed by the fake-stream fixtures.

Receipt deduplication applies only to successful exports recorded in ares. A crash after amem writes but before the ares receipt commit remains ambiguous: reconcile with the owner before retrying an interrupted/crashed archive, because an unreceipted retry may duplicate a note. This is receipt-only recovery, not exactly-once cross-store export. PR URLs are actor-supplied references, not proof that a PR exists or merged.

Survey and experiment studies both support lessons, archive and all skill commands. Survey archives can export resolved review contradictions, and are empty when no eligible lessons exist. Selection, ideas and experiment-result operations remain experiment-only. All A5 acceptance tests use synthetic records and fake runners; no live amem or vault interoperability is claimed.

## Harness rounds (fixture-only)

Experiment studies can record an independent bounded improvement-round declaration without a container protocol or any model/probe launch:

```sh
ares harness set study --file round.json
ares gate approve study harness:round-one
ares harness import study round-one --file synthetic-probe-fixture.json
ares harness show study --round round-one --json
```

These are local ares-owned forms, not agent-hub producer wire import or attestation. The matching MCP tools are `ares_harness_set`, `ares_harness_import` and read-only `ares_harness_show`, through shared operations. At most 16 exact task identities and two candidates per round are allowed; each form is at most 64 KiB and the index at most 1 MiB. The `harness:<id>` gate binds config/guidance/frozen refs, uses the study default autonomy and reopens on explicit definition changes. Previous events remain; duplicate identical sets/imports write nothing. Existing protocol/design/final gates, attempt records and scientific denominators stay independent.

A separate read-only library mapper accepts agent-hub public `GuidanceReadResult` metadata pinned to `50100a8`, preserving native variant/experiment/task identities, lifecycle, layer, section, hashes, byte counts and evidence-key status. It omits rationale text with `rationaleOmitted: true`; unavailable stays explicit. Opaque `ahub` references are decoded as addresses only. This adds no CLI/MCP command, hub resolver, skill evidence, probe receipt, handoff assurance or live import; the local fixture forms above remain unchanged. See the [public-metadata boundary](docs/design/harness-guidance-mapper.md).

`controlled-lane` authoring must name source execution refs for its measured stages, but current real imports and end-to-end evaluation are always unavailable. Synthetic comparisons can be compatible only, never matched or host-observed. Unknown usage and sampling remain unknown; model/config/input/environment/toolset/budget drift stays explicit. No raw transcript, environment or assurance claim is imported. Nothing starts a probe, calls a model or mutates a hub. Local contrast/composition/adoption and the read-only Harness rounds panel are available; all dispositions remain experimental and fixture-only. Frozen prior-experience controls are described below. See [the T1 schema and fixture boundary](docs/design/harness-rounds.md) for fields, source strengths, limits and what remains unverified.

After importing admitted fixtures, use the current `transitions.fingerprint` from `ares harness show study --json` in each form:

```sh
ares harness contrast study round-one --file contrast.json
ares harness compose study round-one --file composition.json
ares harness close study round-one --file closure.json
ares harness close study round-one --file closure.json --confirm CONFIRMATION_FINGERPRINT
ares harness adopt study round-one --file adoption.json
ares harness adopt study round-one --file adoption.json --confirm CONFIRMATION_FINGERPRINT
```

Contrasts distinguish deterministic-check, blinded-judgment and actor-claim provenance and cite exact admitted probe/output hashes. A blinded contrast may declare two presentations with reversed order. Agreement on the same side determines improved or regressed, two ties yield unchanged, and disagreement yields inconclusive. The view reports `orderControl` per contrast and counts per round and composition section. Per-section keep/drop/revise decisions link current contrasts. A new successor remains unexecuted until its own exact fixture import; preserving identical previously executed bytes reuses that record instead of counting another sample. Adoption must cite the selected arm's admitted execution in checks (an identical-byte successor may reuse its reported existing execution); missing execution refuses before preview. It records a distinct independent deterministic check (unavailable for all current fixtures), first previews, then writes adopted-experimental disposition and closure together under the harness gate. Separate `harness close` records baseline-kept, inconclusive or withdrawn without adoption. Every closure immutably binds the round/evidence hashes, outcome, actor and reason; stale closures remain visible in history. Stale confirmations refuse; changed evidence makes old readiness stale, and definition changes reopen it without rewriting decisions. Correctness remains unavailable and transfer not demonstrated. Baseline preservation and inconclusive are normal closures, not scientific outcomes. The console Harness rounds panel shows the same comparison/edit-to-evidence table with no action or implicit source reads. See [the bounded forms and readiness contract](docs/design/harness-rounds.md#contrast-composition-and-experimental-closure).

## Reviewed harness lesson candidates

After a current harness closure, use `ares lesson propose <dir> --file PATH|-`, `lesson list`, `lesson check <dir> <name>` and `lesson decide <dir> <name> --file PATH|-`. A proposal binds the closure hash, concrete contrast/composition changes, probe/output behavior refs and typed counterevidence, with procedure, applicability, limitations, when-not-to-use, failure and retry conditions. The typed source reference kind is `harness-closure`. Bounds are 64 proposals, 16 KiB per proposal and a 1 MiB receipt-checked local index.

Current fixture sources may produce only single-task `observation`, `fail` or `limitation` notes; `no-lesson` is never exported. Acceptance rechecks unchanged sources and counterevidence under the study lock, binds proposal/evidence hashes, records the reviewer reason, and requires `acknowledgeStrength` to equal `synthetic-fixture; not evidence of real agent behavior`. An accepted candidate can be withdrawn. Listing is local; checking is an explicit source read. Reflection metadata and an experimental closure never establish real behavior, successful improvement or transfer.

Accepted, current candidates enter ordinary archive preview/confirmation. Every exported note retains the literal fixture label, single-task scope and limitations; observation maps to finding, failure/limitation to fail. Export rechecks accepted evidence and counterevidence. Archive is still the final study step. Successful returned ids are receipted, but an interrupted amem write without an ares receipt requires operator reconciliation and may duplicate on retry; no exactly-once cross-store guarantee is made. Real producer execution and live transfer remain future work.

## Frozen prior-experience context

Fix a study-local order before the first round, freeze an empty baseline/no-library control or an eligible prepare-only fixture selection, then bind its returned `streamSha256` and `improverContextHash` in the round's optional `context`:

```sh
ares harness stream set study --file stream.json
ares harness stream show study --json
ares experience select study --file selection.json --json
ares experience freeze study --file selection.json --json
ares experience check study round-two --model synthetic-model --runtime synthetic-runtime --json
# Nonempty contexts also require the matching --toolset-sha256 HASH.
```

Streams have 1..16 ordered unique task ids and immutable membership/order. Snapshots are body-free, bounded to 16 entries/16 KiB and frozen before the round starts. Legacy rounds without `context` keep their binding. Improver context stays separate from worker baseline/effective-input hashes; nothing activates guidance or starts a session.

Nonempty prior-experience and retrieval-only preparation now require an earlier same-study task in the immutable stream, its current native harness closure, an accepted unchanged lesson, a unique archive receipt, and an exact current screened amem note matching the exported content. Model, runtime and toolset hash must match; model identities allow up to 256 UTF-8 bytes across fixture, lesson, experience and MCP validation. Temporal and compatibility eligibility is checked locally before any exact-id counterevidence or note read. Ranking alone grants no eligibility: generic unreceipted ids refuse before an exact-id read. Frozen pins retain fixture strength and `transfer: not-demonstrated`; checks return `prepareOnly: true`, and selection reports `liveEligible: false`. Controlled-lane and live-trial use refuse fixture entries. Pre-handoff checks recheck the local chain, counterevidence and current screened digest/version; changed, withdrawn, missing or privacy-refused sources block the context. Note text is transient and never stored in the snapshot; empty controls invoke no source process. Retrieval-only exposes a transient guidance slot while worker context remains baseline-only. No guidance activation or session launch is added. [Schema, reviewed lesson chain and preparation limits](docs/design/harness-experience.md) describe the full boundary.

## Console workflow

Register only studies the console should read; ares never scans the disk:

```sh
ares console add /absolute/path/to/study
ares console list --json
ares setup console --json
ares setup console --apply --json
# To remove only the registration, including one whose study moved:
ares console remove /absolute/path/to/study
```

The bounded version-1 registry is `$AGENTHUB_HOME/research/studies.json` (at most 200 absolute/canonical study directories, private 0600 file in a 0700 directory). Add requires a readable study; add/remove are idempotent. A moved or unreadable study remains registered and appears as `unavailable`, with its restore reason. Remove can use its listed path without reopening the study.

The API-1 plugin supplies `studies`, `study`, `lineage` and `compare` panels, plus inbox items for pending gates, still-new recorded watch candidates with the current display rubric, proposed skills, open review findings, failed/unknown attempts and unavailable studies. A truncated watch receipt produces an event-timed overflow notice rather than guessing provenance for unrecorded ids. Partially unreadable records produce an alert instead of false zero counts; empty stores and unfinished optional phases are normal. The study view links only the fresh built manuscript (at most 2 MiB) as `text/plain`; ares generates no PDF or figures. Reads stay in process, with no search, container or plan-control subprocess.

The study detail's Lineage and Compare buttons open local read-only views. Lineage rows preserve typed native ids, revisions and hashes; relationship rows show their source proof. Current, historical, corrupt, missing and not-read states stay explicit. Continue with Next lineage page, or restart when the source snapshot changes; capped graphs remain partial. Graph pagination uses its own opaque cursor, separate from the console polling cursor. Compare accepts one to eight attempt ids or full candidate commits, keeps failed/unknown attempts and retry ancestry visible, and shows original metrics, units, code/protocol hashes, artifact digests, recorded wall milliseconds and output bytes. Unmeasured cost dimensions remain unknown. Aggregation is unavailable and never performed; the panels create no winner, result receipt, gate decision or recovery action. Existing closed investigation and fresh final results remain the authorities.

Every console write first returns a write-free preview and fingerprint. Confirmation recomputes the selected study and bound content under the existing command lock and refuses drift. The wire ids are `gate.approve`, `gate.reject`, `screen.include`, `screen.exclude`, `skill.accept`, `skill.reject`, `skill.withdraw` and `archive.confirm`. The id selects the decision; there is no separate page-supplied decision field. Rejections and screening/skill decisions require reasons; skill acceptance also requires the reviewed HTTP(S) PR URL. The ledger actor is the person, with verified `meta.identity` when the console supplies it; page actor/meta fields and other unsupported action fields are refused. A read-only console (`acon serve --read-only`) refuses actions before invoking the plugin.

Console archive writes to amem only after confirmation and has a 25-second total child-process budget inside the console's 30-second provider ceiling. Returned note ids are receipted on partial failure; refresh and review a new console preview to continue, or inspect `ares archive` from the CLI. The final study step remains archive, after paper/review and skill decisions. No live amem/vault or deployed-console interoperability is claimed by the offline fixture tests.

## Plan and conductor workflow

A plan connects existing commands, approval gates and read-only hub task references. It can close investigate, ablate and final results and bind their output references to downstream gates. Create a study first. This offline example checks two drafts, with an approval between them: put citation-free text in `plan-study/draft.md` and `plan-study/final.md`, and save this definition as `draft-plan.json`:

```json
{
  "v": 1,
  "nodes": [
    {"id": "check-draft", "kind": "step", "command": "cite.check", "args": {"draft": "draft.md"}},
    {"id": "review", "kind": "gate", "needs": ["check-draft"], "binds": ["check-draft"]},
    {"id": "check-final", "kind": "step", "command": "cite.check", "args": {"draft": "final.md"}, "needs": ["review"]}
  ],
  "edges": []
}
```

```sh
ares init plan-study --question "Are the draft citations ready for review?"
# Write the two draft files described above, then set the plan.
ares plan set plan-study --file draft-plan.json
ares plan show plan-study --json
# Terminal A: stays open, initially paused.
ares run plan-study --parallel 2
```

In terminal B, use the revision from `plan show` (1 for this first definition):

```sh
ares plan control plan-study resume --command-id resume-1 --expected-revision 1
ares gate list plan-study
# After plan:review is pending with complete upstream outputs:
ares gate approve plan-study plan:review
ares plan show plan-study --json
```

`run` exits 0 when the plan is done. Each controller start restores an unfinished plan paused; resume it explicitly from another terminal or MCP client. SIGINT/SIGTERM stops admission, drains active command calls, records paused when still running, and releases the controller lock. Detached attempts stay alive for `attempt reconcile`. A live or foreign controller owner is refused; a dead same-host owner is recoverable by pid and process start identity, never by lock age. Waiting observations use 1 s to 30 s backoff, reset on progress, and unchanged polls write nothing.

Plan definitions accept at most 128 nodes, 512 explicit edges and 128-byte ids, with no cycles or missing dependency endpoints. `needs` and `edges` both supply dependencies; a gate's `binds` may name only upstream nodes. A step command is one of `lit.search`, `lit.verify`, `lit.bib`, `cite.check`, `attempt.run`, `investigate.close`, `ablate.close`, `final.close`, `paper.build`, `watch.run`. Close/build and `watch.run` steps take no args. `watch.run` uses the saved watch synchronously and emits the completed `{added}` count; every-source failure records the run and fails the node. Named `args` carry CLI options without `--`, including `year-from`; positional inputs are `query` for search, optional `ids` for verify, and `draft` for cite check. `attempt.run` needs `repo` and `commit`, always detaches, and accepts seed/run/label/retry plus the reuse/force-fresh controls described above. Steps refuse controller-owned `json` and `detach` arguments. Relative `repo` and `draft` resolve against the study directory. Scope, screen and design prerequisites still apply to the underlying commands.

`--parallel` admits 1..8 step nodes (default 1). Attempt steps also obey the lower executor cap (default 1), which includes attempts started outside the plan. Start plan attempts with both limits set above one to run independent attempt nodes concurrently. Plan state is replayed from ledger events. `plan show` is lock-free and lists each node's current status, last observation, attempt/retry/task references, gate decisions, uncertain nodes and controller owner. It also shows `hubProject` when a hub read resolves a board.

Controls require a caller-chosen `--command-id` and the current definition's `--expected-revision`. Identical requests replay their original receipt, even after a definition change; reusing an id with another payload or using a stale revision for a new request refuses. Controls do not bump the definition revision. `pause` stops admission, `resume` allows it, `cancel <node>` stops that node's attempt when one exists, and `retry <node>` makes a failed, cancelled, uncertain, stale or completed node eligible for a fresh dispatch. Retry links an existing parent attempt; a predicted id with no attempt record is not a retry parent. `skip <node>` releases ordinary control dependencies without producing output, and never passes any ancestor gate. Hub cancellation is local only.

Changing a consumed node's definition or dependencies marks it and consumed descendants stale; never-run nodes remain eligible after their dependencies finish. Stale nodes need explicit retry. An unobservable interrupted step becomes uncertain and is never replayed automatically. A changed upstream output invalidates its plan gate approval; pending gates in auto autonomy are approved inside the controller's commit with actor `auto`. Which person or agent may approve a local plan gate remains workspace policy.

### Hub references

A hub node has this shape, using the campaign/unit ids from an existing agent-hub campaign:

```json
{"id": "variants", "kind": "hub", "campaign": "rc-0123456789ab", "unit": "variants", "needs": ["check-draft"]}
```

The planner drafts that campaign and a person approves/activates it in agent-hub. Ares only reads: it never drafts, revises, approves or creates hub tasks. The controller host needs `ahub` on PATH. Its bounded `ahub --project <study-dir> status --json` and `study show <campaign> --json` calls resolve the nearest hub project within the Git boundary; `status.cwd` becomes `hubProject`. A hub node whose project cannot be resolved/reached stays dispatched with a named read error. Studies outside a hub project can still run plans with steps and local gates.

A ready hub node records its unit's child task id and waits for that task's approval. Pending campaign approval or activation waits without a manual retry. An initial read outage may leave the dispatch unbound until its first successful read; the task is then pinned for that plan revision, including across restarts and retries. Missing units/tasks, cancelled tasks and a different binding fail with the reason. A new plan revision can bind the unit's new task. Hub waits use the controller backoff, do not consume step slots, and do not redispatch agent work. Their completed output is an id/hash reference, so a downstream plan gate can bind to it.

## Execution lineage

Read local execution references and their recorded relationships with `ares lineage show <dir> --json`. Focus the read with `--root KIND --id ID`; optional `--revision REV` and `--sha256 HASH` preserve the exact source address. The CLI supplies the current study's project key. `--cursor CURSOR` continues the same source snapshot; restart from the first page after source bytes change. Pages contain at most 100 nodes, 200 edges and 256 KiB, with explicit unavailable, changed or capped results instead of a claim of complete provenance.

`ares lineage compare <dir> --attempts ID,... --json` selects up to eight existing attempts. Alternatively, `--candidates COMMIT,...` selects up to eight full commits from the closed investigation. The flags are mutually exclusive. Rows retain failed and unknown outcomes, retry relationships, original metrics and source hashes. Add `--aggregate` for per-metric count, mean, population standard deviation, minimum and maximum. A compatible selection has successful independent attempts of one commit with distinct seeds, a common protocol hash and matching metric names and units. The CLI and MCP report this compatibility even when aggregation is omitted. Mixed commits report `different-commits`. Duplicate seeds now report `duplicate-seeds`, replacing the previous same-seed check and its `different-seeds` reason. Selecting retries or attempts with reused stages makes aggregation unavailable and reports the reason under `aggregation.reasons`. Winner and verdict authority stays with the closed investigation and final results.

MCP exposes the same reads as `ares_lineage_show({study, root?, cursor?})` and `ares_lineage_compare({study, attempts?, candidates?, aggregate?})`. An MCP root is a local `ExecutionReferenceV1` with `v: 1`, `tool: "ares"`, `projectKey`, `kind`, native `id`, and optional `revision`/`sha256`. Both tools are read-only and closed-world. Reads do not acquire study locks, repair files, read executor output bodies, contact a hub or executor, or start network requests. Source receipts can remain historical or unavailable; an artifact digest is not proof that its bytes are retained. Synthetic fixture checks establish surface parity only, with no measured diagnosis or usability benefit claimed.

## Evaluation fixtures and treatment evidence

The repository preregisters synthetic Diagnose, Reuse and Supervision comparisons and preserves the frozen corpus, thresholds and T2a baseline receipts. These developer scripts are separate from product study results. The read-only `bun scripts/execution-eval.ts integration-check` verifies the seal and committed code binding and reports all 36 frozen cases; it launches no treatment arm, writes no receipt and reports zero treatment observations.

Diagnose has a read-only adapter to the actual lineage/comparison readers. The separate Reuse r2 amendment rematerializes sources from frozen source workloads with setup costs recorded separately; it supersedes the original opaque-byte source setup without changing the v1 corpus or seal. Supervision consumes the producer-owned snapshot pinned to agent-hub#1221 at `a470ebbd5d809e421c6fc82fab8a69434c1b2e08`. The original v1 Supervision inputs remain unsupported; a separately sealed v2 corpus supplies twelve T1-fact inputs and intent labels. Check-only integration and freeze/verify modes launch no treatment trial and create no product result authority. The v2 intent join counts present wrong/false proposals independently of absent-action coverage; the current snapshot cannot establish correct non-triggers.

Authorized CPU-only synthetic T3 trials are now recorded in the [measured treatment report](docs/verification/execution-eval-t3-report.md), with fresh controls for Diagnose and Reuse, immutable receipts and full denominators. Diagnose remains insufficient evidence: parity is by construction and human time-to-find is unmeasured. Reuse is restricted rather than adopted because the eligible-compute and no-hit-overhead gates fail. Supervision is at most retained in shadow mode, insufficient for adoption; arms A and C were not executed, and the twelve changed-deliverable misses remain unrelabeled. These are harness-observed fixture results, not native isolation, human benefit or live-board evidence. The [T4 closeout](docs/verification/execution-eval-t4-status.md) records evidence hashes, defaults and remaining live-evidence gaps: lineage remains read-only utility, eligible reuse stays off by default with explicit operator opt-in and no performance/cost claim, and advisory mode remains off without separate authorization. The sealed v1/v2 corpora and r2 receipt remain unchanged.

The separate [guidance-improvement preregistration](docs/verification/harness-eval-protocol.md) includes deterministic prerecorded controls through `scripts/harness-eval.ts`. Controls, fixture conformance and metadata decoding do not establish real model behavior, transfer, native isolation or measured cost benefit. Treatment trials and native/account/model proof still need their own authorization and evidence.

## Study export

```sh
ares study stream study --format jsonl --read-only
ares study export study --bundle /absolute/path/to/new-bundle --list --json
ares study export study --bundle /absolute/path/to/new-bundle --json
```

The study stream emits `agent-research.study-stream/v1` JSONL without taking the study lock. MCP `ares_study_stream` returns the same data as `{rows, trailer}`. The stream reads attempts, declared claims, edges and keyed included references. Every data row has a `private` marker. The snapshot is public by default and includes the study question. Set `private = true` under `[stream]` in `study.toml` to mark the snapshot private and omit the question. The stream refuses the entire output if a projected value contains a path, URL, key-like token or environment assignment.

Claim ids are the plan's point ids, scoped by consumers as `claim:<studyId>:<claimId>`. A claim hash changes when its text changes. The status is `planned`, `evidenced` or `unresolved` based on the presence and offline resolution of point evidence. Edges start at the point id and target `card:<paper-id>`, `attempt:<attemptId>` or `ref:<citekey>`. Reference rows report current identifier or document verification, with the identifier check time or explicit document approval time.

Pass the last complete trailer's `nextCursor` back as `--cursor`. An equal ledger cursor returns an empty snapshot with `unchanged: true`. Otherwise, replace the study's rows with the complete snapshot so removed claims and edges disappear. The stream compares bounded ledger reads and tries up to three times. Treat snapshots with `incomplete: true` or a missing trailer as gaps and retain the prior cursor. After editing `[stream]` settings directly, request a fresh snapshot without a cursor.

`study export` writes a dataset bundle from committed study files only; it never reads the executor workdir or logs. The target must be a new or empty directory outside the study (symlinks are resolved first); `--list` names the six files and writes nothing. Reads take the study lock once; files are written after it is released.

| File | Content |
| --- | --- |
| `manifest.json` | `bundle: 1`, format versions, hashed study id, protocol hash, seal binding, ledger time window, counts by status and run, and each file's sha256 |
| `ledger.jsonl` | event envelopes with hashed actor ids; `data` keeps only per-event-type allowlisted closed fields |
| `attempts.jsonl` | one row per attempt: identity hashes, seed, `labelSha256`, status, stage, reason class, per-stage exit code, duration, network, limits and image digest, metrics with provenance, output hashes and sealing booleans |
| `results.json` | receipt-verified closed investigate, ablate and final results plus structured rubric judgments, reduced to numbers, booleans, hashes and closed identifiers |
| `reviews.jsonl` | reviewer model family and attestation status, rubric hash and scores when present, build hash, finding kinds and counts, blocking count and resolutions |
| `evidence.json` | placeholder ref hashes, families, attempt bindings and source hashes |

Paths, mounts, container ids, argv, env, image names (digests are kept), free text and malformed identity fields are dropped. Metric names/units and the selection metric stay because the dataset needs them to read values. Every key and string value is then scanned; an absolute POSIX/Windows/UNC path, URL, `NAME=value` assignment or key-like token refuses the whole export, and nothing is written. Each file is bound-checked in memory first.

## What sealed means

The `design` gate binds the sorted `task/` file tree hashes and optional raw selection/final-seed file hashes. V1 protocols without `inputs` retain their original exact-byte seal; v1 with inputs binds the canonical path-free identity, including input names, content hashes and stage mounts. V2 binds its canonical validated definition, including stage order, data dependencies and any reuse contracts. Editing sealed identity reopens approval; relocating the same v1 input identity does not. A budget-only change still reopens the gate, while the comparable attempt protocol hash excludes budget and input locators. The executor configuration is outside the seal; the attempt records the executor it used.

Ares checks the observed container configuration and records **ares-observed** sealing by default. For an external runner, register a JSON document with `runners set <dir> --file PATH`. It contains `{"runners":{"NAME":{"publicKey":"BASE64_SPKI","projects":["PROJECT"],"revoked":false}}}`. Approve the exact trust root with `ares gate approve <dir> runners`. Auto mode still requires explicit approval. Revoke a key in both ares and agent-hub.

Start the attempt with `attempt run <dir> ... --hub-attempt PROJECT ATTEMPT PROTOCOL_HASH`. Relay the agent-hub v1 signed envelope to `runner-receipt.json` in the attempt workdir on the host running ares, then run `attempt reconcile <dir>`. With an SSH executor, place the relay file at the same absolute workdir path on the ares host. Reconcile reads the receipt locally. Verification is offline and uses Ed25519. It checks the declared hub identity and compares any signed commit, containers, metrics hash and evaluator exit status with ares observations. The signature establishes the key holder's statement. Sealing is **runner-attested** only when the signed evidence identifies separate candidate and evaluator containers and read-only evaluator mounts. Metrics, seed and other locally observed facts retain **ares-observed** provenance.

With `executor set --require-attestation`, missing or refused receipts make attempts ineligible for selection and final while preserving status, metrics and budget accounting. A valid late receipt restores eligibility on reconcile. Replaying the same signed content, including reformatted JSON, changes nothing. An already verified receipt remains effective if a later relay file is refused. `attempt show` reports the current key status separately from the recorded receipt. Bundle exports include only the attestation provenance, sealing result and key hash.

## What the checks mean

- **verified**: the identifier exists and its registry title and year match the candidate. DOI lookups consult Crossref, then doi.org for CSL JSON metadata, then DataCite. A Crossref 404 starts fallback. If doi.org is unavailable or returns unusable metadata, DataCite can still verify independently. If DataCite also has no record, the resolver failure stays unknown. Title matching normalizes case, punctuation and whitespace. If exactly one title has a colon-delimited subtitle, identical normalized main titles of at least two tokens can match. Both years must be present and at most one year apart. It never means a paper supports a claim.
- **unknown**: the registry could not be reached or answered incompletely (network failure, rate limit, server error, error or truncated feed). Run `ares lit verify` again; unknown is never treated as missing.
- `lit list --json` includes `verify.via` for the registry consulted and `verify.reason` for new unverified results. Existing verification records may omit the reason.
- When a record shows that two candidates are the same work, an unscreened one is folded in; otherwise both are flagged `duplicates`, and `ares lit bib` refuses while both are included.
- Only included and verified papers enter `references.bib`. Citekeys never change once assigned.

## Gates

`scope` binds to the content of `scope.json`; `screen` binds to the set of included papers; `design` binds the experiment protocol and task tree, plus selection/final-seeds files when present; `final` binds closed upstream results and design; `review` binds the current rendered/evidence hashes and current-build review/resolution event hashes; `plan:<node-id>` binds a plan gate to all upstream observed output references. Changing bound content returns its gate to pending. With `--autonomy auto` a pending gate is approved as `auto` when a command needs it; with `gates` (default) someone must run `ares gate approve`. The ledger records who approved: a person, an agent (detected from the agent environment) or `auto`. Which of them may approve is the workspace's policy, not the tool's. For experiments, automatic design and final approval is committed with a verified candidate start; a failed preparation records no approval. The review gate is approved explicitly after its readiness conditions pass; no current command auto-requires it.

### Autonomy policy

`ares autonomy show <dir> --json` reads the stored policy and effective mode for every phase. `ares autonomy set <dir> <auto|gates|copilot|step> [--phase PHASE]` changes the default or one override in a single study/ledger commit. The event records the actor, the complete `from` and `to` policies, and `phase` (null for a default change). A default change retains existing overrides. Earlier gate approvals and rejections are kept; policy changes do not re-decide them.

```sh
ares autonomy set study gates
ares autonomy set study auto --phase literature
ares autonomy show study --json
```

Phases are `scope`, `literature`, `hypotheses`, `design`, `investigate`, `ablate`, `final`, `posthoc`, `write`, `review` and `archive`. Only `auto` approves pending gates automatically; `gates`, `copilot` and `step` require recorded approval. Step execution and copilot draft acceptance are described below. Approval authority remains workspace policy, with no person-only restriction.

| Gate | Phase |
| --- | --- |
| `scope` | `scope` |
| `screen` | `literature` |
| `design` | `design` |
| `final` | `final` |
| `review` | `review` |
| `accept:hypotheses` | `hypotheses` |
| `accept:paper` | `write` |
| `accept:reviews` | `review` |
| `plan:<id>` | The declared phase shared by every guarded immediate downstream node; otherwise the study default |

Plan nodes may declare `phase` from the same list. Dependencies through `needs` and explicit edges both identify guarded downstream nodes. Mixed phases, any undeclared target, no targets or a hub target use the study default; a gate's own `phase` is not a substitute, and command/run names are not inferred. Phase edits participate in node staleness; changing policy does not invalidate already-approved gates. The controller reloads policy inside each approval transaction.

With an effective `step` policy, the CLI controller keeps step work exclusive even with `--parallel` greater than 1. For effect nodes (step and hub), every terminal outcome (`done`, `failed`, `cancelled`, `uncertain`, including reconciliation) and its `plan.paused` receipt (`reason: step`) are committed together when work remains. Gate approvals do not consume a step. When no work remains, the plan finishes `done` or `failed` without a pause or acknowledgement resume; a failed terminal plan makes `ares run` exit nonzero. `ares plan show` exposes `pauseReason: step`; that pause survives controller restart, and unchanged observation polls do not append receipts. Detached attempt admission is not completion: the pause follows the observed terminal result. Gates in a step phase still require approval, with no automatic grant.

Use `ares plan control <dir> resume --command-id <new-id> --expected-revision <revision>` to continue. A resume through CLI or MCP changes the same durable plan state; MCP does not start a controller. The controller must already be running via `ares run` to admit work. Mode and phase are read again inside admission and completion transactions, so pending work follows the current recorded policy. Manual-only pending gate polls do not take a study lock.

Legacy `auto|gates` string studies retain study v1 and their existing JSON layout. Object policies (`{default, phases}`), `copilot` and `step` require study v2. Once a study is v2, later policy changes never downgrade it. This reader supports v1 and v2; the published 0.1.0 reader rejects v2 with its unsupported-version guidance and leaves the file untouched. Plan `phase` is an optional v1 field: phase-free plans keep their previous shape, while the older strict 0.1.0 plan reader rejects a declared phase without changing the file.

### Copilot draft acceptance

A copilot phase produces drafts until an ordinary `accept:<artifact>` gate approves their current content hash. There are three aggregate artifacts; the guard is enabled by the **producing** phase's mode, not the consuming phase. `auto`, `gates` and `step` do not enable these guards. New studies still default to `gates`, with no implicit copilot override or automatic drafting.

| Artifact gate and phase | Producer and content | Guarded consumers |
| --- | --- | --- |
| `accept:hypotheses`, `hypotheses` | Optional `hypotheses.md` plus the complete `idea.added`/`idea.decided` journal, produced by source edits and `idea add`/`idea decide` | `protocol`, attempt admission (all runs and plan preparation), `investigate close`, the closed-investigation reader used by ablate/final trusted-source paths, `paper build`, archive preview/export |
| `accept:paper`, `write` | Manuscript source files under `paper/`, including notes/assets; `paper/build/` is derived and excluded | `review add`, `review resolve`, review readiness/approval, archive preview/export |
| `accept:reviews`, `review` | Complete `review.added`/`review.resolved` journal across all builds, produced by `review add`/`review resolve` | Review readiness/approval, archive preview/export |

Source edits or new relevant journal records make the prior accept stale (the gate becomes pending for its new hash). Gate decisions and unrelated ledger entries are excluded from artifact hashes, so approval never invalidates itself. Rebuilding or repairing `paper/build/` does not stale `accept:paper`; existing fresh-build, citation, number and review-readiness checks still apply. Acceptance is a workflow checkpoint, not scientific verification or a way to clear blocking findings.

```sh
ares autonomy set study copilot --phase write
# Author or edit paper/manuscript.md and any source assets.
ares paper check study
ares paper build study
ares gate list study
ares gate approve study accept:paper
```

In-phase editing and own-draft diagnostics remain usable before acceptance: idea edits/list, paper check/build and review edits/show do not require accepting the artifact they produce. A build still consumes accepted hypotheses when that producing phase is copilot; review edits consume accepted paper source. Diagnostics that cannot use an unaccepted trusted source report the required gate and approval command. Plan adapters preserve the same refusal guidance and do not prepare an attempt backend before hypotheses acceptance.

Approvals use the existing CLI/MCP gate handler, record the actor and bind the current hash. No agent/person exemption or person-only restriction is added, and accepts are never implicit auto approvals. Source reads are bounded: hypotheses Markdown at most 2 MiB; paper source at most 500 regular files, 64 MiB total, 1000 directories and 64 levels. Source links and special files are refused. Existing study-v2 copilot policy and version-1 gate/ledger records carry the feature; no new draft store or interchange format is introduced.

## Study files

| File | Content |
| --- | --- |
| `study.json` | question, mode, autonomy |
| `ledger.jsonl` | append-only events with actor and time, including plan state/dispatch/control receipts |
| `plan.json` | validated versioned plan definition and revision |
| `.ares.plan.lock` | controller pid, host, process start identity and ownership token |
| `scope.json` | the scope |
| `literature/watch.json` | bounded saved queries and display-only rubric |
| `literature/candidates.json` | merged candidates, screening and verification |
| `literature/cards/*.json` | extraction cards |
| `refs/references.bib` | generated bibliography |
| `task/task.md`, `task/evaluator/`, optional `task/rubric.md` | experiment task and evaluator files, written directly |
| `design/protocol.json` | validated experiment protocol |
| `design/selection.json` | sealed investigation rule, when set |
| `design/final.json` | sealed unused reserved seeds |
| `design/harness.json` | bounded harness-round declarations |
| `design/harness-stream.json`, `design/harness-experience.json` | immutable task stream and frozen body-free contexts |
| `runs/ablate/ablate.json` | declaration rows paired with winner replication, without ranking |
| `runs/final/final.json` | one-shot qualification, decisive attempts and all final attempts |
| `runs/<run>/investigate.json` | deterministic winner/no-winner result, candidate rows and totals |
| `paper/manuscript.md` | source Markdown with numeric refs and literal escapes |
| `paper/plan.json` | optional citation scopes, experiment dependencies, writing points and figures |
| `paper/slides.md` | optional source Markdown with the same evidence syntax |
| `paper/build/manuscript.md` and `paper/build/slides.md` | rendered documents |
| `paper/build/evidence.json` and `paper/build/slides.evidence.json` | separate document evidence, including figure hashes for opted-in manuscripts |
| `paper/build/render/` and `paper/build/slides.render/` | external renders and their receipts |
| `proposals/skills/<name>.md` | bounded versioned skill proposal, hash-bound to its ledger receipt |
| `proposals/lessons.json` | receipt-bound reviewed harness lesson candidates |
| `executor.json` | executor kind, optional SSH alias and required workdir |
| `runs/<run>/attempts/<id>.json` | attempt identity, stage receipts, status, metrics and artifact/log metadata |

Experiment logs and outputs live on the executor at `<workdir>/<study-id>/<attempt-id>/`, not in the study. Existing A1 survey studies remain readable without migration. Family-local setup receipts and the study registry live under `$AGENTHUB_HOME/research/`; they are not copied into each study.

## Commands

The implemented CLI surface below comes from `src/commands-table.ts`; `ares --help` prints current usage. Every operation exposing `--json` supports structured output.

<!-- facts:commands -->
```text
ares retention inspect <dir> [--offset N] [--limit N] [--json]
ares retention prune <dir> --file PATH|- [--confirm FINGERPRINT] [--json]
ares skill check <dir> <name> [--json]
ares harness close <dir> <round> --file PATH|- [--confirm FINGERPRINT] [--json]
ares harness contrast <dir> <round> --file PATH|- [--json]
ares harness compose <dir> <round> --file PATH|- [--json]
ares harness adopt <dir> <round> --file PATH|- [--confirm FINGERPRINT] [--json]
ares harness stream set <dir> --file PATH|- [--json]
ares harness stream show <dir> [--json]
ares experience select <dir> --file PATH|- [--json]
ares experience freeze <dir> --file PATH|- [--json]
ares experience check <dir> <round> --model MODEL --runtime VERSION [--toolset-sha256 HASH] [--json]
ares harness set <dir> --file PATH|- [--json]
ares harness show <dir> [--round ID] [--json]
ares harness import <dir> <round> --file FIXTURE_PATH|- [--json]
ares lineage show <dir> [--root KIND --id ID --revision REV --sha256 HASH] [--cursor CURSOR] [--json]
ares lineage compare <dir> (--attempts ID,... | --candidates COMMIT,...) [--aggregate] [--json]
ares autonomy show <dir> [--json]
ares autonomy set <dir> <auto|gates|copilot|step> [--phase PHASE] [--json]
ares lesson propose <dir> --file PATH|- [--json]
ares lesson list <dir> [--json]
ares lesson check <dir> <name> [--json]
ares lesson decide <dir> <name> --file PATH|- [--json]
ares skill propose <dir> --file PATH|- [--json]
ares skill decide <dir> <name> <accept|reject|withdraw> --reason TEXT [--pr URL] [--json]
ares skill list <dir> [--json]
ares lessons <dir> [--for TEXT] [--half-life DAYS] [--limit N] [--json]
ares archive <dir> [--confirm FINGERPRINT] [--json]
ares setup <claude|codex|kimi|pi|qwen|jcode|agy|all|console> [--apply|--undo] [--root ABS] [--json]
ares watch set <dir> --file PATH|- [--json]
ares watch run <dir> [--json]
ares watch show <dir> [--limit 1..500] [--json]
ares console add <dir> [--json]
ares console remove <dir> [--json]
ares console list [--json]
ares manifest [--json]
ares init <dir> --question TEXT [--mode survey|experiment] [--autonomy auto|gates|copilot|step] [--json]
ares run <dir> [--parallel 1..8] [--json]
ares plan set <dir> --file PATH|- [--json]
ares plan control <dir> <pause|resume|retry|cancel|skip> [node] --command-id ID --expected-revision N [--json]
ares plan show <dir> [--json]
ares status <dir> [--json]
ares study stream <dir> --format jsonl --read-only [--cursor C]
ares study export <dir> --bundle DIR [--list] [--json]
ares scope <dir> --file PATH|- [--json]
ares idea add <dir> --file PATH|- [--json]
ares idea categories <dir> --file PATH|- [--json]
ares idea report <dir> [--run RUN] [--window N] [--json]
ares idea decide <dir> <id> <refine|pivot> --reason TEXT [--attempts ID[,ID...]] [--commit SHA] [--cause TEXT] [--retry-when TEXT] [--json]
ares investigate show <dir> [--bootstrap-seed N] [--json]
ares investigate close <dir> [--bootstrap-seed N] [--json]
ares ablate add <dir> --file PATH|- [--json]
ares ablate show <dir> [--json]
ares ablate close <dir> [--json]
ares posthoc show <dir> [--json]
ares final close <dir> [--bootstrap-seed N] [--json]
ares final seeds <dir> --file PATH|- [--json]
ares selection <dir> --file PATH|- [--json]
ares selection calibrate <dir> --from-run RUN [--null COMMIT] [--z NUMBER] [--json]
ares protocol <dir> --file PATH|- [--json]
ares runners set <dir> --file PATH|- [--json]
ares executor set <dir> --kind local|ssh [--host ALIAS] --workdir PATH [--retention-cap-bytes BYTES] [--max-concurrent 1..4] [--require-attestation] [--gpu-devices IDS --gpu-min-free-memory-mb MB --gpu-max-load-ratio RATIO] [--json]
ares executor inputs hash <dir> <path> [--json]
ares executor check <dir> [--run final] [--json]
ares gate list <dir> [--json]
ares gate approve <dir> <scope|screen|design|final|review|runners|plan:node-id|accept:artifact|harness:round-id> [--reason TEXT] [--require-attested-family] [--json]
ares gate reject <dir> <scope|screen|design|final|review|runners|plan:node-id|accept:artifact|harness:round-id> --reason TEXT [--json]
ares attempt run <dir> --repo PATH --commit SHA [--seed N] [--run NAME] [--label TEXT] [--retry ID] [--reuse off|eligible] [--force-fresh] [--hub-attempt PROJECT ATTEMPT PROTOCOL_HASH] [--detach] [--json]
ares attempt list <dir> [--run NAME] [--status running|succeeded|failed|cancelled|unknown] [--limit N] [--offset N] [--json]
ares attempt show <dir> <id> [--json]
ares attempt cancel <dir> <id> [--reason TEXT] [--json]
ares attempt reconcile <dir> [--json]
ares attempt logs <dir> <id> [--stage candidate|evaluator] [--candidate-stage NAME] [--stream stdout|stderr] [--tail BYTES] [--json]
ares lit document add <dir> --file PATH|- [--json]
ares lit add <dir> [ --doi DOI | --arxiv ID | --isbn ISBN ] [--json]
ares lit search <dir> <query> [--source openalex|s2|arxiv|kci|all] [--limit 1..50] [--year-from YYYY] [--intent lexical|semantic|background] [--json]
ares lit queries <dir> [--json]
ares lit flow <dir> [--by sq] [--markdown] [--json]
ares lit list <dir> [--status new|included|excluded] [--limit 1..500] [--json]
ares lit screen <dir> <id>... --include|--exclude [--sq IDS] [--code CODE] [--reason TEXT] [--json]
ares lit card <dir> <id> --file PATH|- [--reason TEXT] [--json]
ares lit card export <dir> [ <id>... --vault ID [--model-family NAME] [--confirm FINGERPRINT] | --format md|csv [--by sq] ] [--json]
ares lit card import <dir> <id>... --vault ID [--json]
ares lit export-refs <dir> [<id>...] --vault ID [--with-cards] [--confirm FINGERPRINT] [--json]
ares lit card list <dir> [--json]
ares lit verify <dir> [<id>...] [--json]
ares lit bib <dir> [--json]
ares rubric set <dir> --file PATH|- [--json]
ares rubric show <dir> [--json]
ares judge record <dir> --file PATH|- [--json]
ares review add <dir> [ --file PATH|- | --from arev RECEIPT [--sidecar PATH] [--checklist PATH] ] [--json]
ares review resolve <dir> <review-id>/<finding-id> --reason TEXT [--json]
ares review show <dir> [--json]
ares review checklist [--json]
ares paper build <dir> [--doc manuscript|slides] [--json]
ares paper render record <dir> --file PATH --receipt PATH [--doc manuscript|slides] [--json]
ares paper render show <dir> [--doc manuscript|slides] [--json]
ares renderer set <dir> --command JSON [--timeout-s N] [--json]
ares renderer show <dir> [--json]
ares renderer check <dir> [--json]
ares evidence add <dir> --file PATH|- [--json]
ares evidence list <dir> [--json]
ares dataset add <dir> <name> --file PATH|- [--json]
ares dataset list <dir> [--json]
ares dataset show <dir> <name> [--json]
ares dataset freeze <dir> <name> [--json]
ares paper plan set <dir> --file PATH|- [--json]
ares paper plan show <dir> [--json]
ares paper check <dir> [--doc manuscript|slides] [--json]
ares cite check <dir> <draft> [--json]
ares playbook
ares mcp [--listen SOCKET [--idle-exit-ms N]]
```
<!-- /facts:commands -->

<!-- facts:mcp-tools -->
The MCP server publishes 107 tools: `ares_retention_inspect`, `ares_retention_prune`, `ares_lesson_propose`, `ares_lesson_list`, `ares_lesson_check`, `ares_lesson_decide`, `ares_skill_check`, `ares_harness_close`, `ares_harness_contrast`, `ares_harness_compose`, `ares_harness_adopt`, `ares_harness_stream_set`, `ares_harness_stream_show`, `ares_experience_select`, `ares_experience_freeze`, `ares_experience_check`, `ares_harness_set`, `ares_harness_show`, `ares_harness_import`, `ares_lineage_show`, `ares_lineage_compare`, `ares_autonomy_show`, `ares_autonomy_set`, `ares_watch_set`, `ares_watch_run`, `ares_watch_show`, `ares_console_add`, `ares_console_remove`, `ares_console_list`, `ares_setup`, `ares_manifest`, `ares_archive`, `ares_lessons`, `ares_skill_propose`, `ares_skill_decide`, `ares_skill_list`, `ares_plan_set`, `ares_plan_control`, `ares_plan_show`, `ares_status`, `ares_study_stream`, `ares_study_export`, `ares_scope_set`, `ares_gate`, `ares_idea_add`, `ares_idea_decide`, `ares_idea_categories`, `ares_idea_report`, `ares_investigate_show`, `ares_investigate_close`, `ares_ablate_add`, `ares_ablate_show`, `ares_ablate_close`, `ares_posthoc_show`, `ares_final_close`, `ares_final_seeds`, `ares_selection_set`, `ares_selection_calibrate`, `ares_protocol_set`, `ares_runners_set`, `ares_executor_set`, `ares_executor_inputs_hash`, `ares_executor_check`, `ares_attempt_run`, `ares_attempt_list`, `ares_attempt_show`, `ares_attempt_cancel`, `ares_attempt_reconcile`, `ares_attempt_logs`, `ares_lit_document_add`, `ares_lit_add`, `ares_lit_search`, `ares_lit_queries`, `ares_lit_flow`, `ares_lit_list`, `ares_lit_screen`, `ares_lit_card`, `ares_lit_card_export`, `ares_lit_card_import`, `ares_lit_export_refs`, `ares_lit_card_list`, `ares_lit_verify`, `ares_lit_bib`, `ares_rubric_set`, `ares_rubric_show`, `ares_judge_record`, `ares_review_add`, `ares_review_resolve`, `ares_review_show`, `ares_review_checklist`, `ares_evidence_add`, `ares_evidence_list`, `ares_dataset_add`, `ares_dataset_list`, `ares_dataset_show`, `ares_dataset_freeze`, `ares_paper_plan_set`, `ares_paper_plan_show`, `ares_paper_build`, `ares_paper_render_record`, `ares_paper_render_show`, `ares_renderer_set`, `ares_renderer_show`, `ares_renderer_check`, `ares_paper_check`, `ares_cite_check`, `ares_playbook`.
<!-- /facts:mcp-tools -->

Reviewed harness lesson tools are `ares_lesson_propose`, `ares_lesson_list`, `ares_lesson_check` and `ares_lesson_decide`; their mutations and explicit source checks share the CLI operations. Listing remains local.

Memory tools are `ares_archive`, `ares_lessons`, `ares_skill_propose`, `ares_skill_check`, `ares_skill_decide`, `ares_skill_list` and explicit `ares_experience_select`/`ares_experience_check`; `ares_idea_decide` accepts pivot cause/retryWhen. Archive may write external amem notes; lessons reads external amem. Explicit proposal/check/accept and experience reads can inspect owning screened amem sources and carry `openWorldHint`; skill list and console polling use stored local records only. MCP calls preserve agent attribution even without a native shell marker.

Watch tools are `ares_watch_set` (`{study, watch}`), `ares_watch_run` (`{study}`) and `ares_watch_show` (`{study, limit?}`). `ares_watch_run` always returns the detached admission result `{started:true,configSha256}` after config/scope/year preflight under the study lock. Read the eventual completed result through `ares_watch_show`; `watch.ran` records an all-source failure as `ok:false`. The finite pass stays in the MCP process, which can still answer ping and `tools/list`; another start while locked refuses. CLI `watch run` and the `watch.run` plan step remain synchronous. Registry tools are `ares_console_add` and `ares_console_remove` (`{study}`), and `ares_console_list` (no arguments). These use the same shared operations as the CLI. Registry commands manage local registration only; they do not start a console.

MCP uses shared command handlers; `ares_setup` exposes the same registration preview/apply/undo operations. `init`, the controller loop `run`, and the server entrypoint `mcp` are CLI-only. Investigation tools are `ares_selection_set`, `ares_selection_calibrate`, `ares_idea_add`, `ares_idea_decide`, `ares_idea_categories`, `ares_idea_report`, `ares_investigate_show` and `ares_investigate_close`. Plan tools are `ares_plan_set`, `ares_plan_show` and `ares_plan_control`; `ares_gate` accepts `plan:<node-id>`. Setting, showing or controlling a plan never starts the controller loop. Start `ares run` in a separate terminal before resuming through MCP. Autonomy tools are `ares_autonomy_show` and `ares_autonomy_set`; `ares_gate` also accepts `accept:<artifact>`. `ares_study_export` writes the same bundle as `study export` and needs an absolute `bundle`. Experiment tools are `ares_protocol_set`, `ares_executor_set`, `ares_executor_check`, `ares_attempt_run`, `ares_attempt_list`, `ares_attempt_show`, `ares_attempt_cancel`, `ares_attempt_reconcile` and `ares_attempt_logs`; `ares_gate` accepts `design`, `final` and `review`. Paper/review tools are `ares_paper_plan_set`, `ares_paper_plan_show`, `ares_paper_check`, `ares_paper_build`, `ares_paper_render_record`, `ares_paper_render_show`, `ares_review_add`, `ares_review_resolve` and `ares_review_show`. Phase tools include `ares_final_seeds`, `ares_ablate_add`, `ares_ablate_show`, `ares_ablate_close`, `ares_final_close` and `ares_posthoc_show`. Attempt run is always detached over MCP, and executor-reaching tools carry `openWorldHint`.

## Version and format discovery

Experiment interchange advertises `experimentProtocol: 2`, `protocolScreen: 1` and `experimentAttempt: 3`. `protocolScreen: 1` covers the optional `screen` field inside protocol v1 and v2; it is a field, not a new protocol version, so a protocol without it keeps its hash and flow. Legacy v1 protocols and attempts remain readable; fresh v2 pipelines use attempt v2, while v2 requests with eligible reuse or force-fresh use v3 with explicit control and stage receipts. Older readers refuse versions they do not support without rewriting them. The manifest also advertises retention, stage-progress, reuse, paper-plan and candidate-screen event kinds in the existing version-1 ledger envelope; those additive events do not migrate a study or rewrite prior receipts.

`ares manifest --json` (MCP `ares_manifest`, no arguments) reports the running package version, implemented command names/usages and the schema versions of family-readable records. It needs no study, network or executor. The `instructionBlock` field points to the bundled research instructions, which `asuite blocks --json` reads after installation. The `formats` map reports the highest supported version for each implemented record family; older supported records are not rewritten. `paperPlan: 4` is the highest supported `paper/plan.json` format: plans that declare claim `evidencePassages` use v4, and plans that declare dependencies or figures without them use v3. Point-only plans use v2 and legacy scope-only plans can stay v1. Older readers refuse the versions they do not support without rewriting them. `paperEvidence: 4` binds resolved claim passages (and figures, when declared); `paperEvidence: 3` binds declared figures. Plan-bound builds without figures keep v2, and plan-free builds keep v1. `paperDocuments` advertises manuscript and slides. The same manifest reports `paperRender: 1`, `rendererConfig: 1`, `experimentSelection: 2`, `selectionCalibration: 1`, `ideaCategories: 1` and `ideaReport: 1`. `study: 2` is the latest supported study format; legacy v1 is also supported. `lessonProposal: 1` covers receipt-bound reviewed harness lesson candidates and `lesson.proposed`/`lesson.decided` events. `harnessStream: 1` and `harnessExperience: 1` cover the immutable stream and body-free context; their ledger events are `experience.stream.set` and `experience.frozen`. `harnessTransition: 1` covers local contrast/composition/experimental closure. `harnessRound: 1` and `harnessFixtureProjection: 1` cover the local round namespace and explicitly synthetic projections; their ledger events are `harness.round.set` and `harness.probe.declared`. `skillProposal: 2` is the latest readable proposal format; legacy v1 remains supported and new writes default to source-inspected v2 with evidence-bound acceptance; v1 bytes and terminal decisions remain unchanged. Proposal Markdown and skill events carry their own `skillProposal` version. Older readers refuse v2 with unsupported-version guidance rather than silently treating it as v1. The `ledgerEvents` list advertises `archive.exported`, `skill.proposed`, `skill.decided`, `lesson.proposed`, `lesson.decided`, `watch.set`, `watch.ran`, `autonomy.set`, `harness.round.set`, `harness.probe.declared`, `harness.contrast.recorded`, `harness.composition.recorded`, `harness.adoption.decided`, `harness.round.closed`, `experience.stream.set` and `experience.frozen` in the version-1 ledger envelope. The manifest also lists `studyRegistry: 1`, `watchConfig: 1` and `studyBundle: 1`; a `study export` bundle manifest carries its version as `bundle: 1` rather than `v`. Unsupported ledger/proposal/registry/watch versions are refused without rewriting their bytes. `mcp.tools` publishes `{name, readOnly}` for installers; grants are fail-closed for mutating or outside-reaching tools.

Within a supported schema, readers preserve additive fields on study/attempt records and keep ledger events with unknown kinds. Appending to the ledger leaves prior lines intact; updating an attempt keeps unrecognized fields and stage entries. Unknown stage entries remain readable, including logs and totals, but budget-gated starts refuse with an upgrade instruction because this version cannot account for their resource use. A future schema version or unknown execution status/stage is refused with an upgrade instruction, leaving the original data unchanged. Unknown plan versions or node kinds are refused without changing plan.json. Command input remains strict so unknown options or protocol fields cannot silently change an experiment.

The private scope/card/candidate storage and evaluator metrics object are not family interchange schemas. The console registration uses agent-console API 1 rather than an ares interchange format. Campaign contracts and vault-note schemas remain external; the explicit card-copy workflow does not add a vault resolver to lineage or skill evidence. Setup and `--root` registration are available. See Release below for the publication procedure.

## Environment

| Variable | Use |
| --- | --- |
| `OPENALEX_API_KEY` | OpenAlex key (without it, requests share a small daily budget per IP) |
| `S2_API_KEY` | Semantic Scholar key (without it, searches are often rate limited) |
| `KCI_API_KEY` | KCI Open API key, required for `--source kci` (apply at kci.go.kr, KCI Open API) |
| `ARES_CONTACT_EMAIL` | contact address added to the User-Agent |

Keys are sent with requests only; they are never written to the study.

## Not implemented yet

Automatic idea generation, automatic manuscript writing/reviewing, LaTeX/PDF builds and venue templates.

## MCP transport

Run `ares mcp` for newline-delimited stdio, or `ares mcp --listen /absolute/path/ares.sock [--idle-exit-ms N]` for a same-user Unix socket on macOS or Linux. Each socket connection starts its own MCP session. Its hello frame supplies the client's working directory and the environment keys listed in `ares manifest --json` under `mcp.env`. A host that keeps its own copy of that list must refresh it after an upgrade and reconnect, or the server never receives a newly added key. Manifest `mcp.shared` allows asuite to multiplex sessions in one backend. Use an unused socket path in an existing writable directory. Omit the idle timeout to keep listening.

## Release

Prepare a release on a clean release branch with `bun run release:prepare <version>`. This bumps `package.json` and moves the Unreleased notes into a dated CHANGELOG section. Review and merge that bump through a PR, then fast-forward local `main` to `origin/main`. On clean, synchronized `main`, the owner runs `bun run release:tag`. It verifies the version, dated notes and successful `Check` / `ci-ok` result for that exact main commit, refuses an existing local or remote tag, and creates and pushes an annotated `v<version>` tag. Never hand-create or move a release tag or reuse a published version.

Documentation stamps must be fresh before tagging. `docs/verified.json` records, for `README.md` and `src/playbook.ts` (the `ares playbook` text), the commit their prose was last checked against and the source paths it describes; a stamped document under a covered source path also counts toward drift. `bun run check` warns about a stale document; `bun run release:tag` and the tag workflow run `check-docs --require-fresh` and refuse. To restamp in the release PR, reread each stale document against the release PR's base commit on `origin/main`, fix the prose, and set its `verifiedAgainst` to that base commit. If a prose change under a covered source path still makes the stamp stale, land that change before preparing the release so the stamp can point to the updated base. Mechanical README facts (install line, command list, MCP tools) are generated: run `bun scripts/readme-facts.ts --write` after changing `package.json`, `src/commands-table.ts` or the MCP tool table.

The required networked CI job stages the candidate and smoke-tests it on pull requests and main pushes. The smoke fetches exact-pinned runtime dependencies into an isolated npm cache, then installs the staged tarball offline before checking the CLI, manifest and MCP.

The tag workflow first waits up to 30 minutes for the exact commit's main-push `Check` workflow and `ci-ok` aggregate to succeed. A failed, skipped or cancelled result refuses release. It checks fresh documentation stamps, the matching package version, dated CHANGELOG and main ancestry before staging. It reuses CI rather than rerunning the full suite, then installs dependencies, stages a hash-bound tarball and runs clean-prefix CLI, manifest and MCP smoke checks on Ubuntu and macOS. Publication uses the exact validated Linux tarball with provenance. The GitHub release follows with the dated notes, tarball and hash manifest. Reruns edit the existing release and replace these assets, with three bounded attempts for GitHub 429/5xx errors.

After validation, the native builds run independently of npm publication. Both runners must pass the equivalence check and smoke-test their archive before the upload job attaches both archives and checksum files to the GitHub release. If a build fails, npm and the release notes can still ship. Rerun the failed jobs to add the native assets.

When the `SITE_DISPATCH_TOKEN` secret is set, the GitHub release job triggers a separate job that sends a `product-release` dispatch to STAIxBWLB/agent-hub-site so the family portal re-syncs; a dispatch failure does not fail the release. npm publication remains one-time; an already published version cannot be republished.

Publication runs only when `NPM_PUBLISH_ENABLED` is `true` and a reviewer approves `npm-production`. It uses Node 24 and npm 11.5.1 or newer with [npm OIDC trusted publishing](https://docs.npmjs.com/trusted-publishers), without an npm token. The owner manages trusted-publisher settings, environment approval and branch protection requiring `ci-ok`; the scripts do not change those settings.

N-1 for the 0.12 line is 0.11.0, the latest published patch of the 0.11 line. The networked `n1` job selects the latest stable patch of the previous minor line from npm and feeds the required `ci-ok` check. It verifies that the candidate retains all 112 CLI command names and usage forms and all 107 MCP tool names and `readOnly` values. It also checks representative study and ledger reads, existing no-input design approval, `status` and `lit list` on a study whose card has passages, harness rounds and gate bindings without rewriting bytes. See [0.12.0 compatibility](CHANGELOG.md#n-1-compatibility-with-0110) for the added option, the exit code changes and format versions.

## Development

Pull requests run Ubuntu checks by default. The `ci:macos` label adds macOS, and pushes to `main` run both. CI uses Bun 1.5.0.

```sh
bun install --frozen-lockfile
bun run check   # typecheck, boundary check, README facts, doc stamps, tests (no network), package dry-run
```

Live executor acceptance is separate from the offline gate. From a checkout with the configured SSH executor, run `bun scripts/live-exp.ts --host gpu-host`. It uses a CPU-only synthetic Git repository, checks commit-specific scores, evaluator isolation, oversized logs, read-only log retrieval and archive containment, and prints a bounded summary. It removes its labeled containers and leaves private artifacts for inspection. The recorded A2 live proof is in [PR #14](https://github.com/STAIxBWLB/agent-research/pull/14); it covers the remote host's Docker configuration, not every host or the local backend.

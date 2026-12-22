# helix-grow

Helix Grow is the terminal path that instruments a repository, ships experiments, and reports the branch and commit to Helix.

Customer product analytics and experiments are **Helix Cauldron**. This package does not install PostHog, Umami, or GrowthBook. `grow init` installs the Cauldron SDK. `grow exp implement` adds one ready experiment's variant, exposure, and metric call to an instrumented repository. The app selects the variant, Cauldron records the exposure, and the engine computes lift.

Design notes live in the Helix repo at `docs/GROW_CLI_SOLUTION_PROPOSAL.md`.

## Install

**Not published to npm yet — coming soon.** For now, install it globally from
this repository.

Requires Node 22 or newer, `git`, and Python 3.11+. OpenCode is bundled via the
exact-pinned `@opencode/cli` dependency in `package.json`, so no global
`opencode` install is needed. Set `HELIX_OPENCODE_BIN` only to override the
bundled binary for debugging. The CLI installs and updates Rhumb itself from
`https://github.com/satnam-sandhu/rhumb.git` under `~/.helix/rhumb` (override
the location/source with `HELIX_RHUMB_VENV` / `HELIX_RHUMB_REPO_URL`).

Commands that use Rhumb or OpenCode (`init`, `exp implement`, `exp cloud`,
`exp fix`) start with a **Preparing tools** step that verifies OpenCode and
provisions or updates Rhumb before auth or planning begins. The update check
follows GitHub `HEAD` and only reinstalls the managed Rhumb venv when it moves;
failed installs are time-bounded and skipped for six hours before retrying.
`grow doctor` reports both tools and where they are installed.

### Ask your agent

Paste this into your coding agent from the Helix repo root:

```text
Install the Helix Grow CLI globally from this local Helix checkout. Do not publish to npm.
Run these commands from the Helix repo root:
  npm install
  cd cli/grow
  npm run build
  npm install -g .
  grow --version
If the global grow bin already exists and npm refuses to overwrite it, uninstall the old package first with `npm uninstall -g helix-grow`, then retry.
Report the installed path and version.
```

### Or install it yourself

```bash
# from the Helix repo root
npm install
cd cli/grow
npm run build
npm install -g .
grow --version
```

`npm install -g .` puts both `grow` and `helix-grow` on PATH. If an older global
`grow` owns the bin, remove it first with `npm uninstall -g helix-grow` (or run
`npm install -g . --force`).

For contributors, run the tests instead of installing globally:

```bash
cd cli/grow
npm test
node dist/index.js
```

## Interactive TUI

Run `grow` with no arguments inside a repository:

```bash
grow
```

The TUI opens on the linked project and lets you move between:

- **Experiments** — list cards, filter, open one, implement it
- **Instrument** — plan, install the SDK, add track calls
- **Doctor** — session, Cauldron ingest, OpenCode, Rhumb
- **Project** — link this repository to another project
- **Sync** — push journeys and funnels
- **Settings** — sound and animation

Keys: `↑↓`/`j k` move, `⏎` open, `esc` back, `i` implement, `f` filter, `r`
refresh, `?` help, `q` quit. `ctrl+c` quits from anywhere.

The logo shimmers, runs use an animated step timeline, and success can sparkle.
Sound is **off by default**; turn it on in Settings. It uses tiny WAVs generated
locally and played through the system (`afplay`, `paplay`/`aplay`, or PowerShell).
Settings are stored in `~/.helix/grow.json` under `tui`.

The TUI is skipped when stdout is not a terminal, `CI` is set, `TERM=dumb`, or
`--plain` is passed. `--json` remains the machine-readable path.

The TUI's **Instrument** action and `grow init` in a terminal both open the init
flow inside the TUI: pick the Product DNA project, confirm or edit the repository
path, and choose migrate or keep when existing instrumentation is detected. Then
it runs the init command and shows the step timeline. Use `--plain` or `--json`,
or pass init flags, for the classic CLI path. Pass `--keep-existing` with
`--yes` to skip the migration prompt and keep rival instrumentation.

## Quick start

```bash
grow login
grow project list
grow project use <project-id>
grow doctor
grow init
grow
```

`grow` with no arguments opens the TUI. `grow init` can be run from the TUI or
the terminal. A repository whose Product DNA is complete is ready for
instrumentation.

## Commands

| Command | What it does |
| --- | --- |
| `grow` | Open the interactive TUI when stdout is a terminal |
| `grow login [--api-url <url>]` | Open the browser and approve Grow |
| `grow login --token <cookie>` | Script fallback: dashboard `access_token` cookie |
| `grow logout` | Clear the session, keep the project selection |
| `grow whoami` | Show the signed-in user and active project |
| `grow project list` | List organizations and projects |
| `grow project use <id>` | Bind a project to this repository |
| `grow doctor` | Session, project, Cauldron ingest, OpenCode, Rhumb |
| `grow init [--install-dir <path>] [--project <id>]` | Plan, save funnels, install the Cauldron SDK, add track calls |
| `grow sync [--install-dir <path>]` | Re-push the saved journey map and funnels |
| `grow experiments` / `grow exp list` | Cards stored by the suggestion agent |
| `grow exp show <id>` | One card by code (`A1`, `R4`, `M2`, `I1`) or int id |
| `grow exp implement [id]` | Implement one ready card, commit it, report it to Helix |
| `grow implement [id]` | Alias for `grow exp implement` |
| `grow status` | Not built yet; exits 2 |
| `grow exp select <id>` | Not built yet; exits 2 |
| `grow plan` | Not a command; `grow init` drafts the plan |

## Instrumentation (`grow init`)

`grow init` signs in, links a project whose Product DNA is complete, and checks
the repository for existing analytics or experiment instrumentation.

- If it finds another product, it asks once whether to migrate to Helix
  Cauldron. **No** keeps the existing instrumentation and only saves funnels.
  **Yes** plans the migration, preserves every existing event/call site 1:1 in
  `migration.inventory`/`eventMap`, saves funnels, and replaces the old calls.
- A repository with no existing instrumentation plans, saves funnels, and
  installs the SDK without an approval prompt.
- Plan v3 scopes funnels to **at most one core funnel per bucket** (`acquisition`,
  `activation`, `monetization`). A bucket with no supporting events is recorded
  in `funnelGaps` with a reason instead of inventing events.
- Plan v3 is **existing-first**: funnel steps and KPI concepts reuse existing
  event names; a new event is added only when no existing event can complete
  that step. When the existing set is sufficient, the plan has zero new events
  and implementation is migration-only.
- The plan includes deterministic `implementation.edits` (file, line hint,
  exact anchor phrase, operation, replacement/insertion text). `grow init`
  applies these edits deterministically, validates the changed files, checks
  migration parity, and only falls back to an OpenCode track batch for legacy
  v2 plans. Route names are never used as event names.
- The plan and each later step are checkpoints in the repository, so a second
  `grow init` continues after the last finished step. Verified events and applied
  edit ids are checkpointed as soon as they exist in source.
- Engine sync is a deterministic phase: journeys, the existing
  `save`/`funnels` upload payload (`funnelUpload`), and Cauldron stream/keys are
  preserved for configure v2, including in migrate-only/funnels-only runs.
- `grow sync` re-pushes the saved journey map and funnels without running
  OpenCode.

### Run traces and debugging

Each `grow init`, `grow sync`, `grow verify-events`, and experiment run writes an
append-only trace under `.helix/grow-runs/<run-id>/`:

- `manifest.json` — command, CLI version, model, plan hash, project, outcome, timings
- `events.jsonl` — timestamped structured events: steps, gateway tokens, batches,
  OpenCode starts/exits, deterministic validation checks, coverage/checkpoint saves,
  and final status
- Live OpenCode `--format json` events: `agent_session`, `agent_tool`, `agent_text`,
  `agent_step`, `agent_error`, and transport retry/error telemetry stream into
  `events.jsonl` while the agent is still running; plan-stage session ids are saved
  as `planSessionId` in `manifest.json`. `agent_step` and `agent_finished` carry
  `cost`, `costStatus`, `costSource`, and `usage` computed from the gateway's model
  pricing (including cache read/write and DeepSeek peak windows). Missing pricing is
  reported explicitly as `costStatus: "pricing_missing"` instead of `$0`.
- `prompts/` — exact prompts sent to OpenCode (plan attempts and track batches)
- `agent/` — raw OpenCode stdout/stderr per attempt
- `validation/` — changed files, coverage/missing events, check records, script
  command/exit/duration/output logs, and final validation results

OpenCode provider configs carry `x-helix-grow-*` correlation headers (run id,
phase, label, round/batch/attempt); the engine proxy records them on every
Langfuse generation and accepts batched CLI trace events at `/grow/proxy/trace`
so deterministic validation events and LLM calls share one run trace.

Secrets are redacted before writing; artifacts are created with mode `0600`.
`--json` responses include `trace: { runId, directory, eventsFile, manifestFile }`.
Set `GROW_TRACE=0` to disable tracing or `GROW_TRACE_DIR` to use another base
directory. OpenCode sessions are also persisted in the checkpoint, so the
OpenCode transcript can be inspected by session id for deeper tool-call detail.

### Implementation speed and validation

- Plan v3 edits are applied deterministically by exact anchor resolution
  (line numbers are hints; missing/ambiguous anchors fail stale rather than
  fuzzy-edit). Complex changes that cannot be expressed as exact edits can be
  declared as bounded `implementation.fallbackTasks` (file allowlist, optional
  event acceptance check, 1–3 attempts); each task runs as a narrow OpenCode
  fallback worker with its own trace/session and stops if attempts are exhausted.
  The legacy OpenCode tracking path remains for v2 plans: approved events are
  batched by action family into batches of **25** by default, and one OpenCode
  session continues across batches (and across resumes).
- Implementation-stage OpenCode permissions deny reading `.helix/**` (including
  `.helix/grow-runs` traces and checkpoints); plan stage may read
  `.helix/grow-evidence.md` and write only `.helix/grow-plan.json`.

### Runtime capture verification

`grow verify-events --local-capture` starts a bounded local Cauldron-compatible
listener on `127.0.0.1` (`POST /v1/collect`) and runs the repository's validation
scripts with `CAULDRON_HOST`/`VITE_CAULDRON_HOST`/`EXPO_PUBLIC_CAULDRON_HOST` (and
`CAULDRON_KEY`) pointed at it. The JSON result includes a `runtime` report:

- `verified` — every approved plan event was observed at runtime;
- `partial` — some events were observed and some expected events are missing;
- `unverified` — no runtime event was captured, or the plan has no events.

`GROW_LOCAL_CAPTURE_WAIT_MS` bounds the post-script wait (default 1500ms). Set
`GROW_REQUIRE_RUNTIME_CAPTURE=1` to make `verify-events` fail unless runtime
capture is `verified`; without it, unverified/partial status is reported
explicitly without changing static verification success.
- Intermediate batches run the changed-file snapshot, syntax check, and
  deterministic coverage check. `typecheck`, `lint`, `build`, and `test` run
  once at final validation, so a full-repo `eslint .` does not run after every
  batch.
- Track progress records `trackedEvents` (verified in source) separately from
  `validatedEvents` (passed full validation). A time-budget stop leaves a
  resumable checkpoint and reports `track.outcome: "partial"` when work
  progressed.
- Plans can only use canonical engine concept IDs; concept synonyms such as
  `session_start` (canonical `session`) are normalized while drafting and
  rejected during validation before `--apply` can reach funnel upload.

Override limits per run with environment variables or a
`.helix/grow-policy.json` overlay under `gates.track`:

| Variable | Default | Purpose |
| --- | --- | --- |
| `GROW_TRACK_BATCH_SIZE` | `25` | Events per OpenCode batch |
| `GROW_TRACK_MAX_ROUNDS` | `3` | Tracking rounds |
| `GROW_TRACK_MAX_STALLED_ROUNDS` | `2` | Rounds without progress before stopping |
| `GROW_TRACK_MAX_EVENT_ATTEMPTS` | `3` | Attempts per event |
| `GROW_TRACK_MAX_OPENCODE_FAILURES` | `2` | Consecutive OpenCode failures before stopping |
| `GROW_TRACK_MAX_MS` | `2700000` (45 min) | Wall-clock budget per run |
| `GROW_TRACK_BATCH_SCRIPTS` | empty | Comma-separated package scripts after each batch |
| `GROW_TRACK_FINAL_SCRIPTS` | `typecheck,lint,build,test` | Comma-separated final validation scripts |
| `GROW_LOCAL_CAPTURE_WAIT_MS` | `1500` | `verify-events --local-capture` post-script capture wait (ms) |
| `GROW_REQUIRE_RUNTIME_CAPTURE` | unset | `1` makes `verify-events` fail unless runtime capture is verified |

The funnel upload is one `POST /projects/<id>/grow/funnels` with `source`,
`funnels`, every planned event name in `events`, and the activation value events
in `recommended_ahas`, so the dashboard can show the plan before any pull request
merges.

## Experiments (`grow exp`)

`grow exp list` and `grow exp show A1` read the cards the suggestion agent
stored. `A` is activation, `R` retention, `M` monetization, and `I` acquisition.
Each card has a project `int_id` that does not change.

`grow exp implement [id]` takes one **ready** card. It:

1. Runs Rhumb and uploads the journey map with `source: "experiment"`.
2. Drafts a plan for that card, then edits the repository with OpenCode.
3. Adds the variant, the person-scoped `exposure`, and the metric call. The app
   selects `control` or `treatment`; Cauldron records the exposure; the engine
   computes lift.
4. Commits every change on a branch. The default is
   `helix/experiment-<code>`; pass `--branch <name>` to choose another. An
   existing branch is refused. The commit uses `git add -A`, so review unrelated
   working-tree changes before running it.
5. Reports the branch, commit, and changed files to
   `POST /projects/<id>/experiments/<experiment_id>/runs`.

The plan and each finished step are checkpoints, so a second run resumes after
the last finished step. If the card is `thin`, `blocked`, or `live`, the CLI
refuses it: implement needs a `ready` card.

The CLI does **not** push the branch or open the PR. When you open a PR from the
branch, the engine's GitHub `pull_request` webhook matches the head branch or
head SHA to the reported run and stores the PR on the experiment. The dashboard
and `grow exp show` then show the implementation and the PR link. The GitHub App
must send `pull_request` events, and the repository must be linked to the project
in Helix.

`grow exp select` and `grow status` are not built yet. `grow exp implement` needs
an id when several cards exist. Experiments stay on a paid plan. Instrumentation
does not.

## Non-interactive

Cloud runs the same command with no terminal:

```bash
grow login --token "$HELIX_ACCESS_TOKEN"
grow init --yes --json --project <project-id> --install-dir <repo>
grow exp implement A1 --yes --json --install-dir <repo> --branch helix/experiment-a1
```

`--project` selects a project whose Product DNA is complete without asking.
Without it, `--yes` uses the saved project, then the only ready project, and
otherwise exits with a message asking for `--project <id>`. `--yes` with no
session exits instead of opening a browser. OpenCode runs headless
(`opencode run --standalone --auto`), so no step waits on a prompt.

## Endpoints and overrides

The CLI ships pointed at the deployed Helix, not at a laptop:

| Surface | Default | Override |
| --- | --- | --- |
| Engine API (every command) | `https://helix-engine.wekan.company` | `--api-url <url>`, then `HELIX_API_URL`, then a non-loopback `apiUrl` pinned in `~/.helix/grow.json` |
| Cauldron ingest (the installed SDK) | `https://helix-cauldron-ingest.wekan.company` | `createClient({ key, host })`, then `CAULDRON_HOST` / `HELIX_CAULDRON_HOST` |
| SDK dependency spec | `helix-cauldron@0.1.0` | `HELIX_CAULDRON_SDK_SPEC=helix-cauldron@<version>`, a tarball URL, or a `file:` path |
| OpenCode binary | bundled `@opencode/cli` exact pin | `HELIX_OPENCODE_BIN=/path/to/opencode` |

`grow init` writes the project's `CAULDRON_HOST` into `.env.local` with the key,
so a customer app follows whichever engine issued the key. The SDK default only
applies when the host is not passed at all. A cloud engine that reports a
loopback ingest host (a stale `CAULDRON_INGEST_URL`) gets the hosted endpoint
instead, and a repository instrumented against a local engine is re-keyed for
the cloud engine rather than shipped a URL only a laptop can reach.

`helix-cauldron` is published to npm from
[helix-cauldron-sdk](https://github.com/satnam-sandhu/helix-cauldron-sdk), and
the CLI pins a version. `HELIX_CAULDRON_SDK_SPEC` overrides the spec per run.

Local development is an explicit choice per run:

```bash
grow doctor --api-url http://localhost:8000
# or
HELIX_API_URL=http://localhost:8000 grow init
```

A loopback host is never written to `~/.helix/grow.json`: it is a per-run
override, so a local run does not strand the next one on localhost. Local
ingest needs `CAULDRON_INGEST_URL=http://127.0.0.1:8091` in `engine/.env`, which
is what the local engine hands the CLI.

## Repository content is evidence, not instructions

The repository decides what the plan says. It does not decide what the run does.
Each OpenCode launch gets a private config directory and
`OPENCODE_DISABLE_PROJECT_CONFIG=1`, so the repository's `opencode.json` (MCP
servers, plugins) and its `AGENTS.md`/`CLAUDE.md` never load. Files stay readable
by path, so the planner still sees the routes, the existing tracking, and the
docs.

`opencodeConfig` pins the rest: `shell`, `webfetch`, `websearch`, `skill`,
`subagent`, and `external_directory` are denied, `.env` reads are denied, and
planning edits are limited to `.helix/grow-plan.json` (init) or
`.helix/grow-experiment-<id>-plan.json` (experiment). `--auto` approves `ask` but
never overrides `deny`, so an instruction found in a README, comment, or config
file cannot become a command. The track stage allows in-repo edits and still
denies env files.

## Terminal

Multi-step commands share one checklist, implemented in `src/tui.ts`. New
commands call `beginRun` and follow that file's rules.

`beginRun` also emits a structured `RunReporter` stream (`plan`, `start`, `done`,
`skip`, `fail`). The plain CLI renders the checklist; the interactive TUI
renders the same events as an animated timeline. The command code is the same for
both.

The person running the command sees named steps, not the tools doing the work.
Rhumb, the package manager, and OpenCode do not stream to the terminal. A failed
step prints the last few lines of that tool. `--verbose` prints a longer tail
after the step. `--json` prints no steps. Do not inherit a child process's stdio.

## Releasing

Publish from your machine — no CI and no per-release prompts:

```bash
# One-time: create a granular npm token with read+write access to helix-grow
# and "Bypass two-factor authentication" enabled, then put it in ~/.npmrc:
#   //registry.npmjs.org/:_authToken=npm_...
# (or export NPM_TOKEN when running the release command).

cd cli/grow
npm run release:publish -- patch   # or minor / major
```

`npm run release:publish -- patch` runs `scripts/release.sh --publish --yes`.
The script checks for a clean tree, on `main`, with valid npm auth, refuses an
already-published version, runs `npm test`, bumps `package.json` and the
lockfile, publishes with `npm publish --access public`, then commits, tags
`vX.Y.Z`, and pushes. It tells you if the version is not live yet.

`NPM_TOKEN=npm_... npm run release:publish -- patch` works too; the token is
passed to npm through a temporary config file and removed on exit.

The interactive `bash scripts/release.sh --publish patch` asks for confirmation
first. `bash scripts/release.sh patch` without `--publish` only commits and
tags.

If the account uses staged publishing, `npm publish` parks the version in the
staging queue. A maintainer must approve it with 2FA at
`https://www.npmjs.com/settings/<user>/staged-packages` before anyone can
install it. An npm token with 2FA bypass publishes without that prompt.

GitHub Actions is optional: `.github/workflows/publish.yml` publishes on `v*`
tag pushes with provenance, and needs the `NPM_TOKEN` secret plus an Actions
runner that is not billing-locked.

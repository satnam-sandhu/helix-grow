import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

function packageVersion(): string {
  try {
    const file = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../package.json");
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as { version?: unknown };
    if (typeof parsed.version === "string" && parsed.version.trim().length > 0) {
      return parsed.version.trim();
    }
  } catch {
    // Fall back to the last known package version when package.json is absent.
  }
  return "0.1.5";
}

export const VERSION = packageVersion();

export const HELP = `grow — Helix Grow CLI

Authenticate to the same Helix account as the dashboard, bind a project, and install the Cauldron SDK.
Customer analytics is Helix Cauldron. This CLI does not install PostHog.

Run grow with no arguments in a repository to open the interactive TUI.
Run grow init in a terminal to open the interactive init flow inside the TUI.
Use --plain to force the classic output, or --json for machine-readable stdout.

Auth
  grow login [--api-url <url>]     Open a browser, sign in, and return here
  grow login --token <cookie>      Script fallback: dashboard access_token cookie
  grow logout
  grow whoami

Project
  grow project list
  grow project use <id>

Checks
  grow doctor

Install
  grow init [--install-dir <path>] [--project <id>]  Check existing instrumentation, draft a plan, then instrument. A later run resumes after the last finished step.
  grow init --plan-only [--install-dir <path>] [--project <id>]  Draft, validate, and critic-review the plan. Saves the approved plan and plan hash; changes no source files, env files, or packages.
  grow init --apply [--install-dir <path>] [--project <id>]  Implement the existing approved plan only after its plan hash and passing critic score verify. Never drafts a new plan.
  grow sync [--install-dir <path>]  Re-push the saved journey map and funnels in this repository to Helix.
  grow verify-events [--install-dir <path>] [--local-capture]  Check the approved plan events appear in real tracking calls in source. With --local-capture, run repo scripts against a local Cauldron-compatible listener and report runtime capture status.

Experiments
  grow experiments                  Cards stored by the suggestion agent
  grow exp list
  grow exp show <id>                A1, R1, M1, or I1. I is acquisition
  grow exp implement [id] [--branch <name>]  Add the variant, exposure, and metric call, commit it on a branch, and report it to Helix
  grow implement [id]               Alias for grow exp implement

Later
  grow status                       Grow run and pull request
  grow exp select <id>

Flags
  --json            Machine-readable stdout, no step checklist
  --plain           Force the classic CLI instead of the interactive TUI
  --verbose         After a step, print the tool log that is hidden by default
  --yes             Accept the project, repository, and migration choice without asking
  --project <id>    With init: use this project without asking (needs Product DNA complete)
  --keep-existing   With init: keep existing instrumentation and only save funnels (never migrate)
  --plan-only       With init (local or --cloud): plan and save only; no source edits or key minting
  --apply           With init (local or --cloud): apply the existing approved plan after hash/critic checks
  --no-push         With init --cloud: commit the instrumentation locally and stage it; no branch push
  --local-capture   With verify-events: run repo scripts against a local Cauldron-compatible capture listener
  --branch <name>   With exp implement: branch to commit the change on (default helix/experiment-<code>)
  --api-url <url>   Helix engine (default https://helix-engine.wekan.company; HELIX_API_URL overrides)
  --install-dir     Repository OpenCode edits (default: the current directory)
  --help            Show this help
  --version         Print ${VERSION}

grow init asks which Product DNA project to link, then checks the repository for existing analytics or experiment instrumentation. If it finds another product, it asks once whether to migrate to Helix Cauldron. Say no to keep the existing instrumentation and only save funnels. Say yes to plan the migration, fill gaps, save funnels, and replace the old calls. A repository with no existing instrumentation plans, saves funnels, and instruments without an approval prompt. OpenCode drafts the plan from Product DNA and the journey map. The plan covers every journey, including use after the aha moment, and classifies each one as activation, acquisition, or monetization. The plan and each later step are saved in the repository. The next grow init in that repository continues after the last finished step, including the project and repository you already linked. The approved plan stores a SHA-256 planHash over its mode, events, funnels, migration, project, policy route, critic score, and approval, plus a deterministic critic score. --plan-only requires a passing critic score (minimum 8 by default) and stops without approving the plan when validation or the critic fails after the configured revision passes. --apply requires the saved approved plan, a matching planHash and checkpoint hash, and a passing critic score before it skips drafting and continues instrumentation. Rhumb, the package install, and OpenCode stay quiet. Pass --yes to accept the project, repository, and migration choice. Pass --project <id> to choose the project without a prompt, including with --yes --json on a machine with no terminal. A --yes run with no session stops instead of opening a browser; sign in first with grow login --token.

grow exp implement [id] takes one ready card. It maps the repository with Rhumb, saves that map to Helix, drafts a plan for that card, edits the repository, commits every change on a branch, and reports the branch and commit to Helix. The app chooses control or treatment by hashing the person id with the experiment id, records the arm with exposure, and tracks the card's metric event in both arms. The default branch is helix/experiment-<code>; pass --branch to name it yourself. A pull request whose head branch or commit matches the reported branch or commit is linked back to the experiment. The plan and each finished step are saved in the repository, so a later run resumes after the last finished step. The card's status must be ready.

grow login opens the Helix sign-in page, then listens on 127.0.0.1 for the redirect.
The session is stored in ~/.helix/grow.json (mode 600) and refreshed automatically.

Commands talk to the cloud engine (https://helix-engine.wekan.company) and grow init points the Cauldron SDK at cloud ingest (https://helix-cauldron-ingest.wekan.company). For local development pass --api-url http://localhost:8000 or set HELIX_API_URL; a loopback host is never saved as the default. The installed SDK reads CAULDRON_HOST, and createClient({ key, host }) overrides it per call. HELIX_CAULDRON_SDK_SPEC overrides the pinned helix-cauldron version.

Track limits and validation (environment overrides; policy overlays under gates.track also work):
  GROW_TRACK_BATCH_SIZE             Events per OpenCode batch (default 25)
  GROW_TRACK_MAX_ROUNDS             Tracking rounds (default 3)
  GROW_TRACK_MAX_STALLED_ROUNDS     Rounds without progress before stopping (default 2)
  GROW_TRACK_MAX_EVENT_ATTEMPTS     Attempts per event (default 3)
  GROW_TRACK_MAX_OPENCODE_FAILURES  Consecutive OpenCode failures before stopping (default 2)
  GROW_TRACK_MAX_MS                 Wall-clock budget in milliseconds (default 2700000 = 45 min)
  GROW_TRACK_BATCH_SCRIPTS          Comma-separated package scripts after each batch (default none)
  GROW_TRACK_FINAL_SCRIPTS          Comma-separated final scripts (default typecheck,lint,build,test)

Run trace (debugging):
  init, sync, verify-events, and experiment runs write an append-only trace under
  .helix/grow-runs/<run-id>/: manifest.json, events.jsonl, prompts/, agent stdout/stderr,
  validation check records and script logs. --json includes a trace summary.
  GROW_TRACE=0 disables tracing; GROW_TRACE_DIR overrides the trace base directory.
`;

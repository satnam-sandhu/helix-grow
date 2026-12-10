# helix-grow

Helix Grow CLI. Phase 0 talks to the Helix engine as the same user as the dashboard: log in, pick a project, and run `grow doctor`.

Customer product analytics and experiments are **Helix Cauldron**. This package does not install PostHog, Umami, or GrowthBook. `grow init` installs the Cauldron SDK. Experiment implement is Phase 2 and waits until the engine can read Cauldron metrics. The app selects the variant, Cauldron records the exposure, and the engine computes lift.

Design notes live in the Helix repo at `docs/GROW_CLI_SOLUTION_PROPOSAL.md`.

## Install

```bash
npx helix-grow init
# or
npm install -g helix-grow
grow doctor
```

Requires Node 22 or newer. `npm install -g helix-grow` puts both `grow` and
`helix-grow` on PATH; `npx helix-grow` works because the package ships a binary
with the same name.

## Phase 0

```bash
npm install
npm test
node dist/index.js login --api-url http://localhost:8000
node dist/index.js project list
node dist/index.js project use <project-id>
node dist/index.js doctor
```

`grow login` opens a browser to the Helix engine. Sign in with Google or GitHub, approve Helix Grow, and the terminal continues when the browser redirects to `127.0.0.1`. The session is stored in `~/.helix/grow.json` (mode 600). `--token` remains a script fallback that stores the dashboard `access_token` cookie.

`grow exp list` and `grow exp show A1` read the cards the suggestion agent stored. `A` is activation, `R` retention, `M` monetization, and `I` acquisition. Each card also has a project `int_id` that does not change. `grow exp implement` and `grow status` exit 2 until those commands exist. `grow init` signs in, links a project whose Product DNA is complete, and checks the repository for existing analytics or experiment instrumentation. If it finds another product, it asks once whether to migrate to Helix Cauldron. Say no to keep the existing instrumentation and only save funnels. Say yes to plan the migration and gap filling, save funnels, and replace the old calls. A repository with no existing instrumentation plans, saves funnels, and installs the SDK without an approval prompt. The plan covers every journey, classifies each one as activation, acquisition, or monetization, and uploads those funnels. The plan and each later step are checkpoints in the repository, so a second `grow init` continues after the last finished step. There is no separate plan command. An experiment implementation will draft its own plan. Experiments stay on a paid plan. Instrumentation does not.

The funnel upload is one `POST /projects/<id>/grow/funnels` with `source`, `funnels`, every planned event name in `events`, and the activation value events in `recommended_ahas`, so the dashboard can show the plan before any pull request merges.

## Non-interactive

Cloud runs the same command with no terminal:

```bash
grow login --token "$HELIX_ACCESS_TOKEN" --api-url https://app.helix.dev
grow init --yes --json --project <project-id> --install-dir <repo>
```

`--project` selects a project whose Product DNA is complete without asking. Without it, `--yes` uses the saved project, then the only ready project, and otherwise exits with a message asking for `--project <id>`. `--yes` with no session exits instead of opening a browser. OpenCode runs headless (`opencode run --standalone --auto`), so no step waits on a prompt.

## Repository content is evidence, not instructions

The repository decides what the plan says. It does not decide what the run does. Each OpenCode launch gets a private config directory and `OPENCODE_DISABLE_PROJECT_CONFIG=1`, so the repository's `opencode.json` (MCP servers, plugins) and its `AGENTS.md`/`CLAUDE.md` never load. Files stay readable by path, so the planner still sees the routes, the existing tracking, and the docs.

`opencodeConfig` pins the rest: `shell`, `webfetch`, `websearch`, `skill`, `subagent`, and `external_directory` are denied, `.env` reads are denied, and edits are limited to `.helix/grow-plan.json` while planning. `--auto` approves `ask` but never overrides `deny`, so an instruction found in a README, comment, or config file cannot become a command. The track stage allows in-repo edits and still denies env files.

## Terminal

Multi-step commands share one checklist, implemented in `src/tui.ts`. New commands call `beginRun` and follow that file's rules.

The person running the command sees named steps, not the tools doing the work. Rhumb, the package manager, and OpenCode do not stream to the terminal. A failed step prints the last few lines of that tool. `--verbose` prints a longer tail after the step. `--json` prints no steps. Do not inherit a child process's stdio.

## Releasing

Publishing runs in GitHub Actions on tag push, so no token lives on a laptop:

1. One time: create a granular npm token with read+write access to `helix-grow`, then save it as the `NPM_TOKEN` secret in `satnam-sandhu/helix-grow` (Settings → Secrets and variables → Actions).
2. Cut the release from `main`:

   ```bash
   bash scripts/release.sh patch   # or minor / major
   ```

   The script checks for a clean tree, refuses an already-published version, runs `npm test`, bumps the version, commits, tags `vX.Y.Z`, and pushes.

3. `.github/workflows/publish.yml` verifies the tag matches `package.json`, re-runs the tests, and publishes with `--provenance --access public`.

Manual dry run without uploading: Actions → **Publish** → **Run workflow** with `dry_run` enabled. That still installs, tests, and shows `npm pack --dry-run` contents.

A local `npm publish` also works (it runs `prepublishOnly`, which tests first), but the tag flow is the one that produces provenance.


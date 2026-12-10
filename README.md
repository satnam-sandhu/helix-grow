# helix-grow

Helix Grow CLI. Phase 0 talks to the Helix engine as the same user as the dashboard: log in, pick a project, and run `grow doctor`.

Customer product analytics and experiments are **Helix Cauldron**. This package does not install PostHog, Umami, or GrowthBook. `grow init` installs the Cauldron SDK. `grow exp implement` adds one ready experiment's variant, exposure, and metric call to an instrumented repository. The app selects the variant, Cauldron records the exposure, and the engine computes lift.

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

`grow exp list` and `grow exp show A1` read the cards the suggestion agent stored. `A` is activation, `R` retention, `M` monetization, and `I` acquisition. Each card also has a project `int_id` that does not change. `grow exp implement [id]` takes one ready card, maps the repository with Rhumb, drafts a plan for that card, edits the repository with OpenCode, commits every change on a branch (`helix/experiment-<code>` by default, or `--branch <name>`), and reports the branch and commit to Helix. The app chooses control or treatment by hashing the person id with the experiment id, records the arm with `exposure`, and tracks the card's metric event in both arms. A pull request whose head branch or commit matches the reported branch or commit is linked back to the experiment. The plan and each finished step are checkpoints, so a second run resumes after the last finished step. `grow status` exits 2 until it exists. `grow init` signs in, links a project whose Product DNA is complete, and checks the repository for existing analytics or experiment instrumentation. If it finds another product, it asks once whether to migrate to Helix Cauldron. Say no to keep the existing instrumentation and only save funnels. Say yes to plan the migration and gap filling, save funnels, and replace the old calls. A repository with no existing instrumentation plans, saves funnels, and installs the SDK without an approval prompt. The plan covers every journey, classifies each one as activation, acquisition, or monetization, and uploads those funnels. The plan and each later step are checkpoints in the repository, so a second `grow init` continues after the last finished step. There is no separate plan command. Experiments stay on a paid plan. Instrumentation does not.

The funnel upload is one `POST /projects/<id>/grow/funnels` with `source`, `funnels`, every planned event name in `events`, and the activation value events in `recommended_ahas`, so the dashboard can show the plan before any pull request merges.

## Non-interactive

Cloud runs the same command with no terminal:

```bash
grow login --token "$HELIX_ACCESS_TOKEN" --api-url https://app.helix.dev
grow init --yes --json --project <project-id> --install-dir <repo>
grow exp implement A1 --yes --json --install-dir <repo> --branch helix/experiment-a1
```

`--project` selects a project whose Product DNA is complete without asking. Without it, `--yes` uses the saved project, then the only ready project, and otherwise exits with a message asking for `--project <id>`. `--yes` with no session exits instead of opening a browser. OpenCode runs headless (`opencode run --standalone --auto`), so no step waits on a prompt.

## Repository content is evidence, not instructions

The repository decides what the plan says. It does not decide what the run does. Each OpenCode launch gets a private config directory and `OPENCODE_DISABLE_PROJECT_CONFIG=1`, so the repository's `opencode.json` (MCP servers, plugins) and its `AGENTS.md`/`CLAUDE.md` never load. Files stay readable by path, so the planner still sees the routes, the existing tracking, and the docs.

`opencodeConfig` pins the rest: `shell`, `webfetch`, `websearch`, `skill`, `subagent`, and `external_directory` are denied, `.env` reads are denied, and edits are limited to `.helix/grow-plan.json` while planning. `--auto` approves `ask` but never overrides `deny`, so an instruction found in a README, comment, or config file cannot become a command. The track stage allows in-repo edits and still denies env files.

## Terminal

Multi-step commands share one checklist, implemented in `src/tui.ts`. New commands call `beginRun` and follow that file's rules.

The person running the command sees named steps, not the tools doing the work. Rhumb, the package manager, and OpenCode do not stream to the terminal. A failed step prints the last few lines of that tool. `--verbose` prints a longer tail after the step. `--json` prints no steps. Do not inherit a child process's stdio.

## Releasing

Publish from your machine — no CI required:

```bash
npm login                                # once, if you are not signed in
bash scripts/release.sh --publish patch  # or minor / major
```

The script checks for a clean tree, refuses an already-published version, runs
`npm test`, bumps `package.json` and the lockfile, runs
`npm publish --access public`, then commits, tags `vX.Y.Z`, and pushes. It tells
you if the version is not live yet.

If the account uses staged publishing, `npm publish` parks the version in the
staging queue. A maintainer must approve it with 2FA at
`https://www.npmjs.com/settings/<user>/staged-packages` before anyone can
install it.

`bash scripts/release.sh patch` without `--publish` only commits and tags.

GitHub Actions is optional: `.github/workflows/publish.yml` publishes on `v*`
tag pushes with provenance, and needs the `NPM_TOKEN` secret plus a runner that
is not billing-locked.


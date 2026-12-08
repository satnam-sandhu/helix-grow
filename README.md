# @helix/grow

Helix Grow CLI. Phase 0 talks to the Helix engine as the same user as the dashboard: log in, pick a project, and run `grow doctor`.

Customer product analytics and experiments are **Helix Cauldron**. This package does not install PostHog, Umami, or GrowthBook. `grow init` installs the Cauldron SDK. Experiment implement is Phase 2 and waits until the engine can read Cauldron metrics. The app selects the variant, Cauldron records the exposure, and the engine computes lift.

Design notes live in the Helix repo at `docs/GROW_CLI_SOLUTION_PROPOSAL.md`.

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

`grow exp list` and `grow exp show A1` read the cards the suggestion agent stored. `A` is activation, `R` retention, `M` monetization, and `I` acquisition. Each card also has a project `int_id` that does not change. `grow exp implement` and `grow status` exit 2 until those commands exist. `grow init` signs in, links a project whose Product DNA is complete, and checks the repository for existing analytics or experiment instrumentation. If it finds another product, it asks once whether to migrate to Helix Cauldron. Say no to keep the existing instrumentation and only save funnels. Say yes to plan the migration and gap filling, save funnels, and replace the old calls. A repository with no existing instrumentation plans, saves funnels, and installs the SDK without an approval prompt. The plan covers every journey, classifies each one as activation, acquisition, monetization, or retention, and uploads those funnels. The plan and each later step are checkpoints in the repository, so a second `grow init` continues after the last finished step. There is no separate plan command. An experiment implementation will draft its own plan. Experiments stay on a paid plan. Instrumentation does not.

## Terminal

Multi-step commands share one checklist, implemented in `src/tui.ts`. New commands call `beginRun` and follow that file's rules.

The person running the command sees named steps, not the tools doing the work. Rhumb, the package manager, and OpenCode do not stream to the terminal. A failed step prints the last few lines of that tool. `--verbose` prints a longer tail after the step. `--json` prints no steps. Do not inherit a child process's stdio.

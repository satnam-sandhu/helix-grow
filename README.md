# @helix/grow

Helix Grow CLI. Phase 0 talks to the Helix engine as the same user as the dashboard: log in, pick a project, and run `grow doctor`.

Customer product analytics for later phases is **Helix Cauldron**. This package does not install PostHog. `grow init` (Cauldron SDK pull request) is Phase 1. Experiment implement is Phase 2 and waits until the engine can read Cauldron metrics. GrowthBook is later.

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

`grow status` and `grow exp` exit 2 until those phases exist. `grow init` signs in, links a project whose Product DNA is complete, asks OpenCode to draft an instrumentation plan, and installs the Cauldron SDK only after you approve. The approved plan and each later step are checkpoints in the repository, so a second `grow init` continues after the last finished step. There is no separate plan command. An experiment implementation will draft its own plan. Free plans cover every journey that reaches the aha moment. Every other plan covers every journey.

## Terminal

Multi-step commands share one checklist, implemented in `src/tui.ts`. New commands call `beginRun` and follow that file's rules.

The person running the command sees named steps, not the tools doing the work. Rhumb, the package manager, and OpenCode do not stream to the terminal. A failed step prints the last few lines of that tool. `--verbose` prints a longer tail after the step. `--json` prints no steps. Do not inherit a child process's stdio.

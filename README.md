# @helix/grow

Helix Grow CLI. Phase 0 talks to the Helix engine as the same user as the dashboard: log in, pick a project, and run `grow doctor`.

Customer product analytics for later phases is **Umami on Helix's domain**. This package does not install PostHog. `grow init` (Umami SDK pull request) is Phase 1. Experiment implement is Phase 2 and waits until Helix can read Umami metrics. GrowthBook is later.

Design notes live in the Helix repo at `docs/GROW_CLI_SOLUTION_PROPOSAL.md`.

## Phase 0

```bash
npm install
npm test
node dist/index.js login --token "$HELIX_ACCESS_TOKEN" --api-url http://localhost:8000
node dist/index.js project list
node dist/index.js project use <project-id>
node dist/index.js doctor
```

`grow login` stores the dashboard `access_token` cookie in `~/.helix/grow.json` (mode 600) and sends it back as a cookie. Product routes still authenticate that way. A dedicated Grow bearer is an engine gap, not something this CLI invents.

`grow init`, `grow plan`, `grow status`, and `grow exp` exit 2 until those phases exist.

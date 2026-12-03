export const VERSION = "0.1.0";

export const HELP = `grow — Helix Grow CLI (Phase 0)

Authenticate to the same Helix account as the dashboard, bind a project, and check the local setup.
Customer analytics for later phases is Umami on Helix's domain. This CLI does not install PostHog.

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

Later
  grow init                         Phase 1 — Umami SDK pull request
  grow plan                         Phase 1 — approve the install plan
  grow status                       Grow run and pull request
  grow experiments                  Phase 2 — list experiment cards
  grow exp list | show | select
  grow exp implement [id]           Phase 2 — after Umami metrics are readable
  grow implement [id]

Flags
  --json            Machine-readable stdout
  --yes             Reserved for later confirmation prompts
  --api-url <url>   Helix engine (default http://localhost:8000, or HELIX_API_URL)
  --install-dir     Reserved for the Phase 1 SDK install root
  --help            Show this help
  --version         Print ${VERSION}

grow login opens the Helix sign-in page, then listens on 127.0.0.1 for the redirect.
The session is stored in ~/.helix/grow.json (mode 600) and refreshed automatically.
`;

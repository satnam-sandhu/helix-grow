export const VERSION = "0.1.0";

export const HELP = `grow — Helix Grow CLI

Authenticate to the same Helix account as the dashboard, bind a project, and install the Cauldron SDK.
Customer analytics is Helix Cauldron. This CLI does not install PostHog.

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
  grow init [--install-dir <path>]  Draft a plan, approve it, then instrument. A later run resumes after the last finished step.

Experiments
  grow experiments                  Cards stored by the suggestion agent
  grow exp list
  grow exp show <id>                A1, R1, M1, or I1. I is acquisition

Later
  grow status                       Grow run and pull request
  grow exp select <id>
  grow exp implement [id]           After Cauldron metrics are readable
  grow implement [id]

Flags
  --json            Machine-readable stdout, no step checklist
  --verbose         After a step, print the tool log that is hidden by default
  --yes             Accept the project, repository, and plan without asking
  --api-url <url>   Helix engine (default http://localhost:8000, or HELIX_API_URL)
  --install-dir     Repository OpenCode edits (default: the current directory)
  --help            Show this help
  --version         Print ${VERSION}

grow init asks which Product DNA project to link. OpenCode drafts the plan from Product DNA and the journey map. The plan covers every journey, including use after the aha moment, and classifies each one as activation, acquisition, monetization, or retention. Instrumentation starts only after you approve. The approved plan and each later step are saved in the repository. The next grow init in that repository continues after the last finished step, including the project and repository you already linked. An experiment implementation drafts its own plan when that command ships. Rhumb, the package install, and OpenCode stay quiet. Pass --yes to accept the only choice.

grow login opens the Helix sign-in page, then listens on 127.0.0.1 for the redirect.
The session is stored in ~/.helix/grow.json (mode 600) and refreshed automatically.
`;

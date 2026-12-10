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
  grow init [--install-dir <path>] [--project <id>]  Check existing instrumentation, draft a plan, then instrument. A later run resumes after the last finished step.
  grow sync [--install-dir <path>]  Re-push the saved journey map and funnels in this repository to Helix.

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
  --yes             Accept the project, repository, and migration choice without asking
  --project <id>    With init: use this project without asking (needs Product DNA complete)
  --api-url <url>   Helix engine (default http://localhost:8000, or HELIX_API_URL)
  --install-dir     Repository OpenCode edits (default: the current directory)
  --help            Show this help
  --version         Print ${VERSION}

grow init asks which Product DNA project to link, then checks the repository for existing analytics or experiment instrumentation. If it finds another product, it asks once whether to migrate to Helix Cauldron. Say no to keep the existing instrumentation and only save funnels. Say yes to plan the migration, fill gaps, save funnels, and replace the old calls. A repository with no existing instrumentation plans, saves funnels, and instruments without an approval prompt. OpenCode drafts the plan from Product DNA and the journey map. The plan covers every journey, including use after the aha moment, and classifies each one as activation, acquisition, monetization, or retention. The plan and each later step are saved in the repository. The next grow init in that repository continues after the last finished step, including the project and repository you already linked. Rhumb, the package install, and OpenCode stay quiet. Pass --yes to accept the project, repository, and migration choice. Pass --project <id> to choose the project without a prompt, including with --yes --json on a machine with no terminal. A --yes run with no session stops instead of opening a browser; sign in first with grow login --token.

grow login opens the Helix sign-in page, then listens on 127.0.0.1 for the redirect.
The session is stored in ~/.helix/grow.json (mode 600) and refreshed automatically.
`;

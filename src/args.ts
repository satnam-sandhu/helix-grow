export type GlobalFlags = {
  json: boolean;
  yes: boolean;
  help: boolean;
  version: boolean;
  verbose: boolean;
  apiUrl?: string;
  installDir?: string;
  project?: string;
  branch?: string;
  cloud?: boolean;
  /** Stage one: draft, validate, critique, and save the plan; change no source files. */
  planOnly?: boolean;
  /** Stage two: implement against the existing approved plan (local or HELIX_PLAN_JSON cloud). */
  apply?: boolean;
  /** Staged cloud run: commit locally and return the patch; no branch push. */
  noPush?: boolean;
  /** verify-events: run repo scripts against a local Cauldron-compatible capture listener. */
  localCapture?: boolean;
  /** init: keep existing rival instrumentation and only save funnels (never migrate). */
  keepExisting?: boolean;
};

export type Parsed =
  | { kind: "help"; flags: GlobalFlags }
  | { kind: "version"; flags: GlobalFlags }
  | { kind: "login"; token?: string; flags: GlobalFlags }
  | { kind: "logout"; flags: GlobalFlags }
  | { kind: "whoami"; flags: GlobalFlags }
  | { kind: "project-list"; flags: GlobalFlags }
  | { kind: "project-use"; id: string; flags: GlobalFlags }
  | { kind: "doctor"; flags: GlobalFlags }
  | { kind: "init"; flags: GlobalFlags }
  | { kind: "sync"; flags: GlobalFlags }
  | { kind: "verify-events"; flags: GlobalFlags }
  | { kind: "status"; flags: GlobalFlags }
  | { kind: "exp-list"; flags: GlobalFlags }
  | { kind: "exp-show"; id: string; flags: GlobalFlags }
  | { kind: "exp-select"; id: string; flags: GlobalFlags }
  | { kind: "exp-implement"; id?: string; flags: GlobalFlags }
  | { kind: "exp-cloud"; flags: GlobalFlags }
  | { kind: "exp-codefix"; flags: GlobalFlags }
  | { kind: "exp-fix"; flags: GlobalFlags }
  | { kind: "error"; message: string };

const EMPTY_FLAGS: GlobalFlags = {
  json: false,
  yes: false,
  help: false,
  version: false,
  verbose: false,
};

function takeValue(argv: string[], index: number, name: string): string {
  const next = argv[index + 1];
  if (!next || next.startsWith("-")) {
    throw new Error(`Missing value for ${name}`);
  }
  return next;
}

/** True for a bare `grow init`, which opens the TUI init wizard on a terminal. */
export function isInitTuiEntry(argv: string[]): boolean {
  let parsed: Parsed;
  try {
    parsed = parseArgs(argv);
  } catch {
    return false;
  }
  if (parsed.kind !== "init") return false;
  const flags = parsed.flags;
  return (
    !flags.json &&
    !flags.yes &&
    !flags.cloud &&
    !flags.planOnly &&
    !flags.apply &&
    !flags.noPush &&
    !flags.verbose &&
    !flags.project &&
    !flags.installDir &&
    !flags.apiUrl &&
    !flags.branch &&
    !flags.keepExisting &&
    !flags.localCapture
  );
}

export function parseArgs(argv: string[]): Parsed {
  const flags: GlobalFlags = { ...EMPTY_FLAGS };
  const positionals: string[] = [];
  let token: string | undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--") {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (arg === "--json") {
      flags.json = true;
      continue;
    }
    if (arg === "--yes" || arg === "-y") {
      flags.yes = true;
      continue;
    }
    if (arg === "--help" || arg === "-h") {
      flags.help = true;
      continue;
    }
    if (arg === "--version" || arg === "-v") {
      flags.version = true;
      continue;
    }
    if (arg === "--verbose") {
      flags.verbose = true;
      continue;
    }
    if (arg === "--cloud") {
      flags.cloud = true;
      continue;
    }
    if (arg === "--plan-only") {
      flags.planOnly = true;
      continue;
    }
    if (arg === "--apply") {
      flags.apply = true;
      continue;
    }
    if (arg === "--no-push") {
      flags.noPush = true;
      continue;
    }
    if (arg === "--local-capture") {
      flags.localCapture = true;
      continue;
    }
    if (arg === "--keep-existing") {
      flags.keepExisting = true;
      continue;
    }
    if (arg === "--api-url") {
      flags.apiUrl = takeValue(argv, i, "--api-url");
      i += 1;
      continue;
    }
    if (arg.startsWith("--api-url=")) {
      flags.apiUrl = arg.slice("--api-url=".length);
      continue;
    }
    if (arg === "--install-dir") {
      flags.installDir = takeValue(argv, i, "--install-dir");
      i += 1;
      continue;
    }
    if (arg.startsWith("--install-dir=")) {
      flags.installDir = arg.slice("--install-dir=".length);
      continue;
    }
    if (arg === "--project") {
      flags.project = takeValue(argv, i, "--project");
      i += 1;
      continue;
    }
    if (arg.startsWith("--project=")) {
      flags.project = arg.slice("--project=".length);
      continue;
    }
    if (arg === "--branch") {
      flags.branch = takeValue(argv, i, "--branch");
      i += 1;
      continue;
    }
    if (arg.startsWith("--branch=")) {
      flags.branch = arg.slice("--branch=".length);
      continue;
    }
    if (arg === "--token") {
      token = takeValue(argv, i, "--token");
      i += 1;
      continue;
    }
    if (arg.startsWith("--token=")) {
      token = arg.slice("--token=".length);
      continue;
    }
    if (arg.startsWith("-")) {
      return { kind: "error", message: `Unknown flag ${arg}` };
    }
    positionals.push(arg);
  }

  if (flags.help) {
    return { kind: "help", flags };
  }
  if (flags.project !== undefined) {
    if (flags.project.trim().length === 0) {
      return { kind: "error", message: "Missing value for --project" };
    }
    flags.project = flags.project.trim();
  }
  if (positionals.length === 0) {
    return flags.version ? { kind: "version", flags } : { kind: "help", flags };
  }
  if (token && positionals[0] !== "login") {
    return { kind: "error", message: "--token is only valid with grow login" };
  }
  if (flags.project && positionals[0] !== "init") {
    return { kind: "error", message: "--project is only valid with grow init" };
  }
  if (flags.cloud && positionals[0] !== "init") {
    return { kind: "error", message: "--cloud is only valid with grow init" };
  }
  if (flags.planOnly && positionals[0] !== "init") {
    return { kind: "error", message: "--plan-only is only valid with grow init" };
  }
  if (flags.apply && positionals[0] !== "init") {
    return { kind: "error", message: "--apply is only valid with grow init" };
  }
  if (flags.planOnly && flags.apply) {
    return { kind: "error", message: "--plan-only and --apply cannot be combined" };
  }
  if (flags.noPush && !flags.cloud) {
    return { kind: "error", message: "--no-push is only valid with --cloud" };
  }
  if (flags.noPush && flags.planOnly) {
    return { kind: "error", message: "--no-push cannot be combined with --plan-only" };
  }
  if (flags.localCapture && positionals[0] !== "verify-events") {
    return { kind: "error", message: "--local-capture is only valid with grow verify-events" };
  }
  if (flags.keepExisting && positionals[0] !== "init") {
    return { kind: "error", message: "--keep-existing is only valid with grow init" };
  }
  if (flags.branch !== undefined) {
    if (flags.branch.trim().length === 0) {
      return { kind: "error", message: "Missing value for --branch" };
    }
    flags.branch = flags.branch.trim();
  }

  const [cmd, sub, extra, overflow] = positionals;
  if (overflow) {
    return { kind: "error", message: `Unexpected argument ${overflow}` };
  }
  if (flags.branch !== undefined) {
    const implementing =
      cmd === "implement" ||
      (cmd === "init" && flags.cloud === true) ||
      (cmd === "exp" &&
        (sub === "implement" ||
          sub === "cloud" ||
          sub === "codefix" ||
          sub === "code-fix" ||
          sub === "fix"));
    if (!implementing) {
      return {
        kind: "error",
        message: "--branch is only valid with grow exp implement or grow init --cloud",
      };
    }
  }

  switch (cmd) {
    case "help":
      return { kind: "help", flags };
    case "version":
      return { kind: "version", flags };
    case "login":
      if (sub) return { kind: "error", message: "grow login takes no positional arguments" };
      return { kind: "login", token, flags };
    case "logout":
      if (sub) return { kind: "error", message: "grow logout takes no positional arguments" };
      return { kind: "logout", flags };
    case "whoami":
      if (sub) return { kind: "error", message: "grow whoami takes no positional arguments" };
      return { kind: "whoami", flags };
    case "doctor":
      if (sub) return { kind: "error", message: "grow doctor takes no positional arguments" };
      return { kind: "doctor", flags };
    case "init":
      if (sub) return { kind: "error", message: "grow init takes no positional arguments" };
      return { kind: "init", flags };
    case "sync":
      if (sub) return { kind: "error", message: "grow sync takes no positional arguments" };
      return { kind: "sync", flags };
    case "verify-events":
      if (sub) return { kind: "error", message: "grow verify-events takes no positional arguments" };
      return { kind: "verify-events", flags };
    case "plan":
      return {
        kind: "error",
        message:
          "grow plan is not a command. grow init drafts the plan, then instruments, and resumes after the last finished step.",
      };
    case "status":
      if (sub) return { kind: "error", message: "grow status takes no positional arguments" };
      return { kind: "status", flags };
    case "implement":
      if (extra) return { kind: "error", message: "grow implement takes at most one id" };
      return { kind: "exp-implement", id: sub, flags };
    case "experiments":
      if (sub) return { kind: "error", message: "Use grow exp show <id> to open one experiment" };
      return { kind: "exp-list", flags };
    case "project":
      if (sub === "list" && !extra) return { kind: "project-list", flags };
      if (sub === "use" && extra && !overflow) return { kind: "project-use", id: extra, flags };
      return {
        kind: "error",
        message: "Usage: grow project list | grow project use <id>",
      };
    case "exp":
      if (sub === "list" && !extra) return { kind: "exp-list", flags };
      if (sub === "show" && extra) return { kind: "exp-show", id: extra, flags };
      if (sub === "select" && extra) return { kind: "exp-select", id: extra, flags };
      if (sub === "implement") return { kind: "exp-implement", id: extra, flags };
      if (sub === "cloud" && !extra) return { kind: "exp-cloud", flags };
      if ((sub === "codefix" || sub === "code-fix") && !extra) {
        return { kind: "exp-codefix", flags };
      }
      if (sub === "fix" && !extra) return { kind: "exp-fix", flags };
      return {
        kind: "error",
        message:
          "Usage: grow exp list | show <id> | select <id> | implement [id] | cloud | fix",
      };
    default:
      return { kind: "error", message: `Unknown command ${cmd}` };
  }
}

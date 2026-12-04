export type PhaseNotice = {
  exitCode: 2;
  command: string;
  phase: string;
  message: string;
};

const INIT = [
  "grow init is Phase 1, and it is not built yet.",
  "When it ships, it asks the engine for a Helix Cauldron stream and tracking key for the active project if one does not exist, then OpenCode installs the Cauldron SDK so the app sends events to Cauldron ingest.",
  "It does not install PostHog. GrowthBook is later, after experiments.",
  "Phase 0 is ready now: grow login, grow project use, grow doctor.",
].join("\n");

const EXPERIMENTS = [
  "Experiment commands are Phase 2, and they are not built yet.",
  "grow exp implement waits until the engine can read Cauldron metrics for the instrumented project.",
  "The implement path ships Cauldron events. GrowthBook is not part of Phase 2.",
].join("\n");

const PLAN = [
  "grow plan is not built yet.",
  "It will show the Cauldron SDK and starter-event plan for approval before OpenCode edits the repo.",
].join("\n");

const STATUS = [
  "grow status is not built yet.",
  "It will report the latest Grow run and pull request for the active project.",
].join("\n");

export function phaseNotice(kind: "init" | "plan" | "status" | "experiments"): PhaseNotice {
  switch (kind) {
    case "init":
      return { exitCode: 2, command: "init", phase: "1", message: INIT };
    case "plan":
      return { exitCode: 2, command: "plan", phase: "1", message: PLAN };
    case "status":
      return { exitCode: 2, command: "status", phase: "1", message: STATUS };
    case "experiments":
      return { exitCode: 2, command: "exp", phase: "2", message: EXPERIMENTS };
  }
}

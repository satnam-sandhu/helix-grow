export type PhaseNotice = {
  exitCode: 2;
  command: string;
  phase: string;
  message: string;
};

const INIT = [
  "grow init is Phase 1, and it is not built yet.",
  "When it ships, it asks the engine for a Helix Cauldron stream and tracking key for the active project if one does not exist, then OpenCode installs the Cauldron SDK so the app sends events to Cauldron ingest.",
  "It does not install PostHog. Experiments are Cauldron exposure events. The engine computes lift.",
  "Phase 0 is ready now: grow login, grow project use, grow doctor.",
].join("\n");

const EXPERIMENTS = [
  "grow exp select is not built yet.",
  "grow exp list and grow exp show read the cards the suggestion agent already stored.",
  "An id such as A1 resolves to that card's int_id. I is the letter for acquisition.",
  "grow exp implement [id] drafts a plan for one ready card, then edits the repository with exposure and the metric event.",
  "The app selects the variant. Cauldron records the exposure. The engine computes lift.",
].join("\n");

const STATUS = [
  "grow status is not built yet.",
  "It will report the latest Grow run and pull request for the active project.",
].join("\n");

export function phaseNotice(kind: "init" | "status" | "experiments"): PhaseNotice {
  switch (kind) {
    case "init":
      return { exitCode: 2, command: "init", phase: "1", message: INIT };
    case "status":
      return { exitCode: 2, command: "status", phase: "1", message: STATUS };
    case "experiments":
      return { exitCode: 2, command: "exp", phase: "2", message: EXPERIMENTS };
  }
}

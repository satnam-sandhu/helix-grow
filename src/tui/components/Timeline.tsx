import { Box, Text } from "ink";
import { C, SPINNER } from "../theme.js";

export type RunStepState = "pending" | "active" | "done" | "failed" | "skipped";

export type RunStep = {
  id: string;
  label: string;
  state: RunStepState;
  detail?: string;
};

export function Timeline({
  steps,
  tick,
  width,
}: {
  steps: RunStep[];
  tick: number;
  width: number;
}) {
  return (
    <Box flexDirection="column">
      {steps.map((step) => {
        const mark =
          step.state === "active"
            ? SPINNER[tick % SPINNER.length]
            : step.state === "done"
              ? "✓"
              : step.state === "failed"
                ? "✗"
                : step.state === "skipped"
                  ? "–"
                  : "·";
        const color =
          step.state === "active"
            ? C.cyan
            : step.state === "done"
              ? C.green
              : step.state === "failed"
                ? C.red
                : step.state === "skipped"
                  ? C.dim
                  : C.dim;
        return (
          <Box key={step.id} flexDirection="row">
            <Text color={color}>{mark} </Text>
            <Text color={step.state === "pending" ? C.dim : C.text}>
              {step.label}
            </Text>
            {step.detail ? (
              <Text color={step.state === "failed" ? C.red : C.dim}>
                {"  "}
                {step.detail.slice(0, Math.max(10, width - step.label.length - 8))}
              </Text>
            ) : null}
          </Box>
        );
      })}
    </Box>
  );
}

export function Progress({ done, total, width = 30 }: { done: number; total: number; width?: number }) {
  const filled = total > 0 ? Math.round((Math.min(done, total) / total) * width) : 0;
  return (
    <Text>
      <Text color={C.cyan}>{"━".repeat(filled)}</Text>
      <Text color={C.dim}>{"─".repeat(Math.max(0, width - filled))}</Text>
      <Text dimColor> {total > 0 ? `${done}/${total}` : ""}</Text>
    </Text>
  );
}

export function Sparkles({ tick }: { tick: number }) {
  const frames = ["✦  ·  ✧  ·  ✦  ·  ✧  ·  ✦", "·  ✧  ·  ✦  ·  ✧  ·  ✦  ·", "✧  ·  ✦  ·  ✧  ·  ✦  ·  ✧"];
  return <Text color={C.pink}>{frames[tick % frames.length]}</Text>;
}

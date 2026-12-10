import { Box, Text, useInput } from "ink";
import { useState } from "react";

import { C, implementationOf, statusOf } from "../theme.js";
import { useTerminalSize } from "../hooks.js";
import { playSound } from "../sound.js";
import { Banner } from "../components/Logo.js";
import { Frame } from "../components/Frame.js";
import { Pill } from "../components/Pill.js";
import { KeyHints } from "../components/KeyHints.js";
import type { Experiment } from "../context.js";
import { openUrl, shortSha, truncate } from "../util.js";

type DetailProps = {
  card: Experiment;
  settings: { sound: boolean; animations: boolean };
  onBack: () => void;
  onImplement: (code: string) => void;
};

export function ExperimentDetail({ card, settings, onBack, onImplement }: DetailProps) {
  const { columns, rows } = useTerminalSize();
  const [message, setMessage] = useState<string | null>(null);
  const status = statusOf(card.status);
  const impl = card.implementation ? implementationOf(card.implementation.status) : null;

  useInput((input, key) => {
    if (key.escape || input === "q") {
      onBack();
      return;
    }
    if (input === "i") {
      if (card.status !== "ready") {
        playSound("error", settings.sound);
        setMessage(`${card.code} is ${card.status}. Implement needs a ready card.`);
        return;
      }
      playSound("select", settings.sound);
      onImplement(card.code);
      return;
    }
    if (input === "o" && card.implementation?.prUrl) {
      playSound("select", settings.sound);
      openUrl(card.implementation.prUrl);
      setMessage("Opened the pull request in your browser.");
    }
  });

  return (
    <Frame
      rows={rows}
      footer={
        <KeyHints
          hints={`i implement${card.implementation?.prUrl ? "  o open PR" : ""}  esc back`}
        />
      }
    >
      <Banner title={`experiments › ${card.code}`} />
      <Box marginTop={1} flexDirection="column">
        <Box gap={1}>
          <Pill label={card.bucket} color={C.violet} />
          <Pill label={status.label} color={status.color} />
          {impl ? <Pill label={impl.label} color={impl.color} /> : null}
        </Box>
        <Text bold color={C.text}>{card.title}</Text>
        <Text color={C.muted}>{truncate(card.hypothesis, Math.max(40, columns - 4))}</Text>
      </Box>

      <Box marginTop={1} flexDirection={columns >= 100 ? "row" : "column"} gap={2}>
        <Box
          flexDirection="column"
          flexGrow={1}
          borderStyle="round"
          borderColor={C.border}
          paddingX={1}
        >
          <Text color={C.muted}>control · today</Text>
          <Text color={C.text}>{card.control}</Text>
        </Box>
        <Box
          flexDirection="column"
          flexGrow={1}
          borderStyle="round"
          borderColor={C.cyan}
          paddingX={1}
        >
          <Text color={C.cyan}>variant · the one change</Text>
          <Text color={C.text}>{card.variant}</Text>
        </Box>
      </Box>

      <Box
        marginTop={1}
        flexGrow={1}
        flexDirection={columns >= 100 ? "row" : "column"}
        gap={2}
      >
        <Box
          flexDirection="column"
          flexGrow={1}
          borderStyle="round"
          borderColor={C.border}
          paddingX={1}
        >
          <Text color={C.muted}>how we read it</Text>
          <Text color={C.text}>{card.metric}</Text>
          <Text color={C.dim}>
            {card.metricEvent ? `event ${card.metricEvent}` : "no metric event"}
            {card.expect ? ` · expect ${card.expect}` : ""}
          </Text>
          <Text color={C.dim}>{card.readout || "Reading…"}</Text>
        </Box>

        <Box
          flexDirection="column"
          width={columns >= 100 ? 44 : undefined}
          borderStyle="round"
          borderColor={C.border}
          paddingX={1}
        >
          <Text color={C.muted}>implementation</Text>
          {card.implementation ? (
            <>
              <Pill label={impl?.label ?? card.implementation.status} color={impl?.color ?? C.muted} />
              {card.implementation.branch ? (
                <Text color={C.text}>
                  {card.implementation.branch}
                  {card.implementation.commit
                    ? ` @ ${shortSha(card.implementation.commit)}`
                    : ""}
                </Text>
              ) : null}
              {card.implementation.prUrl ? (
                <Text color={C.cyan}>{card.implementation.prUrl}</Text>
              ) : (
                <Text color={C.dim}>No PR linked yet. Open one from the branch.</Text>
              )}
            </>
          ) : (
            <Text color={C.dim}>Not implemented from the CLI yet.</Text>
          )}
        </Box>
      </Box>

      {card.hold ? (
        <Box marginTop={1}>
          <Text color={C.amber}>Hold · {card.hold}</Text>
        </Box>
      ) : null}

      {message ? (
        <Box marginTop={1}>
          <Text color={message.startsWith("Opened") ? C.green : C.red}>{message}</Text>
        </Box>
      ) : null}
    </Frame>
  );
}

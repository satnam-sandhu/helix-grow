import { Box, Text, useInput } from "ink";
import { useState } from "react";

import { C, statusOf } from "../theme.js";
import { playSound } from "../sound.js";
import { Banner } from "../components/Logo.js";
import { Pill } from "../components/Pill.js";
import { KeyHints } from "../components/KeyHints.js";
import type { Experiment } from "../context.js";

type BranchInputProps = {
  card: Experiment;
  settings: { sound: boolean; animations: boolean };
  onBack: () => void;
  onSubmit: (branch: string) => void;
};

export function BranchInput({ card, settings, onBack, onSubmit }: BranchInputProps) {
  const defaultBranch = `helix/experiment-${card.code.toLowerCase()}`;
  const [branch, setBranch] = useState(defaultBranch);
  const [message, setMessage] = useState<string | null>(null);
  const status = statusOf(card.status);

  useInput((input, key) => {
    if (key.escape) {
      onBack();
      return;
    }
    if (key.return) {
      const value = branch.trim();
      if (!value) {
        setMessage("A branch name is required.");
        return;
      }
      if (/\s/.test(value)) {
        setMessage("A branch name cannot contain spaces.");
        return;
      }
      playSound("select", settings.sound);
      onSubmit(value);
      return;
    }
    if (key.backspace || key.delete) {
      setBranch((value) => value.slice(0, -1));
      return;
    }
    if (input && !key.ctrl && !key.meta && /^[\w./-]+$/.test(input)) {
      setBranch((value) => value + input);
      playSound("tick", settings.sound);
    }
  });

  return (
    <Box flexDirection="column" paddingX={1}>
      <Banner title={`experiments › ${card.code} › implement`} />
      <Box marginTop={1} flexDirection="column">
        <Box gap={1}>
          <Pill label={card.bucket} color={C.violet} />
          <Pill label={status.label} color={status.color} />
        </Box>
        <Text bold color={C.text}>{card.title}</Text>
        <Text color={C.dim}>
          OpenCode will edit this repository, then the CLI commits every change on the branch.
        </Text>
      </Box>

      <Box
        marginTop={1}
        flexDirection="column"
        borderStyle="round"
        borderColor={C.cyan}
        paddingX={1}
      >
        <Text color={C.muted}>branch</Text>
        <Text color={C.text}>
          {branch}
          <Text color={C.cyan}>▌</Text>
        </Text>
        <Text color={C.dim}>
          default {defaultBranch} · Enter to start · Esc to cancel
        </Text>
      </Box>

      {card.status !== "ready" ? (
        <Box marginTop={1}>
          <Text color={C.amber}>
            This card is {card.status}. The CLI will refuse it until it is ready.
          </Text>
        </Box>
      ) : null}

      {message ? (
        <Box marginTop={1}>
          <Text color={C.red}>{message}</Text>
        </Box>
      ) : null}

      <Box marginTop={1}>
        <KeyHints hints="type branch  ⌫ delete  ⏎ start  esc cancel" />
      </Box>
    </Box>
  );
}

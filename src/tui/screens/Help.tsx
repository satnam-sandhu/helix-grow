import { Box, Text, useInput } from "ink";

import { C } from "../theme.js";
import { Banner } from "../components/Logo.js";
import { Frame } from "../components/Frame.js";
import { KeyHints } from "../components/KeyHints.js";
import { useTerminalSize } from "../hooks.js";

export function Help({ onBack }: { onBack: () => void }) {
  const { columns, rows } = useTerminalSize();
  useInput((input, key) => {
    if (key.escape || input === "q" || key.return) onBack();
  });

  return (
    <Frame rows={rows} footer={<KeyHints hints="esc back" />}>
      <Banner title="help" />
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
          <Text bold color={C.cyan}>keys</Text>
          <Row keys="↑ ↓ / j k" label="move through a list" />
          <Row keys="⏎" label="open the selected item" />
          <Row keys="esc" label="go back one screen" />
          <Row keys="i" label="implement the selected experiment" />
          <Row keys="o" label="open a linked pull request" />
          <Row keys="f" label="cycle the experiment filter" />
          <Row keys="r" label="refresh the current screen" />
          <Row keys="?" label="open this help" />
          <Row keys="q" label="quit from home or go back" />
          <Row keys="ctrl+c" label="quit from anywhere" />
        </Box>
        <Box
          flexDirection="column"
          flexGrow={1}
          borderStyle="round"
          borderColor={C.border}
          paddingX={1}
        >
          <Text bold color={C.cyan}>commands</Text>
          <Row keys="Experiments" label="list cards, open one, implement it" />
          <Row keys="Instrument" label="plan, install the SDK, add track calls" />
          <Row keys="Doctor" label="session, Cauldron ingest, OpenCode, Rhumb" />
          <Row keys="Project" label="link this repository to another project" />
          <Row keys="Sync" label="push journeys and funnels to Helix" />
          <Row keys="Settings" label="sound and animation" />
        </Box>
      </Box>
    </Frame>
  );
}

function Row({ keys, label }: { keys: string; label: string }) {
  return (
    <Box flexDirection="row">
      <Box width={16}>
        <Text color={C.text}>{keys}</Text>
      </Box>
      <Text color={C.dim}>{label}</Text>
    </Box>
  );
}

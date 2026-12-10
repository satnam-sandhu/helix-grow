import { Box, Text } from "ink";

import { C, SPINNER } from "../theme.js";
import { useTerminalSize, useTick } from "../hooks.js";
import { Logo } from "../components/Logo.js";
import { Frame } from "../components/Frame.js";

export function Splash({ settings }: { settings: { sound: boolean; animations: boolean } }) {
  const { columns, rows } = useTerminalSize();
  const tick = useTick(80, settings.animations);
  return (
    <Frame
      rows={rows}
      footer={<Text dimColor>helix grow · ctrl+c to quit</Text>}
    >
      <Logo tick={tick} animations={settings.animations} width={columns} />
      <Box marginTop={1}>
        <Text color={C.cyan}>{SPINNER[tick % SPINNER.length]} </Text>
        <Text color={C.muted}>connecting to Helix</Text>
        <Text color={C.dim}> · reading project context</Text>
      </Box>
      <Box flexGrow={1} />
      <Text color={C.dim}>The interactive shell is starting.</Text>
    </Frame>
  );
}

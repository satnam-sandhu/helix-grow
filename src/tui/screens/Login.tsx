import { Box, Text, useInput } from "ink";

import { C } from "../theme.js";
import { useTerminalSize, useTick } from "../hooks.js";
import { playSound } from "../sound.js";
import { Logo } from "../components/Logo.js";
import { KeyHints } from "../components/KeyHints.js";

type LoginProps = {
  error?: string;
  settings: { sound: boolean; animations: boolean };
  onLogin: () => void;
  onRetry: () => void;
  onQuit: () => void;
};

export function Login({ error, settings, onLogin, onRetry, onQuit }: LoginProps) {
  const { columns } = useTerminalSize();
  const tick = useTick(90, settings.animations);

  useInput((input, key) => {
    if (key.return) {
      playSound("select", settings.sound);
      onLogin();
      return;
    }
    if (input === "r") {
      onRetry();
      return;
    }
    if (input === "q" || (key.ctrl && input === "c")) {
      onQuit();
    }
  });

  return (
    <Box flexDirection="column" paddingX={1}>
      <Logo tick={tick} animations={settings.animations} width={columns} />
      <Box marginTop={1} flexDirection="column" borderStyle="round" borderColor={C.cyan} paddingX={1}>
        <Text bold color={C.text}>Sign in to Helix</Text>
        <Text color={C.dim}>
          The CLI uses the same account as the dashboard. A browser opens, you approve Grow,
          and the terminal continues.
        </Text>
        {error ? (
          <Box marginTop={1} flexDirection="column">
            <Text color={C.amber}>Last attempt</Text>
            <Text color={C.red}>{error}</Text>
          </Box>
        ) : null}
        <Box marginTop={1}>
          <Text color={C.cyan}>⏎ </Text>
          <Text color={C.text}>open the browser</Text>
          <Text color={C.dim}> · r retry context · q quit</Text>
        </Box>
      </Box>
      <Box marginTop={1}>
        <KeyHints hints="⏎ sign in  r retry  q quit" />
      </Box>
    </Box>
  );
}

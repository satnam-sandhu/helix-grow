import { Box, Text, useInput } from "ink";

import { C } from "../theme.js";
import { useTerminalSize, useTick } from "../hooks.js";
import { playSound } from "../sound.js";
import { Logo } from "../components/Logo.js";
import { Frame } from "../components/Frame.js";
import { KeyHints } from "../components/KeyHints.js";

type LoginProps = {
  error?: string;
  settings: { sound: boolean; animations: boolean };
  onLogin: () => void;
  onRetry: () => void;
  onQuit: () => void;
};

export function Login({ error, settings, onLogin, onRetry, onQuit }: LoginProps) {
  const { columns, rows } = useTerminalSize();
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
    <Frame rows={rows} footer={<KeyHints hints="⏎ sign in  r retry  q quit" />}>
      <Logo tick={tick} animations={settings.animations} width={columns} />
      <Box flexGrow={1} justifyContent="center" flexDirection="column">
        <Box
          marginTop={1}
          flexDirection="column"
          borderStyle="round"
          borderColor={C.cyan}
          paddingX={1}
        >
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
      </Box>
    </Frame>
  );
}

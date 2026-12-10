import { Box, Text, useInput } from "ink";

import { configPath } from "../../config.js";
import { C } from "../theme.js";
import { playSound } from "../sound.js";
import { Banner } from "../components/Logo.js";
import { Frame } from "../components/Frame.js";
import { Pill } from "../components/Pill.js";
import { KeyHints } from "../components/KeyHints.js";
import type { GrowConfig } from "../../config.js";
import { useTerminalSize } from "../hooks.js";

type SettingsProps = {
  settings: { sound: boolean; animations: boolean };
  config: GrowConfig;
  repo: string;
  projectName?: string;
  onBack: () => void;
  onChange: (next: { sound: boolean; animations: boolean }) => void;
};

export function Settings({
  settings,
  config,
  repo,
  projectName,
  onBack,
  onChange,
}: SettingsProps) {
  const { rows } = useTerminalSize();
  useInput((input, key) => {
    if (key.escape || input === "q") {
      onBack();
      return;
    }
    if (input === "s") {
      const next = { ...settings, sound: !settings.sound };
      onChange(next);
      if (next.sound) playSound("success", true);
      return;
    }
    if (input === "a") {
      onChange({ ...settings, animations: !settings.animations });
      playSound("tick", settings.sound);
    }
  });

  return (
    <Frame rows={rows} footer={<KeyHints hints="s sound  a animations  esc back" />}>
      <Banner title="settings" />
      <Text color={C.dim}>Stored in {configPath()}</Text>

      <Box marginTop={1} flexDirection="column">
        <SettingRow
          keyName="s"
          label="Sound effects"
          value={settings.sound ? "on" : "off"}
          detail="Ticks, chimes, and a fanfare. Off by default."
          on={settings.sound}
        />
        <SettingRow
          keyName="a"
          label="Animations"
          value={settings.animations ? "on" : "off"}
          detail="Logo shimmer, spinner, and the success sparkle."
          on={settings.animations}
        />
      </Box>

      <Box
        marginTop={1}
        flexGrow={1}
        flexDirection="column"
        borderStyle="round"
        borderColor={C.border}
        paddingX={1}
      >
        <Text color={C.muted}>context</Text>
        <Text color={C.text}>API {config.apiUrl}</Text>
        <Text color={C.text}>Project {projectName ?? "not selected"}</Text>
        <Text color={C.dim}>Repo {repo}</Text>
        <Box flexGrow={1} />
        <Text color={C.dim}>
          The TUI stores only sound and animation here. Tokens stay in the same file.
        </Text>
      </Box>
    </Frame>
  );
}

function SettingRow({
  keyName,
  label,
  value,
  detail,
  on,
}: {
  keyName: string;
  label: string;
  value: string;
  detail: string;
  on: boolean;
}) {
  return (
    <Box flexDirection="row" marginBottom={1}>
      <Box width={3}>
        <Text color={C.cyan}>[{keyName}]</Text>
      </Box>
      <Box width={20}>
        <Text color={C.text}>{label}</Text>
      </Box>
      <Box width={8}>
        <Pill label={value} color={on ? C.green : C.dim} />
      </Box>
      <Text color={C.dim}>{detail}</Text>
    </Box>
  );
}

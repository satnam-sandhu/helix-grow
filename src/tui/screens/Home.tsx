import { Box, Text, useInput } from "ink";
import { useMemo, useState } from "react";

import { C } from "../theme.js";
import { useTerminalSize, useTick } from "../hooks.js";
import { playSound } from "../sound.js";
import { Banner, Logo } from "../components/Logo.js";
import { KeyHints } from "../components/KeyHints.js";
import { Menu, type MenuItem } from "../components/Menu.js";
import type { TuiContext } from "../context.js";
import { displayPath } from "../util.js";

type HomeProps = {
  context: TuiContext;
  settings: { sound: boolean; animations: boolean };
  onExperiments: () => void;
  onInstrument: () => void;
  onDoctor: () => void;
  onProjects: () => void;
  onSync: () => void;
  onSettings: () => void;
  onHelp: () => void;
  onRefresh: () => void;
  onQuit: () => void;
};

export function Home({
  context,
  settings,
  onExperiments,
  onInstrument,
  onDoctor,
  onProjects,
  onSync,
  onSettings,
  onHelp,
  onRefresh,
  onQuit,
}: HomeProps) {
  const { columns } = useTerminalSize();
  const tick = useTick(90, settings.animations);
  const [selected, setSelected] = useState(0);
  const implemented = context.experiments.filter(
    (card) => card.implementation?.status === "implemented" || card.implementation?.status === "pr_open" || card.implementation?.status === "merged",
  ).length;
  const live = context.experiments.filter((card) => card.status === "live").length;
  const ready = context.experiments.filter((card) => card.status === "ready").length;
  const items: MenuItem[] = useMemo(
    () => [
      {
        id: "experiments",
        label: "Experiments",
        hint: `${context.experiments.length} cards · ${implemented} shipped`,
        icon: "◈",
      },
      {
        id: "instrument",
        label: "Instrument",
        hint: context.project ? "plan, SDK, track calls" : "select a project first",
        icon: "⌁",
        disabled: !context.project,
      },
      {
        id: "doctor",
        label: "Doctor",
        hint: "session, ingest, tools",
        icon: "✚",
      },
      {
        id: "projects",
        label: "Project",
        hint: context.project?.name ?? "not selected",
        icon: "◇",
      },
      {
        id: "sync",
        label: "Sync",
        hint: "journeys + funnels",
        icon: "↻",
      },
      {
        id: "settings",
        label: "Settings",
        hint: `sound ${settings.sound ? "on" : "off"} · motion ${settings.animations ? "on" : "off"}`,
        icon: "⚙",
      },
      {
        id: "quit",
        label: "Quit",
        hint: "leave the TUI",
        icon: "⏻",
      },
    ],
    [context, implemented, settings],
  );

  const move = (delta: number) => {
    setSelected((current) => {
      const next = (current + delta + items.length) % items.length;
      if (next !== current) playSound("tick", settings.sound);
      return next;
    });
  };

  useInput((input, key) => {
    if (key.upArrow || input === "k") {
      move(-1);
      return;
    }
    if (key.downArrow || input === "j") {
      move(1);
      return;
    }
    if (key.return) {
      playSound("select", settings.sound);
      const item = items[selected];
      if (item.disabled) {
        onProjects();
        return;
      }
      switch (item.id) {
        case "experiments":
          onExperiments();
          break;
        case "instrument":
          onInstrument();
          break;
        case "doctor":
          onDoctor();
          break;
        case "projects":
          onProjects();
          break;
        case "sync":
          onSync();
          break;
        case "settings":
          onSettings();
          break;
        case "quit":
          onQuit();
          break;
      }
      return;
    }
    if (input === "?") {
      onHelp();
      return;
    }
    if (input === "r") {
      onRefresh();
      return;
    }
    if (input === "q") {
      onQuit();
    }
  });

  return (
    <Box flexDirection="column" paddingX={1}>
      <Logo tick={tick} animations={settings.animations} width={columns} />
      <Box flexDirection="row" marginBottom={1}>
        <Text color={C.cyan}>◆ </Text>
        <Text color={C.text}>{context.project?.name ?? "no project"}</Text>
        <Text color={C.dim}> · </Text>
        <Text color={C.muted}>{context.branch ?? "no git branch"}</Text>
        <Text color={C.dim}> · </Text>
        <Text color={C.dim}>{context.user?.email ?? "signed out"}</Text>
      </Box>

      <Box flexDirection={columns >= 92 ? "row" : "column"} gap={2}>
        <Box flexDirection="column" flexGrow={1}>
          <Banner title="home" />
          <Box marginTop={1}>
            <Menu items={items} selected={selected} width={columns} />
          </Box>
        </Box>

        {columns >= 92 ? (
          <Box
            flexDirection="column"
            width={38}
            borderStyle="round"
            borderColor={C.border}
            paddingX={1}
            paddingY={0}
          >
            <Text bold color={C.cyan}>This repo</Text>
            <Text color={C.text}>{context.project?.name ?? "No project linked"}</Text>
            <Text color={C.dim}>{displayPath(context.repo, 34)}</Text>
            <Box marginTop={1} flexDirection="column">
              <Text color={C.muted}>cards</Text>
              <Text>
                <Text color={C.green}>{ready} ready</Text>
                <Text color={C.dim}> · </Text>
                <Text color={C.amber}>{context.experiments.length - ready - live} waiting</Text>
                <Text color={C.dim}> · </Text>
                <Text color={C.violet}>{live} live</Text>
              </Text>
              <Text>
                <Text color={C.blue}>{implemented} shipped</Text>
                <Text color={C.dim}> from this CLI</Text>
              </Text>
            </Box>
            <Box marginTop={1} flexDirection="column">
              <Text color={C.muted}>next</Text>
              <Text color={C.text}>
                {context.experiments.length === 0
                  ? "Instrument the repo, then suggest experiments."
                  : ready > 0
                    ? "A ready card can ship today."
                    : "Cards are waiting for a bigger sample."}
              </Text>
            </Box>
          </Box>
        ) : null}
      </Box>

      <Box marginTop={1}>
        <KeyHints hints="↑↓ move  ⏎ open  ? help  r refresh  q quit" />
      </Box>
    </Box>
  );
}

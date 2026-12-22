import { Box, Text, useInput } from "ink";
import { useMemo, useState } from "react";

import { C } from "../theme.js";
import { useTerminalSize, useTick } from "../hooks.js";
import { playSound } from "../sound.js";
import { Banner, Logo } from "../components/Logo.js";
import { KeyHints } from "../components/KeyHints.js";
import { Menu, type MenuItem } from "../components/Menu.js";
import { Frame } from "../components/Frame.js";
import type { TuiContext } from "../context.js";
import { displayPath } from "../util.js";

const DETAILS: Record<
  string,
  { title: string; body: string; bullets: string[]; tip: string }
> = {
  experiments: {
    title: "Experiments",
    body: "Review the cards the suggestion agent stored, then ship a ready one.",
    bullets: [
      "Filter by status with f",
      "Open a card for control, variant, and metric",
      "Implement a ready card on a branch",
    ],
    tip: "The CLI refuses thin, blocked, and live cards.",
  },
  instrument: {
    title: "Instrument",
    body: "Plan the journeys, save funnels, install the Cauldron SDK, and add track calls.",
    bullets: [
      "Rhumb maps the routes in this repo",
      "OpenCode drafts the plan, then edits the code",
      "Checkpoints let a later run resume",
    ],
    tip: "Pick the project, repository, and migration choice, then grow init runs.",
  },
  doctor: {
    title: "Doctor",
    body: "Check the session, project, Cauldron ingest, OpenCode, and Rhumb.",
    bullets: ["Run it after login", "Run it after init", "Run it when events look wrong"],
    tip: "The checks read live state; nothing is changed.",
  },
  projects: {
    title: "Project",
    body: "Link this repository to another Helix project.",
    bullets: [
      "Projects come from your organizations",
      "The selected project scopes the cards",
      "Product DNA must be complete before init",
    ],
    tip: "grow project use is the same command without the TUI.",
  },
  sync: {
    title: "Sync",
    body: "Re-push the saved journey map and funnels without running OpenCode.",
    bullets: ["Reads .helix state in this repo", "No model calls", "Useful after editing the plan"],
    tip: "Sync is safe to run as often as you like.",
  },
  settings: {
    title: "Settings",
    body: "Sound and animation for this shell.",
    bullets: ["Sound is off by default", "Tiny WAVs played by the system", "Stored in ~/.helix/grow.json"],
    tip: "Tokens live in the same file; only tui changes here.",
  },
  quit: {
    title: "Quit",
    body: "Leave the interactive shell.",
    bullets: ["Ctrl+C works anywhere", "Your session stays logged in"],
    tip: "Run grow again to reopen the TUI.",
  },
};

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
  const { columns, rows } = useTerminalSize();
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

  const selectedItem = items[selected];
  const detail = DETAILS[selectedItem.id];

  return (
    <Frame
      rows={rows}
      footer={<KeyHints hints="↑↓ move  ⏎ open  ? help  r refresh  q quit" />}
    >
      <Logo tick={tick} animations={settings.animations} width={columns} />
      <Box flexDirection="row" marginBottom={1}>
        <Text color={C.cyan}>◆ </Text>
        <Text color={C.text}>{context.project?.name ?? "no project"}</Text>
        <Text color={C.dim}> · </Text>
        <Text color={C.muted}>{context.branch ?? "no git branch"}</Text>
        <Text color={C.dim}> · </Text>
        <Text color={C.dim}>{context.user?.email ?? "signed out"}</Text>
      </Box>

      <Box flexDirection={columns >= 92 ? "row" : "column"} gap={2} flexGrow={1}>
        <Box
          flexDirection="column"
          flexGrow={columns >= 150 ? 0 : 1}
          width={columns >= 150 ? 58 : undefined}
          borderStyle="round"
          borderColor={C.border}
          paddingX={1}
        >
          <Banner title="home" />
          <Box marginTop={1} flexGrow={1}>
            <Menu
              items={items}
              selected={selected}
              width={columns >= 150 ? 58 : columns}
            />
          </Box>
          <Text color={C.dim}>Pick a command, or press ? for the key map.</Text>
        </Box>

        {columns >= 150 && detail ? (
          <Box
            flexDirection="column"
            flexGrow={1}
            borderStyle="round"
            borderColor={C.border}
            paddingX={1}
          >
            <Text bold color={C.cyan}>{detail.title}</Text>
            <Text color={C.muted}>{detail.body}</Text>
            <Box marginTop={1} flexDirection="column">
              <Text color={C.muted}>what it does</Text>
              {detail.bullets.map((bullet) => (
                <Text key={bullet} color={C.text}>
                  • {bullet}
                </Text>
              ))}
            </Box>
            <Box flexGrow={1} />
            <Text color={C.dim}>{detail.tip}</Text>
          </Box>
        ) : null}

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
            <Box flexGrow={1} />
            <Text color={C.dim}>
              {settings.sound ? "sound on" : "sound off"} · {settings.animations ? "motion on" : "motion off"}
            </Text>
          </Box>
        ) : null}
      </Box>
    </Frame>
  );
}

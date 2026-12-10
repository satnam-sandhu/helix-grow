import { Box, Text, useInput } from "ink";
import { useMemo, useState } from "react";

import { C, implementationOf, statusOf } from "../theme.js";
import { useTerminalSize } from "../hooks.js";
import { playSound } from "../sound.js";
import { Banner } from "../components/Logo.js";
import { Frame } from "../components/Frame.js";
import { Chip, Pill } from "../components/Pill.js";
import { KeyHints } from "../components/KeyHints.js";
import type { Experiment, TuiContext } from "../context.js";
import { truncate } from "../util.js";

type Filter = "all" | "ready" | "thin" | "blocked" | "live" | "implemented";

const FILTERS: { id: Filter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "ready", label: "Ready" },
  { id: "thin", label: "Needs people" },
  { id: "blocked", label: "Blocked" },
  { id: "live", label: "Live" },
  { id: "implemented", label: "Shipped" },
];

type ExperimentsProps = {
  context: TuiContext;
  settings: { sound: boolean; animations: boolean };
  onBack: () => void;
  onOpen: (code: string) => void;
  onImplement: (code: string) => void;
  onRefresh: () => void | Promise<void>;
};

export function Experiments({
  context,
  settings,
  onBack,
  onOpen,
  onImplement,
  onRefresh,
}: ExperimentsProps) {
  const { columns, rows } = useTerminalSize();
  const [filter, setFilter] = useState<Filter>("all");
  const [selected, setSelected] = useState(0);
  const [message, setMessage] = useState<string | null>(null);

  const counts = useMemo(() => {
    const result: Record<Filter, number> = {
      all: context.experiments.length,
      ready: 0,
      thin: 0,
      blocked: 0,
      live: 0,
      implemented: 0,
    };
    for (const card of context.experiments) {
      if (card.status in result) result[card.status as Filter] += 1;
      if (isShipped(card)) result.implemented += 1;
    }
    return result;
  }, [context.experiments]);

  const cards = useMemo(() => {
    if (filter === "all") return context.experiments;
    if (filter === "implemented") return context.experiments.filter(isShipped);
    return context.experiments.filter((card) => card.status === filter);
  }, [context.experiments, filter]);

  const current = cards[Math.min(selected, Math.max(0, cards.length - 1))] ?? null;

  useInput((input, key) => {
    if (key.escape) {
      onBack();
      return;
    }
    if (input === "q") {
      onBack();
      return;
    }
    if (input === "r") {
      setMessage("Refreshing…");
      void Promise.resolve(onRefresh()).then(() => setMessage(null));
      return;
    }
    if (input === "f") {
      const index = FILTERS.findIndex((item) => item.id === filter);
      const next = FILTERS[(index + 1) % FILTERS.length];
      setFilter(next.id);
      setSelected(0);
      setMessage(null);
      playSound("tick", settings.sound);
      return;
    }
    if (key.upArrow || input === "k") {
      if (cards.length === 0) return;
      setSelected((value) => {
        const next = (value - 1 + cards.length) % cards.length;
        if (next !== value) playSound("tick", settings.sound);
        return next;
      });
      return;
    }
    if (key.downArrow || input === "j") {
      if (cards.length === 0) return;
      setSelected((value) => {
        const next = (value + 1) % cards.length;
        if (next !== value) playSound("tick", settings.sound);
        return next;
      });
      return;
    }
    if (key.return && current) {
      playSound("select", settings.sound);
      onOpen(current.code);
      return;
    }
    if (input === "i" && current) {
      if (current.status !== "ready") {
        playSound("error", settings.sound);
        setMessage(`${current.code} is ${current.status}. Implement needs a ready card.`);
        return;
      }
      playSound("select", settings.sound);
      onImplement(current.code);
    }
  });

  return (
    <Frame
      rows={rows}
      footer={<KeyHints hints="↑↓ move  ⏎ open  i implement  f filter  r refresh  esc back" />}
    >
      <Banner title="experiments" />
      <Text color={C.dim}>
        {context.project?.name ?? "no project"} · {context.experiments.length} cards stored
      </Text>

      <Box marginTop={1} gap={1}>
        {FILTERS.map((item) => (
          <Chip
            key={item.id}
            label={`${item.label} ${counts[item.id]}`}
            color={item.id === filter ? C.cyan : C.dim}
            active={item.id === filter}
          />
        ))}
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
          {cards.length === 0 ? (
            <Box
              borderStyle="round"
              borderColor={C.border}
              paddingX={1}
              flexDirection="column"
            >
              <Text color={C.text}>Nothing in this filter.</Text>
              <Text color={C.dim}>
                {filter === "implemented"
                  ? "Implement a ready card and it will appear here."
                  : "Run the suggestion agent in Helix, then press r."}
              </Text>
            </Box>
          ) : (
            cards.map((card, index) => {
              const active = index === selected;
              const status = statusOf(card.status);
              const impl = card.implementation ? implementationOf(card.implementation.status) : null;
              return (
                <Box key={card.code} flexDirection="row">
                  <Text color={active ? C.cyan : C.dim}>{active ? "▸ " : "  "}</Text>
                  <Box width={5}>
                    <Text color={active ? C.text : C.muted} bold={active}>
                      {card.code}
                    </Text>
                  </Box>
                  <Box width={13}>
                    <Pill label={status.label} color={status.color} />
                  </Box>
                  <Box flexGrow={1}>
                    <Text color={active ? C.text : C.muted} bold={active}>
                      {truncate(card.title, columns >= 100 ? 54 : Math.max(20, columns - 28))}
                    </Text>
                  </Box>
                  {impl ? (
                    <Box width={14}>
                      <Text color={impl.color}>⌁ {impl.label}</Text>
                    </Box>
                  ) : null}
                </Box>
              );
            })
          )}
        </Box>

        {columns >= 100 && current ? <Preview card={current} /> : null}
      </Box>

      {message ? (
        <Box marginTop={1}>
          <Text color={message.startsWith("Refreshing") ? C.amber : C.red}>{message}</Text>
        </Box>
      ) : null}
    </Frame>
  );
}

function isShipped(card: Experiment): boolean {
  const status = card.implementation?.status;
  return status === "implemented" || status === "pr_open" || status === "merged";
}

function Preview({ card }: { card: Experiment }) {
  const status = statusOf(card.status);
  const impl = card.implementation ? implementationOf(card.implementation.status) : null;
  return (
    <Box
      flexDirection="column"
      width={40}
      borderStyle="round"
      borderColor={C.border}
      paddingX={1}
    >
      <Text bold color={C.cyan}>
        {card.code} · {card.bucket}
      </Text>
      <Text color={C.text}>{card.title}</Text>
      <Box marginTop={1} flexDirection="column">
        <Text color={C.muted}>status</Text>
        <Pill label={status.label} color={status.color} />
        {impl ? <Text color={impl.color}>⌁ {impl.label}</Text> : null}
      </Box>
      <Box marginTop={1} flexDirection="column">
        <Text color={C.muted}>control</Text>
        <Text color={C.text}>{truncate(card.control, 36)}</Text>
        <Text color={C.muted}>variant</Text>
        <Text color={C.text}>{truncate(card.variant, 36)}</Text>
      </Box>
      <Box marginTop={1} flexDirection="column">
        <Text color={C.muted}>metric</Text>
        <Text color={C.text}>{truncate(card.metric, 36)}</Text>
      </Box>
      {card.hold ? (
        <Box marginTop={1}>
          <Text color={C.amber}>{truncate(card.hold, 36)}</Text>
        </Box>
      ) : null}
    </Box>
  );
}

import { Box, Text, useInput } from "ink";
import { useMemo, useState } from "react";

import { C } from "../theme.js";
import { playSound } from "../sound.js";
import { Banner } from "../components/Logo.js";
import { Frame } from "../components/Frame.js";
import { KeyHints } from "../components/KeyHints.js";
import { flattenProjects, type TuiContext } from "../context.js";
import { useTerminalSize } from "../hooks.js";
import { truncate } from "../util.js";

type ProjectsProps = {
  context: TuiContext;
  settings: { sound: boolean; animations: boolean };
  onBack: () => void;
  onSelect: (projectId: string) => Promise<boolean>;
};

export function Projects({ context, settings, onBack, onSelect }: ProjectsProps) {
  const rows = useMemo(() => flattenProjects(context.orgs), [context.orgs]);
  const { rows: terminalRows } = useTerminalSize();
  const [selected, setSelected] = useState(() => {
    const index = rows.findIndex((row) => row.project.id === context.project?.id);
    return index >= 0 ? index : 0;
  });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useInput((input, key) => {
    if (busy) return;
    if (key.escape || input === "q") {
      onBack();
      return;
    }
    if (key.upArrow || input === "k") {
      if (rows.length === 0) return;
      setSelected((value) => {
        const next = (value - 1 + rows.length) % rows.length;
        if (next !== value) playSound("tick", settings.sound);
        return next;
      });
      return;
    }
    if (key.downArrow || input === "j") {
      if (rows.length === 0) return;
      setSelected((value) => {
        const next = (value + 1) % rows.length;
        if (next !== value) playSound("tick", settings.sound);
        return next;
      });
      return;
    }
    if (key.return && rows[selected]) {
      playSound("select", settings.sound);
      setBusy(true);
      setMessage("Linking the project…");
      void onSelect(rows[selected].project.id).then((ok) => {
        setBusy(false);
        if (ok) {
          setMessage("Project linked.");
        } else {
          setMessage("Could not link that project.");
        }
      });
    }
  });

  return (
    <Frame
      rows={terminalRows}
      footer={<KeyHints hints="↑↓ move  ⏎ link project  esc back" />}
    >
      <Banner title="project" />
      <Text color={C.dim}>Choose the Helix project this repository instruments.</Text>

      <Box
        marginTop={1}
        flexGrow={1}
        flexDirection="column"
        borderStyle="round"
        borderColor={C.border}
        paddingX={1}
      >
        {rows.length === 0 ? (
          <Box borderStyle="round" borderColor={C.border} paddingX={1}>
            <Text color={C.text}>No projects yet. Finish Product DNA in Helix first.</Text>
          </Box>
        ) : (
          rows.map((row, index) => {
            const active = index === selected;
            const current = row.project.id === context.project?.id;
            return (
              <Box key={row.project.id} flexDirection="row">
                <Text color={active ? C.cyan : C.dim}>{active ? "▸ " : "  "}</Text>
                <Box width={22}>
                  <Text color={active ? C.text : C.muted} bold={active}>
                    {truncate(row.project.name, 21)}
                  </Text>
                </Box>
                <Box width={20}>
                  <Text color={C.dim}>{truncate(row.org.name, 19)}</Text>
                </Box>
                <Box width={9}>
                  <Text color={C.dim}>{row.org.planTier ?? "free"}</Text>
                </Box>
                {current ? <Text color={C.green}>current</Text> : null}
              </Box>
            );
          })
        )}
      </Box>

      {message ? (
        <Box marginTop={1}>
          <Text color={busy ? C.amber : message === "Project linked." ? C.green : C.red}>
            {message}
          </Text>
        </Box>
      ) : null}
    </Frame>
  );
}

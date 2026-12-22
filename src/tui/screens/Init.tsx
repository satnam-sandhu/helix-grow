import fs from "node:fs";
import path from "node:path";
import { Box, Text, useInput } from "ink";
import { useMemo, useState } from "react";

import {
  detectInstrumentation,
  type InstrumentationDetection,
} from "../../instrumentation.js";
import { C } from "../theme.js";
import { playSound } from "../sound.js";
import { Banner } from "../components/Logo.js";
import { Frame } from "../components/Frame.js";
import { Pill } from "../components/Pill.js";
import { KeyHints } from "../components/KeyHints.js";
import { flattenProjects, type Project, type TuiContext } from "../context.js";
import { useTerminalSize } from "../hooks.js";
import { truncate } from "../util.js";

type Stage = "project" | "repo" | "migrate";
type MigrationChoice = "migrate" | "keep";

type InitProps = {
  context: TuiContext;
  settings: { sound: boolean; animations: boolean };
  onBack: () => void;
  onStart: (args: string[]) => void;
};

const MIGRATION_CHOICES: {
  id: MigrationChoice;
  label: string;
  hint: string;
}[] = [
  {
    id: "migrate",
    label: "Migrate to Helix Cauldron",
    hint: "plan the migration, replace old calls, fill gaps",
  },
  {
    id: "keep",
    label: "Keep existing instrumentation",
    hint: "save funnels only; no source files change",
  },
];

/**
 * Interactive init wizard: pick a Product DNA project, confirm the repository
 * path, and choose how to handle rival instrumentation before the run starts.
 */
export function Init({ context, settings, onBack, onStart }: InitProps) {
  const ready = useMemo(
    () =>
      flattenProjects(context.orgs).filter(
        (row) => row.project.productDnaComplete === true,
      ),
    [context.orgs],
  );
  const { rows } = useTerminalSize();
  const [stage, setStage] = useState<Stage>("project");
  const [projectIndex, setProjectIndex] = useState(() => {
    const index = ready.findIndex((row) => row.project.id === context.project?.id);
    return index >= 0 ? index : 0;
  });
  const [repo, setRepo] = useState(context.repo);
  const [detection, setDetection] = useState<InstrumentationDetection | null>(null);
  const [migrationIndex, setMigrationIndex] = useState(0);
  const [message, setMessage] = useState<string | null>(null);

  const selected = ready[projectIndex];

  const start = (dir: string, choice: MigrationChoice | null) => {
    if (!selected) return;
    const args = [
      "init",
      "--yes",
      "--install-dir",
      dir,
      "--project",
      selected.project.id,
    ];
    if (choice === "keep") args.push("--keep-existing");
    playSound("select", settings.sound);
    onStart(args);
  };

  const chooseProject = () => {
    setMessage(null);
    if (!selected) {
      setMessage("No project has Product DNA complete. Finish Product DNA in Helix first.");
      return;
    }
    playSound("select", settings.sound);
    setStage("repo");
  };

  const confirmRepo = () => {
    const trimmed = repo.trim();
    if (!trimmed) {
      setMessage("Give me the path to the repository, or run grow init from inside it.");
      return;
    }
    const resolved = path.resolve(trimmed);
    let isDirectory = false;
    try {
      isDirectory = fs.statSync(resolved).isDirectory();
    } catch {
      isDirectory = false;
    }
    if (!isDirectory) {
      setMessage(`${resolved} is not a directory.`);
      return;
    }
    const found = detectInstrumentation(resolved);
    setRepo(resolved);
    setMessage(null);
    if (found.providers.length > 0) {
      setDetection(found);
      setMigrationIndex(0);
      setStage("migrate");
      return;
    }
    start(resolved, null);
  };

  const confirmMigration = () => {
    const choice = MIGRATION_CHOICES[migrationIndex]?.id ?? "migrate";
    start(repo, choice);
  };

  useInput((input, key) => {
    if (key.escape) {
      if (stage === "project") onBack();
      else if (stage === "repo") setStage("project");
      else setStage("repo");
      setMessage(null);
      return;
    }

    if (stage === "project") {
      if (key.upArrow || input === "k") {
        if (ready.length === 0) return;
        setProjectIndex((value) => {
          const next = (value - 1 + ready.length) % ready.length;
          if (next !== value) playSound("tick", settings.sound);
          return next;
        });
        return;
      }
      if (key.downArrow || input === "j") {
        if (ready.length === 0) return;
        setProjectIndex((value) => {
          const next = (value + 1) % ready.length;
          if (next !== value) playSound("tick", settings.sound);
          return next;
        });
        return;
      }
      if (key.return) chooseProject();
      return;
    }

    if (stage === "repo") {
      if (key.return) {
        confirmRepo();
        return;
      }
      if (key.backspace || key.delete) {
        setRepo((value) => value.slice(0, -1));
        return;
      }
      if (
        input &&
        !key.ctrl &&
        !key.meta &&
        !key.tab &&
        !key.upArrow &&
        !key.downArrow &&
        !key.leftArrow &&
        !key.rightArrow
      ) {
        const printable = input.replace(/[\r\n\t]/g, "");
        if (printable) {
          setRepo((value) => value + printable);
          playSound("tick", settings.sound);
        }
      }
      return;
    }

    if (key.upArrow || input === "k") {
      setMigrationIndex((value) => {
        const next = (value - 1 + MIGRATION_CHOICES.length) % MIGRATION_CHOICES.length;
        if (next !== value) playSound("tick", settings.sound);
        return next;
      });
      return;
    }
    if (key.downArrow || input === "j") {
      setMigrationIndex((value) => {
        const next = (value + 1) % MIGRATION_CHOICES.length;
        if (next !== value) playSound("tick", settings.sound);
        return next;
      });
      return;
    }
    if (key.return) confirmMigration();
  });

  const hints =
    stage === "project"
      ? "↑↓ move  ⏎ next  esc back"
      : stage === "repo"
        ? "type path  ⌫ delete  ⏎ next  esc back"
        : "↑↓ choose  ⏎ start  esc back";

  return (
    <Frame rows={rows} footer={<KeyHints hints={hints} />}>
      <Banner title="instrument" />
      <Box marginTop={1} gap={2}>
        <StageLabel label="project" active={stage === "project"} done={stage !== "project"} />
        <StageLabel label="repository" active={stage === "repo"} done={stage === "migrate"} />
        <StageLabel
          label="migration"
          active={stage === "migrate"}
          done={false}
        />
      </Box>

      {stage === "project" ? (
        <Box
          marginTop={1}
          flexGrow={1}
          flexDirection="column"
          borderStyle="round"
          borderColor={C.cyan}
          paddingX={1}
        >
          <Text color={C.muted}>Choose the Helix project to instrument</Text>
          {ready.length === 0 ? (
            <Box marginTop={1}>
              <Text color={C.amber}>
                No project has Product DNA complete. Finish Product DNA in Helix first.
              </Text>
            </Box>
          ) : (
            <Box marginTop={1} flexDirection="column">
              {ready.map((row, index) => (
                <ProjectRow
                  key={row.project.id}
                  project={row.project}
                  orgName={row.org.name}
                  planTier={row.org.planTier}
                  active={index === projectIndex}
                  current={row.project.id === context.project?.id}
                />
              ))}
            </Box>
          )}
        </Box>
      ) : null}

      {stage === "repo" ? (
        <Box
          marginTop={1}
          flexGrow={1}
          flexDirection="column"
          borderStyle="round"
          borderColor={C.cyan}
          paddingX={1}
        >
          <Text color={C.muted}>Link {selected?.project.name ?? "project"} to this repository</Text>
          <Box marginTop={1} flexDirection="column">
            <Text color={C.text}>
              {repo}
              <Text color={C.cyan}>▌</Text>
            </Text>
            <Text color={C.dim}>
              Edit the path or press Enter to check instrumentation and continue.
            </Text>
          </Box>
        </Box>
      ) : null}

      {stage === "migrate" && detection ? (
        <Box
          marginTop={1}
          flexGrow={1}
          flexDirection="column"
          borderStyle="round"
          borderColor={C.cyan}
          paddingX={1}
        >
          <Text color={C.muted}>Existing instrumentation detected</Text>
          <Box marginTop={1} flexDirection="column">
            {detection.providers.map((provider) => (
              <Box key={provider.id} gap={1}>
                <Pill label={provider.name} color={C.amber} />
                <Text color={C.dim}>
                  {truncate(provider.evidence[0] ?? provider.kind, 52)}
                </Text>
              </Box>
            ))}
          </Box>
          <Box marginTop={1} flexDirection="column">
            {MIGRATION_CHOICES.map((choice, index) => {
              const active = index === migrationIndex;
              return (
                <Box key={choice.id} flexDirection="row">
                  <Text color={active ? C.cyan : C.dim}>{active ? "▸ " : "  "}</Text>
                  <Box width={30}>
                    <Text color={active ? C.text : C.muted} bold={active}>
                      {choice.label}
                    </Text>
                  </Box>
                  <Text color={C.dim}>{choice.hint}</Text>
                </Box>
              );
            })}
          </Box>
        </Box>
      ) : null}

      {message ? (
        <Box marginTop={1}>
          <Text color={C.red}>{message}</Text>
        </Box>
      ) : null}
    </Frame>
  );
}

function StageLabel({
  label,
  active,
  done,
}: {
  label: string;
  active: boolean;
  done: boolean;
}) {
  return (
    <Text color={active ? C.cyan : done ? C.green : C.dim} bold={active}>
      {done ? "✓ " : active ? "◆ " : "· "}
      {label}
    </Text>
  );
}

function ProjectRow({
  project,
  orgName,
  planTier,
  active,
  current,
}: {
  project: Project;
  orgName: string;
  planTier?: string;
  active: boolean;
  current: boolean;
}) {
  return (
    <Box flexDirection="row">
      <Text color={active ? C.cyan : C.dim}>{active ? "▸ " : "  "}</Text>
      <Box width={22}>
        <Text color={active ? C.text : C.muted} bold={active}>
          {truncate(project.name, 21)}
        </Text>
      </Box>
      <Box width={20}>
        <Text color={C.dim}>{truncate(orgName, 19)}</Text>
      </Box>
      <Box width={9}>
        <Text color={C.dim}>{planTier ?? "free"}</Text>
      </Box>
      {current ? <Text color={C.green}>current</Text> : null}
    </Box>
  );
}

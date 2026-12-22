import { Box, Text, render, useApp, useInput } from "ink";
import { useEffect, useState } from "react";

import { configPath, readConfig, writeConfig } from "../config.js";
import { runCommand, type CommandResult } from "./command.js";
import {
  experimentByCode,
  loadContext,
  type TuiContext,
} from "./context.js";
import { delay } from "./hooks.js";
import { Splash } from "./screens/Splash.js";
import { Login } from "./screens/Login.js";
import { Home } from "./screens/Home.js";
import { Experiments } from "./screens/Experiments.js";
import { ExperimentDetail } from "./screens/ExperimentDetail.js";
import { BranchInput } from "./screens/BranchInput.js";
import { Init } from "./screens/Init.js";
import { Projects } from "./screens/Projects.js";
import { Settings } from "./screens/Settings.js";
import { Help } from "./screens/Help.js";
import { Run } from "./screens/Run.js";
import { C } from "./theme.js";

type Screen =
  | "boot"
  | "login"
  | "home"
  | "experiments"
  | "experiment"
  | "implement"
  | "init"
  | "projects"
  | "settings"
  | "help"
  | "run";

type TuiSettings = { sound: boolean; animations: boolean };

type RunRequest = {
  title: string;
  args: string[];
  back: Screen;
};

export async function startTui(options?: {
  initialScreen?: "init";
}): Promise<number> {
  const { waitUntilExit } = render(<App initialScreen={options?.initialScreen} />, {
    exitOnCtrlC: false,
  });
  await waitUntilExit();
  return 0;
}

export function App({ initialScreen }: { initialScreen?: "init" } = {}) {
  const { exit } = useApp();
  const [context, setContext] = useState<TuiContext | null>(null);
  const [screen, setScreen] = useState<Screen>("boot");
  const [selectedCode, setSelectedCode] = useState<string | null>(null);
  const [runRequest, setRunRequest] = useState<RunRequest | null>(null);
  const [settings, setSettings] = useState<TuiSettings>({ sound: false, animations: true });
  const [bootError, setBootError] = useState<string | undefined>(undefined);

  const refreshContext = async (): Promise<TuiContext> => {
    const next = await loadContext();
    setContext(next);
    return next;
  };

  useEffect(() => {
    let active = true;
    void (async () => {
      const started = Date.now();
      try {
        const next = await loadContext();
        const wait = Math.max(0, 420 - (Date.now() - started));
        if (wait > 0) await delay(wait);
        if (!active) return;
        setContext(next);
        setSettings({
          sound: next.config.tui?.sound === true,
          animations: next.config.tui?.animations !== false,
        });
        setBootError(next.error);
        setScreen(
          !next.user
            ? "login"
            : !next.project
              ? "projects"
              : initialScreen === "init"
                ? "init"
                : "home",
        );
      } catch (err) {
        if (!active) return;
        setBootError(err instanceof Error ? err.message : String(err));
        setScreen("login");
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  useInput((input, key) => {
    if (key.ctrl && input === "c") exit();
  });

  const changeSettings = (next: TuiSettings) => {
    setSettings(next);
    try {
      const current = readConfig(configPath());
      writeConfig(configPath(), { ...current, tui: next });
    } catch {
      // The screen still reflects the in-memory setting.
    }
  };

  const startRun = (title: string, args: string[], back: Screen) => {
    setRunRequest({ title, args, back });
    setScreen("run");
  };

  const handleRunComplete = async (result: CommandResult) => {
    try {
      const next = await refreshContext();
      if (result.data?.user) {
        setRunRequest((current) =>
          current ? { ...current, back: next.project ? "home" : "projects" } : current,
        );
      } else if (result.data?.implementation) {
        setRunRequest((current) => (current ? { ...current, back: "experiment" } : current));
      }
    } catch {
      // Keep the current context if the refresh cannot reach Helix.
    }
  };

  const selectProject = async (projectId: string): Promise<boolean> => {
    const result = await runCommand(["project", "use", projectId]);
    if (result.code !== 0) return false;
    try {
      const next = await refreshContext();
      if (next.project) setScreen("home");
      return true;
    } catch {
      return false;
    }
  };

  const card = context && selectedCode ? experimentByCode(context.experiments, selectedCode) : null;

  if (!context || screen === "boot") {
    return <Splash settings={settings} />;
  }

  if (screen === "login") {
    return (
      <Login
        error={bootError ?? context.error}
        settings={settings}
        onLogin={() => startRun("Signing in", ["login"], "login")}
        onRetry={() => {
          setBootError(undefined);
          void refreshContext()
            .then((next) => {
              setBootError(next.error);
              setScreen(!next.user ? "login" : !next.project ? "projects" : "home");
            })
            .catch((err: unknown) => {
              setBootError(err instanceof Error ? err.message : String(err));
            });
        }}
        onQuit={() => exit()}
      />
    );
  }

  if (screen === "run" && runRequest) {
    return (
      <Run
        title={runRequest.title}
        args={runRequest.args}
        settings={settings}
        onBack={() => {
          setScreen(runRequest.back);
          setRunRequest(null);
        }}
        onComplete={(result) => void handleRunComplete(result)}
      />
    );
  }

  if (screen === "projects") {
    return (
      <Projects
        context={context}
        settings={settings}
        onBack={() => {
          if (context.project) setScreen("home");
          else exit();
        }}
        onSelect={selectProject}
      />
    );
  }

  if (screen === "settings") {
    return (
      <Settings
        settings={settings}
        config={context.config}
        repo={context.repo}
        projectName={context.project?.name}
        onBack={() => setScreen("home")}
        onChange={changeSettings}
      />
    );
  }

  if (screen === "help") {
    return <Help onBack={() => setScreen("home")} />;
  }

  if (screen === "experiments") {
    return (
      <Experiments
        context={context}
        settings={settings}
        onBack={() => setScreen("home")}
        onOpen={(code) => {
          setSelectedCode(code);
          setScreen("experiment");
        }}
        onImplement={(code) => {
          setSelectedCode(code);
          setScreen("implement");
        }}
        onRefresh={() => refreshContext().then(() => undefined)}
      />
    );
  }

  if (screen === "init") {
    return (
      <Init
        context={context}
        settings={settings}
        onBack={() => setScreen("home")}
        onStart={(args) => startRun("Instrumenting", args, "home")}
      />
    );
  }

  if (screen === "experiment" && card) {
    return (
      <ExperimentDetail
        card={card}
        settings={settings}
        onBack={() => setScreen("experiments")}
        onImplement={(code) => {
          setSelectedCode(code);
          setScreen("implement");
        }}
      />
    );
  }

  if (screen === "implement" && card) {
    return (
      <BranchInput
        card={card}
        settings={settings}
        onBack={() => setScreen("experiment")}
        onSubmit={(branch) =>
          startRun(
            `Implementing ${card.code}`,
            [
              "exp",
              "implement",
              card.code,
              "--install-dir",
              context.repo,
              "--branch",
              branch,
              "--yes",
            ],
            "experiment",
          )
        }
      />
    );
  }

  if (!context.project) {
    return (
      <Projects
        context={context}
        settings={settings}
        onBack={() => exit()}
        onSelect={selectProject}
      />
    );
  }

  return (
    <Box flexDirection="column">
      <Home
        context={context}
        settings={settings}
        onExperiments={() => setScreen("experiments")}
        onInstrument={() => {
          if (!context.project) {
            setScreen("projects");
            return;
          }
          setScreen("init");
        }}
        onDoctor={() => startRun("Doctor", ["doctor"], "home")}
        onProjects={() => setScreen("projects")}
        onSync={() => {
          if (!context.project) {
            setScreen("projects");
            return;
          }
          startRun("Syncing", ["sync", "--install-dir", context.repo], "home");
        }}
        onSettings={() => setScreen("settings")}
        onHelp={() => setScreen("help")}
        onRefresh={() => void refreshContext()}
        onQuit={() => exit()}
      />
      {context.error ? (
        <Box paddingX={1}>
          <Text color={C.amber}>{context.error}</Text>
        </Box>
      ) : null}
    </Box>
  );
}

import { Box, Text, useInput } from "ink";
import { useEffect, useRef, useState } from "react";

import { C } from "../theme.js";
import { useTick, useTerminalSize } from "../hooks.js";
import { playSound } from "../sound.js";
import { Banner } from "../components/Logo.js";
import { Frame } from "../components/Frame.js";
import { Pill } from "../components/Pill.js";
import { KeyHints } from "../components/KeyHints.js";
import { Progress, Sparkles, Timeline, type RunStep } from "../components/Timeline.js";
import { runCommand, type CommandResult } from "../command.js";
import type { RunReporter } from "../../tui.js";
import { formatElapsed, shortSha } from "../util.js";

type RunProps = {
  title: string;
  args: string[];
  settings: { sound: boolean; animations: boolean };
  onBack: () => void;
  onComplete: (result: CommandResult) => void;
};

type RunStatus = "running" | "done" | "failed";

export function Run({ title, args, settings, onBack, onComplete }: RunProps) {
  const [steps, setSteps] = useState<RunStep[]>([]);
  const [status, setStatus] = useState<RunStatus>("running");
  const [result, setResult] = useState<CommandResult | null>(null);
  const [startedAt] = useState(() => Date.now());
  const [now, setNow] = useState(() => Date.now());
  const completed = useRef(false);
  const spinner = useTick(80, settings.animations && status === "running");
  const { columns, rows } = useTerminalSize();

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    const placeholder = setTimeout(() => {
      setSteps((current) =>
        current.length > 0 ? current : [{ id: "run", label: title, state: "active" }],
      );
    }, 260);
    return () => clearTimeout(placeholder);
  }, [title]);

  useEffect(() => {
    let cancelled = false;
    const reporter: RunReporter = {
      plan: (defs) =>
        setSteps(defs.map((step) => ({ id: step.id, label: step.label, state: "pending" }))),
      start: (id, label) =>
        setSteps((current) =>
          current.some((step) => step.id === id)
            ? current.map((step) => (step.id === id ? { ...step, state: "active" } : step))
            : [...current.filter((step) => step.id !== "run"), { id, label, state: "active" }],
        ),
      done: (id, detail) =>
        setSteps((current) =>
          current.map((step) => (step.id === id ? { ...step, state: "done", detail } : step)),
        ),
      skip: (id, detail) =>
        setSteps((current) =>
          current.map((step) => (step.id === id ? { ...step, state: "skipped", detail } : step)),
        ),
      fail: (id, message) =>
        setSteps((current) =>
          current.map((step) => (step.id === id ? { ...step, state: "failed", detail: message } : step)),
        ),
    };
    runCommand(args, reporter)
      .then((response) => {
        if (cancelled) return;
        const ok = response.code === 0 && response.data?.ok !== false;
        setResult(response);
        setStatus(ok ? "done" : "failed");
        setSteps((current) =>
          current.map((step) =>
            step.state === "active" ? { ...step, state: ok ? "done" : "failed" } : step,
          ),
        );
        playSound(
          ok ? (args[0] === "exp" || args[0] === "init" ? "complete" : "success") : "error",
          settings.sound,
        );
        if (!completed.current) {
          completed.current = true;
          onComplete(response);
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const message = err instanceof Error ? err.message : String(err);
        setStatus("failed");
        setResult({ code: 1, data: { ok: false, error: message }, stdout: "", stderr: message });
        playSound("error", settings.sound);
        if (!completed.current) {
          completed.current = true;
          onComplete({ code: 1, data: { ok: false, error: message }, stdout: "", stderr: message });
        }
      });
    return () => {
      cancelled = true;
    };
    // The command is intentionally started once for this screen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useInput((input, key) => {
    if (status === "running") return;
    if (key.escape || input === "q" || key.return) onBack();
  });

  const done = steps.filter((step) => step.state === "done" || step.state === "skipped").length;
  const ok = status === "done" && result?.data?.ok !== false;

  return (
    <Frame
      rows={rows}
      footer={
        <KeyHints hints={status === "running" ? "running…" : "⏎ or esc back"} />
      }
    >
      <Banner title={title} />
      <Box marginTop={1} flexDirection="row">
        <Text color={status === "running" ? C.cyan : ok ? C.green : C.red}>
          {status === "running" ? "◆" : ok ? "✓" : "✗"}{" "}
        </Text>
        <Text bold color={C.text}>{title}</Text>
        <Text color={C.dim}>  {formatElapsed(startedAt, now)}</Text>
      </Box>

      <Box
        marginTop={1}
        flexGrow={1}
        flexDirection="column"
        borderStyle="round"
        borderColor={C.border}
        paddingX={1}
      >
        <Box flexDirection="column" flexGrow={1}>
          <Timeline steps={steps} tick={spinner} width={columns} />
        </Box>
        <Progress done={done} total={steps.length} />
      </Box>

      {status === "running" ? (
        <Box marginTop={1}>
          <Text color={C.dim}>
            OpenCode and the package manager stay quiet. Steps update as they finish.
          </Text>
        </Box>
      ) : (
        <Box marginTop={1} flexDirection="column">
          {ok && settings.animations ? <Sparkles tick={spinner} /> : null}
          <ResultCard result={result} />
        </Box>
      )}
    </Frame>
  );
}

function ResultCard({ result }: { result: CommandResult | null }) {
  if (!result) return null;
  const data = result.data ?? {};

  const checks = Array.isArray(data.checks) ? data.checks : null;
  if (checks) {
    return (
      <Box
        borderStyle="round"
        borderColor={data.ok === false ? C.red : C.border}
        paddingX={1}
        flexDirection="column"
      >
        <Text bold color={data.ok === false ? C.red : C.cyan}>
          {data.ok === false ? "Doctor · needs attention" : "Doctor"}
        </Text>
        {checks.map((check, index) => {
          const row = check as Record<string, unknown>;
          const name = typeof row.name === "string" ? row.name : `check ${index + 1}`;
          const state = typeof row.state === "string" ? row.state : "unknown";
          const detail = typeof row.detail === "string" ? row.detail : "";
          const tone =
            state === "ok" ? C.green : state === "fail" ? C.red : state === "later" ? C.dim : C.amber;
          return (
            <Box key={`${name}-${index}`} flexDirection="row">
              <Box width={18}>
                <Text color={C.muted}>{name}</Text>
              </Box>
              <Box width={10}>
                <Pill label={state} color={tone} />
              </Box>
              <Text color={C.dim}>{detail}</Text>
            </Box>
          );
        })}
      </Box>
    );
  }

  if (data.ok === false) {
    const error =
      typeof data.error === "string" ? data.error : result.stderr.trim() || "The command failed.";
    return (
      <Box borderStyle="round" borderColor={C.red} paddingX={1} flexDirection="column">
        <Text bold color={C.red}>Failed</Text>
        <Text color={C.text}>{error}</Text>
        {result.stderr.trim() && result.stderr.trim() !== error ? (
          <Text color={C.dim}>{tail(result.stderr, 6)}</Text>
        ) : null}
      </Box>
    );
  }

  const implementation =
    data.implementation && typeof data.implementation === "object"
      ? (data.implementation as Record<string, unknown>)
      : null;
  if (implementation) {
    const branch = typeof implementation.branch === "string" ? implementation.branch : "";
    const commit = typeof implementation.commit === "string" ? implementation.commit : "";
    const experiment =
      data.experiment && typeof data.experiment === "object"
        ? (data.experiment as Record<string, unknown>)
        : null;
    return (
      <Box borderStyle="round" borderColor={C.green} paddingX={1} flexDirection="column">
        <Text bold color={C.green}>Implemented</Text>
        {experiment && typeof experiment.code === "string" ? (
          <Text color={C.text}>
            {experiment.code} · {String(experiment.title ?? "")}
          </Text>
        ) : null}
        {branch ? (
          <Text color={C.text}>
            {branch}
            {commit ? ` @ ${shortSha(commit)}` : ""}
          </Text>
        ) : null}
        <Text color={C.dim}>Helix recorded the branch and commit.</Text>
      </Box>
    );
  }

  const user = data.user && typeof data.user === "object" ? (data.user as Record<string, unknown>) : null;
  if (user && typeof user.email === "string") {
    return (
      <Box borderStyle="round" borderColor={C.green} paddingX={1} flexDirection="column">
        <Text bold color={C.green}>Signed in</Text>
        <Text color={C.text}>{user.email}</Text>
      </Box>
    );
  }

  if (typeof data.mode === "string") {
    return (
      <Box borderStyle="round" borderColor={C.green} paddingX={1} flexDirection="column">
        <Text bold color={C.green}>Instrumented</Text>
        <Text color={C.text}>mode {data.mode}</Text>
        {typeof data.ingestUrl === "string" ? <Text color={C.dim}>{data.ingestUrl}</Text> : null}
      </Box>
    );
  }

  return (
    <Box borderStyle="round" borderColor={C.green} paddingX={1} flexDirection="column">
      <Text bold color={C.green}>Done</Text>
      {typeof data.projectId === "string" ? (
        <Text color={C.dim}>project {data.projectId}</Text>
      ) : null}
    </Box>
  );
}

function tail(text: string, lines: number): string {
  return text
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line.length > 0)
    .slice(-lines)
    .join("\n");
}

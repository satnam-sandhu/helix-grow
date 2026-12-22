import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import React from "react";
import { render } from "ink-testing-library";

import { parseJson } from "../dist/tui/command.js";
import { readConfig, writeConfig } from "../dist/config.js";
import { beginRun } from "../dist/tui.js";
import { Settings } from "../dist/tui/screens/Settings.js";

process.env.GROW_NO_SOUND = "1";
import { Experiments } from "../dist/tui/screens/Experiments.js";
import { Init } from "../dist/tui/screens/Init.js";
import { Home } from "../dist/tui/screens/Home.js";
import { BranchInput } from "../dist/tui/screens/BranchInput.js";
import { Timeline } from "../dist/tui/components/Timeline.js";
import { wavFor, playSound } from "../dist/tui/sound.js";

const ANSI = /\x1b\[[0-9;?]*[a-zA-Z]/g;

function frame(view) {
  return String(view.lastFrame() ?? "").replace(ANSI, "");
}

function context() {
  return {
    user: { email: "ada@example.com" },
    orgs: [{ id: "org_1", name: "Nitro", planTier: "pro", projects: [{ id: "proj_1", name: "nitrostudio" }] }],
    project: { id: "proj_1", name: "nitrostudio" },
    config: { apiUrl: "http://engine.test" },
    repo: "/Users/ada/workstation/nitrostudio",
    branch: "helix/experiment-a1",
    experiments: [
      {
        id: "card_1",
        intId: 1,
        experimentId: "1",
        code: "A1",
        title: "First card",
        status: "thin",
        bucket: "Activation",
        hypothesis: "A clearer first step.",
        control: "The current step.",
        variant: "One field.",
        metric: "workspace_created · expect up",
        metricEvent: "workspace_created",
        expect: "up",
        readout: "Reading…",
        hold: "Waiting for people.",
        implementation: null,
      },
      {
        id: "card_2",
        intId: 2,
        experimentId: "2",
        code: "A2",
        title: "Second card",
        status: "ready",
        bucket: "Activation",
        hypothesis: "A guided deploy.",
        control: "No guide.",
        variant: "A checklist.",
        metric: "deployment_completed · expect up",
        metricEvent: "deployment_completed",
        expect: "up",
        readout: "Ready",
        hold: null,
        implementation: {
          status: "implemented",
          branch: "helix/experiment-a2",
          commit: "0123456789abcdef",
          prUrl: null,
          updatedAt: null,
        },
      },
    ],
  };
}

test("parseJson takes the command's JSON object and ignores a leading log", () => {
  assert.deepEqual(parseJson('{"ok":true}'), { ok: true });
  assert.deepEqual(parseJson('npm log\n{"ok":false,"error":"no"}'), { ok: false, error: "no" });
  assert.equal(parseJson(""), null);
  assert.equal(parseJson("not json"), null);
});

test("the sound WAV is generated locally and disabled play is a no-op", () => {
  const wav = wavFor("success");
  assert.equal(wav.subarray(0, 4).toString("ascii"), "RIFF");
  assert.equal(wav.subarray(8, 12).toString("ascii"), "WAVE");
  assert.ok(wav.length > 44);
  assert.doesNotThrow(() => playSound("tick", false));
});

test("config round-trips TUI settings without dropping the session", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "grow-tui-config-"));
  const file = path.join(dir, "grow.json");
  writeConfig(file, {
    apiUrl: "http://engine.test",
    accessToken: "secret",
    tokenType: "cookie",
    projectId: "proj_1",
    tui: { sound: true, animations: false },
  });
  const read = readConfig(file);
  assert.equal(read.accessToken, "secret");
  assert.equal(read.projectId, "proj_1");
  assert.deepEqual(read.tui, { sound: true, animations: false });
  fs.rmSync(dir, { recursive: true, force: true });
});

test("beginRun emits the structured events the TUI timeline renders", () => {
  const events = [];
  const view = beginRun(
    { stdout() {}, stderr() {} },
    {
      title: "test",
      steps: [
        { id: "a", label: "Alpha" },
        { id: "b", label: "Beta" },
      ],
      json: true,
      reporter: {
        plan: (steps) => events.push(["plan", steps.map((step) => step.id)]),
        start: (id, label) => events.push(["start", id, label]),
        done: (id, detail) => events.push(["done", id, detail]),
        skip: (id, detail) => events.push(["skip", id, detail]),
        fail: (id, message) => events.push(["fail", id, message]),
      },
    },
  );
  view.start("a");
  view.done("a", "ok");
  view.skip("b", "skip");
  assert.deepEqual(events, [
    ["plan", ["a", "b"]],
    ["start", "a", "Alpha"],
    ["done", "a", "ok"],
    ["skip", "b", "skip"],
  ]);
});

test("home shows the context and the command menu", async () => {
  let opened = false;
  const view = render(
    React.createElement(Home, {
      context: context(),
      settings: { sound: false, animations: false },
      onExperiments: () => {
        opened = true;
      },
      onInstrument: () => {},
      onDoctor: () => {},
      onProjects: () => {},
      onSync: () => {},
      onSettings: () => {},
      onHelp: () => {},
      onRefresh: () => {},
      onQuit: () => {},
    }),
  );
  await new Promise((resolve) => setTimeout(resolve, 80));
  const text = frame(view);
  assert.ok(
    text.includes("██╗  ██╗███████╗██╗     ██╗██╗  ██╗"),
    "the logo block renders as contiguous rows",
  );
  assert.equal(text.split("\n").length, 24);
  assert.match(text.split("\n").at(-1) ?? "", /↑↓ move/);
  assert.match(text, /Experiments/);
  assert.match(text, /Instrument/);
  assert.match(text, /Doctor/);
  assert.match(text, /nitrostudio/);
  assert.match(text, /1 shipped/);
  view.stdin.write("\r");
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(opened, true);
  view.unmount();
});

test("experiments lists cards, filters, and refuses a thin implement", async () => {
  const implemented = [];
  const view = render(
    React.createElement(Experiments, {
      context: context(),
      settings: { sound: false, animations: false },
      onBack: () => {},
      onOpen: () => {},
      onImplement: (code) => implemented.push(code),
      onRefresh: () => {},
    }),
  );
  await new Promise((resolve) => setTimeout(resolve, 80));
  let text = frame(view);
  assert.match(text, /A1/);
  assert.match(text, /A2/);
  assert.match(text, /Needs people 1/);
  assert.match(text, /Shipped 1/);

  view.stdin.write("i");
  await new Promise((resolve) => setTimeout(resolve, 60));
  text = frame(view);
  assert.match(text, /A1 is thin/);
  assert.deepEqual(implemented, []);

  view.stdin.write("\u001b[B");
  await new Promise((resolve) => setTimeout(resolve, 60));
  view.stdin.write("i");
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.deepEqual(implemented, ["A2"]);
  view.unmount();
});

test("branch input defaults to the experiment branch and submits it", async () => {
  const submitted = [];
  const view = render(
    React.createElement(BranchInput, {
      card: context().experiments[1],
      settings: { sound: false, animations: false },
      onBack: () => {},
      onSubmit: (branch) => submitted.push(branch),
    }),
  );
  await new Promise((resolve) => setTimeout(resolve, 60));
  let text = frame(view);
  assert.match(text, /helix\/experiment-a2/);
  view.stdin.write("x");
  await new Promise((resolve) => setTimeout(resolve, 40));
  text = frame(view);
  assert.match(text, /helix\/experiment-a2x/);
  view.stdin.write("\r");
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.deepEqual(submitted, ["helix/experiment-a2x"]);
  view.unmount();
});

test("init wizard picks a ready project, confirms the repo, and passes keep-existing", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-tui-init-"));
  fs.writeFileSync(
    path.join(root, "package.json"),
    JSON.stringify({ name: "app", dependencies: { "posthog-js": "1.200.0" } }),
  );
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  fs.writeFileSync(path.join(root, "src/analytics.ts"), 'posthog.capture("old_event");\n');
  const started = [];
  const initContext = {
    ...context(),
    project: { id: "proj_1", name: "nitrostudio", productDnaComplete: true },
    repo: root,
    orgs: [
      {
        id: "org_1",
        name: "Nitro",
        planTier: "pro",
        projects: [
          { id: "proj_1", name: "nitrostudio", productDnaComplete: true },
          { id: "proj_2", name: "Draft", productDnaComplete: false },
        ],
      },
    ],
  };
  const view = render(
    React.createElement(Init, {
      context: initContext,
      settings: { sound: false, animations: false },
      onBack: () => {},
      onStart: (args) => started.push(args),
    }),
  );
  await new Promise((resolve) => setTimeout(resolve, 80));
  let text = frame(view);
  assert.match(text, /Choose the Helix project to instrument/);
  assert.match(text, /nitrostudio/);
  assert.doesNotMatch(text, /Draft/);

  view.stdin.write("\r");
  await new Promise((resolve) => setTimeout(resolve, 60));
  text = frame(view);
  assert.match(text, /Link nitrostudio to this repository/);
  assert.match(text, new RegExp(root.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));

  view.stdin.write("\r");
  await new Promise((resolve) => setTimeout(resolve, 80));
  text = frame(view);
  assert.match(text, /Existing instrumentation detected/);
  assert.match(text, /PostHog/);
  assert.match(text, /Keep existing instrumentation/);

  view.stdin.write("\u001b[B");
  await new Promise((resolve) => setTimeout(resolve, 60));
  view.stdin.write("\r");
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.deepEqual(started, [
    ["init", "--yes", "--install-dir", root, "--project", "proj_1", "--keep-existing"],
  ]);
  view.unmount();
  fs.rmSync(root, { recursive: true, force: true });
});

test("init wizard starts migration by default when existing instrumentation is found", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-tui-init-migrate-"));
  fs.writeFileSync(
    path.join(root, "package.json"),
    JSON.stringify({ name: "app", dependencies: { "posthog-js": "1.200.0" } }),
  );
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  fs.writeFileSync(path.join(root, "src/analytics.ts"), 'posthog.capture("old_event");\n');
  const started = [];
  const initContext = {
    ...context(),
    project: { id: "proj_1", name: "nitrostudio", productDnaComplete: true },
    repo: root,
    orgs: [
      {
        id: "org_1",
        name: "Nitro",
        planTier: "pro",
        projects: [{ id: "proj_1", name: "nitrostudio", productDnaComplete: true }],
      },
    ],
  };
  const view = render(
    React.createElement(Init, {
      context: initContext,
      settings: { sound: false, animations: false },
      onBack: () => {},
      onStart: (args) => started.push(args),
    }),
  );
  await new Promise((resolve) => setTimeout(resolve, 80));
  view.stdin.write("\r");
  await new Promise((resolve) => setTimeout(resolve, 60));
  view.stdin.write("\r");
  await new Promise((resolve) => setTimeout(resolve, 80));
  view.stdin.write("\r");
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.deepEqual(started, [
    ["init", "--yes", "--install-dir", root, "--project", "proj_1"],
  ]);
  view.unmount();
  fs.rmSync(root, { recursive: true, force: true });
});

test("the timeline renders done, active, and failed steps", () => {
  const view = render(
    React.createElement(Timeline, {
      tick: 0,
      width: 100,
      steps: [
        { id: "a", label: "Mapping routes", state: "done" },
        { id: "b", label: "Drafting the plan", state: "active" },
        { id: "c", label: "Reporting", state: "failed", detail: "offline" },
      ],
    }),
  );
  const text = frame(view);
  assert.match(text, /✓ Mapping routes/);
  assert.match(text, /⠋ Drafting the plan/);
  assert.match(text, /✗ Reporting/);
  assert.match(text, /offline/);
  view.unmount();
});

test("settings toggles sound and animation and calls onChange", async () => {
  const changes = [];
  function Harness() {
    const [settings, setSettings] = React.useState({ sound: false, animations: true });
    return React.createElement(Settings, {
      settings,
      config: { apiUrl: "http://engine.test" },
      repo: "/Users/ada/workstation/nitrostudio",
      projectName: "nitrostudio",
      onBack: () => {},
      onChange: (next) => {
        changes.push(next);
        setSettings(next);
      },
    });
  }
  const view = render(React.createElement(Harness));
  await new Promise((resolve) => setTimeout(resolve, 60));
  const text = frame(view);
  assert.match(text, /Sound effects/);
  assert.match(text, /Animations/);
  assert.match(text, /http:\/\/engine\.test/);

  view.stdin.write("s");
  await new Promise((resolve) => setTimeout(resolve, 40));
  view.stdin.write("a");
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.deepEqual(changes, [
    { sound: true, animations: true },
    { sound: true, animations: false },
  ]);
  view.unmount();
});

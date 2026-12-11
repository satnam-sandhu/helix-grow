import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  CLOUD_API_URL,
  DEFAULT_API_URL,
  isLoopbackUrl,
  readConfig,
  resolveApiUrl,
  writeConfig,
} from "../dist/config.js";

function tempConfig() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "grow-config-"));
  return path.join(dir, "grow.json");
}

test("a fresh install points at the cloud engine", () => {
  assert.equal(DEFAULT_API_URL, CLOUD_API_URL);
  assert.equal(CLOUD_API_URL, "https://helix-engine.wekan.company");
  const file = tempConfig();
  const config = readConfig(file);
  assert.equal(config.apiUrl, CLOUD_API_URL);
  assert.equal(resolveApiUrl(undefined, {}, config), CLOUD_API_URL);
});

test("a localhost pin left by an older CLI does not keep the run local", () => {
  const file = tempConfig();
  fs.writeFileSync(file, JSON.stringify({ apiUrl: "http://localhost:8000", projectId: "proj_1" }));
  const config = readConfig(file);
  assert.equal(config.apiUrl, CLOUD_API_URL);
  assert.equal(config.projectId, "proj_1");
  assert.equal(resolveApiUrl(undefined, {}, config), CLOUD_API_URL);
});

test("a pinned self-hosted engine still wins over the cloud default", () => {
  const file = tempConfig();
  fs.writeFileSync(file, JSON.stringify({ apiUrl: "https://helix.internal.example/" }));
  assert.equal(readConfig(file).apiUrl, "https://helix.internal.example");
});

test("flag beats env beats config, and local dev works per run", () => {
  const file = tempConfig();
  fs.writeFileSync(file, JSON.stringify({ apiUrl: "https://helix.internal.example" }));
  const config = readConfig(file);
  assert.equal(
    resolveApiUrl("http://localhost:8000", { HELIX_API_URL: "https://helix.staging.test" }, config),
    "http://localhost:8000",
  );
  assert.equal(
    resolveApiUrl(undefined, { HELIX_API_URL: "https://helix.staging.test/" }, config),
    "https://helix.staging.test",
  );
});

test("a loopback target is used for the run but never pinned", () => {
  const file = tempConfig();
  writeConfig(file, { apiUrl: "http://localhost:8000", projectId: "proj_1" });
  const saved = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(saved.apiUrl, undefined);
  assert.equal(saved.projectId, "proj_1");
  assert.equal(readConfig(file).apiUrl, CLOUD_API_URL);
});

test("a cloud target is pinned", () => {
  const file = tempConfig();
  writeConfig(file, { apiUrl: "https://helix-engine.wekan.company/", projectId: "proj_1" });
  const saved = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(saved.apiUrl, "https://helix-engine.wekan.company");
});

test("loopback detection covers localhost, 127.x, and ::1", () => {
  assert.equal(isLoopbackUrl("http://localhost:8000"), true);
  assert.equal(isLoopbackUrl("http://127.0.0.1:8091"), true);
  assert.equal(isLoopbackUrl("http://[::1]:8000"), true);
  assert.equal(isLoopbackUrl("http://app.localhost:3000"), true);
  assert.equal(isLoopbackUrl("https://helix-engine.wekan.company"), false);
  assert.equal(isLoopbackUrl("not a url"), false);
});

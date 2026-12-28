import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { CLOUD_INGEST_URL } from "../dist/config.js";
import {
  detectWebPackage,
  envReads,
  resolveIngestHost,
  sdkDeclared,
  sdkSpec,
  staleIngestHost,
  writePackageDependency,
} from "../dist/init.js";

function repo(pkg = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "grow-sdk-"));
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify(pkg));
  return dir;
}

test("the SDK spec is the pinned npm version unless the environment overrides it", () => {
  assert.equal(sdkSpec({}), "helix-cauldron@0.2.0");
  assert.equal(sdkSpec({ HELIX_CAULDRON_SDK_SPEC: "  " }), "helix-cauldron@0.2.0");
  assert.equal(
    sdkSpec({ HELIX_CAULDRON_SDK_SPEC: " helix-cauldron@0.2.0 " }),
    "helix-cauldron@0.2.0",
  );
});

test("a pinned spec is what package.json records", () => {
  const dir = repo({ dependencies: { react: "^19" } });
  assert.equal(writePackageDependency(dir, "helix-cauldron@0.2.0"), true);
  const saved = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
  assert.equal(saved.dependencies["helix-cauldron"], "0.2.0");
  assert.equal(saved.dependencies.react, "^19");
  assert.equal(sdkDeclared(dir, "helix-cauldron@0.2.0"), true);
  assert.equal(sdkDeclared(dir, "file:.helix/cauldron"), false);
});

test("a cloud engine never hands a loopback ingest host to a customer app", () => {
  assert.equal(
    resolveIngestHost("https://helix-engine.wekan.company", "http://127.0.0.1:8091"),
    CLOUD_INGEST_URL,
  );
  assert.equal(
    resolveIngestHost("https://helix-engine.wekan.company", "https://helix-cauldron-ingest.wekan.company/"),
    CLOUD_INGEST_URL,
  );
  assert.equal(
    resolveIngestHost("http://localhost:8000", "http://127.0.0.1:8091/"),
    "http://127.0.0.1:8091",
  );
});

test("detects the web app package inside a monorepo instead of the root package", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-monorepo-"));
  fs.writeFileSync(
    path.join(root, "package.json"),
    JSON.stringify({ name: "mono", private: true, workspaces: ["cli/*"] }),
  );
  const dashboard = path.join(root, "dashboard");
  fs.mkdirSync(dashboard, { recursive: true });
  fs.writeFileSync(
    path.join(dashboard, "package.json"),
    JSON.stringify({ name: "web", dependencies: { vite: "^7.0.0" } }),
  );
  const found = detectWebPackage(root);
  assert.equal(found.dir, dashboard);
  assert.equal(found.framework, "vite");
});

test("the monorepo web package gets the SDK dependency and the root package is untouched", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "grow-monorepo-sdk-"));
  const rootPkg = path.join(root, "package.json");
  fs.writeFileSync(
    rootPkg,
    JSON.stringify({ name: "mono", private: true, workspaces: ["cli/*"] }),
  );
  const before = fs.readFileSync(rootPkg, "utf8");
  const dashboard = path.join(root, "dashboard");
  fs.mkdirSync(dashboard, { recursive: true });
  fs.writeFileSync(
    path.join(dashboard, "package.json"),
    JSON.stringify({ name: "web", dependencies: { react: "^19" }, devDependencies: { vite: "^7" } }),
  );
  const found = detectWebPackage(root);
  assert.equal(found.dir, dashboard);
  assert.equal(writePackageDependency(found.dir, "helix-cauldron@0.2.0"), true);
  assert.equal(fs.readFileSync(rootPkg, "utf8"), before);
  const web = JSON.parse(fs.readFileSync(path.join(dashboard, "package.json"), "utf8"));
  assert.equal(web.dependencies["helix-cauldron"], "0.2.0");
});

test("vite source reads the SDK env through import.meta.env", () => {
  assert.deepEqual(envReads("vite"), {
    key: "import.meta.env.VITE_CAULDRON_KEY",
    host: "import.meta.env.VITE_CAULDRON_HOST",
  });
  assert.deepEqual(envReads("next"), {
    key: "process.env.NEXT_PUBLIC_CAULDRON_KEY",
    host: "process.env.NEXT_PUBLIC_CAULDRON_HOST",
  });
});

test("an ingest host left by a local engine is stale for a cloud run", () => {
  const cloud = "https://helix-engine.wekan.company";
  assert.equal(staleIngestHost("http://127.0.0.1:8091", cloud), true);
  assert.equal(staleIngestHost("http://localhost:8000", cloud), true);
  assert.equal(staleIngestHost("https://helix-cauldron-ingest.wekan.company", cloud), false);
  assert.equal(staleIngestHost("http://127.0.0.1:8091", "http://localhost:8000"), false);
});

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { CLOUD_INGEST_URL } from "../dist/config.js";
import {
  resolveIngestHost,
  sdkDeclared,
  sdkSpec,
  staleIngestHost,
  usesVendoredSdk,
  writePackageDependency,
} from "../dist/init.js";

function repo(pkg = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "grow-sdk-"));
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify(pkg));
  return dir;
}

test("the SDK spec is the vendored copy unless the environment overrides it", () => {
  assert.equal(sdkSpec({}), "file:.helix/cauldron");
  assert.equal(sdkSpec({ HELIX_CAULDRON_SDK_SPEC: "  " }), "file:.helix/cauldron");
  assert.equal(
    sdkSpec({ HELIX_CAULDRON_SDK_SPEC: " @helix/cauldron@0.2.0 " }),
    "@helix/cauldron@0.2.0",
  );
  assert.equal(usesVendoredSdk("file:.helix/cauldron"), true);
  assert.equal(usesVendoredSdk("@helix/cauldron@0.2.0"), false);
});

test("a pinned spec is what package.json records", () => {
  const dir = repo({ dependencies: { react: "^19" } });
  assert.equal(writePackageDependency(dir, "@helix/cauldron@0.2.0"), true);
  const saved = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
  assert.equal(saved.dependencies["@helix/cauldron"], "@helix/cauldron@0.2.0");
  assert.equal(saved.dependencies.react, "^19");
  assert.equal(sdkDeclared(dir, "@helix/cauldron@0.2.0"), true);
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

test("an ingest host left by a local engine is stale for a cloud run", () => {
  const cloud = "https://helix-engine.wekan.company";
  assert.equal(staleIngestHost("http://127.0.0.1:8091", cloud), true);
  assert.equal(staleIngestHost("http://localhost:8000", cloud), true);
  assert.equal(staleIngestHost("https://helix-cauldron-ingest.wekan.company", cloud), false);
  assert.equal(staleIngestHost("http://127.0.0.1:8091", "http://localhost:8000"), false);
});

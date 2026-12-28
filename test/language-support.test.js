import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  UnsupportedLanguageError,
  detectUnsupportedLanguage,
  unsupportedLanguageMessage,
} from "../dist/language-support.js";

function temp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "grow-language-"));
}

test("reports Kotlin for an Android repository", () => {
  const root = temp();
  fs.mkdirSync(path.join(root, "app/src/main/kotlin/com/example"), { recursive: true });
  fs.writeFileSync(path.join(root, "app/src/main/kotlin/com/example/MainActivity.kt"), "class MainActivity\n");
  fs.writeFileSync(path.join(root, "app/build.gradle.kts"), "plugins {}\n");
  fs.writeFileSync(path.join(root, "build.gradle.kts"), "plugins {}\n");
  // Build output and hidden dirs do not skew the source language.
  fs.mkdirSync(path.join(root, "build/generated"), { recursive: true });
  fs.writeFileSync(path.join(root, "build/generated/Thing.java"), "class Thing {}\n");

  assert.equal(detectUnsupportedLanguage(root), "Kotlin");
  assert.equal(
    unsupportedLanguageMessage("Kotlin"),
    "Kotlin is currently not supported. Support coming soon.",
  );
  const error = new UnsupportedLanguageError("Kotlin");
  assert.equal(error.code, "unsupported_language");
  assert.equal(error.language, "Kotlin");
});

test("allows TypeScript and mixed web repositories", () => {
  const root = temp();
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "app" }));
  fs.writeFileSync(path.join(root, "src/a.ts"), "export const a = 1;\n");
  fs.writeFileSync(path.join(root, "src/b.tsx"), "export const B = () => null;\n");

  assert.equal(detectUnsupportedLanguage(root), null);
});

test("allows a mixed TS web app with a larger Python backend", () => {
  const root = temp();
  fs.mkdirSync(path.join(root, "dashboard/src"), { recursive: true });
  fs.mkdirSync(path.join(root, "engine/app"), { recursive: true });
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "helix" }));
  for (let i = 0; i < 6; i += 1) {
    fs.writeFileSync(path.join(root, `dashboard/src/f${i}.tsx`), "export const x = 1;\n");
  }
  for (let i = 0; i < 7; i += 1) {
    fs.writeFileSync(path.join(root, `engine/app/m${i}.py`), "x = 1\n");
  }
  assert.equal(detectUnsupportedLanguage(root), null);
});

test("still rejects a Python repository without a TS/JS web app", () => {
  const root = temp();
  fs.mkdirSync(path.join(root, "app"), { recursive: true });
  for (let i = 0; i < 4; i += 1) {
    fs.writeFileSync(path.join(root, `app/m${i}.py`), "x = 1\n");
  }
  assert.equal(detectUnsupportedLanguage(root), "Python");
});

test("allows an empty repository", () => {
  assert.equal(detectUnsupportedLanguage(temp()), null);
});

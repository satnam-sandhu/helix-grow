#!/usr/bin/env node
import { run } from "./cli.js";

const argv = process.argv.slice(2);
const plainFlag = argv.includes("--plain");
const args = plainFlag ? argv.filter((arg) => arg !== "--plain") : argv;
const interactive =
  (process.env.GROW_TUI === "1" ||
    (args.length === 0 &&
      Boolean(process.stdout.isTTY) &&
      !process.env.CI &&
      process.env.TERM !== "dumb")) &&
  !plainFlag &&
  process.env.GROW_PLAIN !== "1";

function fail(err: unknown): void {
  const message = err instanceof Error ? err.message : String(err);
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
}

if (interactive) {
  import("./tui/app.js").then(
    ({ startTui }) => {
      startTui().then(
        (code) => {
          process.exitCode = code;
        },
        fail,
      );
    },
    fail,
  );
} else {
  run(args).then(
    (code) => {
      process.exitCode = code;
    },
    fail,
  );
}

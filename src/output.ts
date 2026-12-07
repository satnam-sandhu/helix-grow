import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";

export type IO = {
  stdout(text: string): void;
  stderr(text: string): void;
  /** True when stdout is a terminal and the checklist can redraw in place. */
  tty?: boolean;
  prompt?(question: string): Promise<string>;
};

export function consoleIO(): IO {
  return {
    stdout(text) {
      process.stdout.write(text);
    },
    stderr(text) {
      process.stderr.write(text);
    },
    tty: Boolean(process.stdout.isTTY),
    async prompt(question: string) {
      if (!input.isTTY) {
        throw new Error("Run this command in a terminal so it can ask questions, or pass --yes.");
      }
      const rl = readline.createInterface({ input, output });
      try {
        return await rl.question(question);
      } finally {
        rl.close();
      }
    },
  };
}

export function emit(io: IO, json: boolean, data: unknown, text: string): void {
  if (json) {
    io.stdout(`${JSON.stringify(data, null, 2)}\n`);
    return;
  }
  io.stdout(text.endsWith("\n") ? text : `${text}\n`);
}

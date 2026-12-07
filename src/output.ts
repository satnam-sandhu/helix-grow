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
  };
}

export function emit(io: IO, json: boolean, data: unknown, text: string): void {
  if (json) {
    io.stdout(`${JSON.stringify(data, null, 2)}\n`);
    return;
  }
  io.stdout(text.endsWith("\n") ? text : `${text}\n`);
}

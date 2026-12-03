export type IO = {
  stdout(text: string): void;
  stderr(text: string): void;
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
  };
}

export function emit(io: IO, json: boolean, data: unknown, text: string): void {
  if (json) {
    io.stdout(`${JSON.stringify(data, null, 2)}\n`);
    return;
  }
  io.stdout(text.endsWith("\n") ? text : `${text}\n`);
}

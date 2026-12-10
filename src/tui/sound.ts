import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export type SoundName = "tick" | "select" | "success" | "error" | "complete";

type Note = { freq: number; ms: number };

const SAMPLE_RATE = 22_050;
const AMPLITUDE = 0.32;
const GAP_MS = 6;

const NOTES: Record<SoundName, Note[]> = {
  tick: [{ freq: 1_180, ms: 18 }],
  select: [
    { freq: 740, ms: 32 },
    { freq: 1_100, ms: 42 },
  ],
  success: [
    { freq: 523.25, ms: 52 },
    { freq: 659.25, ms: 52 },
    { freq: 783.99, ms: 78 },
  ],
  error: [
    { freq: 240, ms: 70 },
    { freq: 170, ms: 120 },
  ],
  complete: [
    { freq: 523.25, ms: 55 },
    { freq: 659.25, ms: 55 },
    { freq: 783.99, ms: 55 },
    { freq: 1_046.5, ms: 130 },
  ],
};

/** A tiny 16-bit mono WAV. No asset files ship with the package. */
export function wavFor(name: SoundName): Buffer {
  const samples: number[] = [];
  for (const [index, note] of NOTES[name].entries()) {
    const count = Math.max(1, Math.round((SAMPLE_RATE * note.ms) / 1000));
    const attack = Math.max(1, Math.round(SAMPLE_RATE * 0.004));
    const release = Math.max(1, Math.round(SAMPLE_RATE * 0.012));
    for (let i = 0; i < count; i += 1) {
      const envelope = Math.min(1, i / attack, (count - i) / release);
      const value =
        Math.sin((2 * Math.PI * note.freq * i) / SAMPLE_RATE) *
        AMPLITUDE *
        Math.max(0, envelope);
      samples.push(Math.max(-1, Math.min(1, value)));
    }
    if (index < NOTES[name].length - 1) {
      const gap = Math.round((SAMPLE_RATE * GAP_MS) / 1000);
      for (let i = 0; i < gap; i += 1) samples.push(0);
    }
  }
  const dataSize = samples.length * 2;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write("RIFF", 0, "ascii");
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write("WAVE", 8, "ascii");
  buffer.write("fmt ", 12, "ascii");
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(SAMPLE_RATE, 24);
  buffer.writeUInt32LE(SAMPLE_RATE * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36, "ascii");
  buffer.writeUInt32LE(dataSize, 40);
  samples.forEach((sample, index) => {
    buffer.writeInt16LE(Math.round(sample * 32767), 44 + index * 2);
  });
  return buffer;
}

export function soundFile(name: SoundName): string {
  const dir = path.join(os.tmpdir(), "helix-grow-sounds");
  const file = path.join(dir, `${name}.wav`);
  if (!fs.existsSync(file) || fs.statSync(file).size <= 44) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, wavFor(name), { mode: 0o600 });
  }
  return file;
}

type Player = { command: string; args: string[] };

function playersFor(file: string): Player[] {
  if (process.platform === "darwin") {
    return [{ command: "afplay", args: [file] }];
  }
  if (process.platform === "win32") {
    const escaped = file.replace(/'/g, "''");
    return [
      {
        command: "powershell.exe",
        args: [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          `(New-Object Media.SoundPlayer '${escaped}').PlaySync()`,
        ],
      },
    ];
  }
  return [
    { command: "paplay", args: [file] },
    { command: "aplay", args: ["-q", file] },
    { command: "ffplay", args: ["-nodisp", "-autoexit", "-loglevel", "quiet", file] },
  ];
}

function tryPlay(player: Player): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      resolve(ok);
    };
    try {
      const child = spawn(player.command, player.args, {
        stdio: "ignore",
        detached: true,
      });
      child.once("error", () => finish(false));
      child.once("spawn", () => {
        child.unref();
        finish(true);
      });
    } catch {
      finish(false);
    }
  });
}

function bell(): void {
  try {
    process.stdout.write("\x07");
  } catch {
    // no terminal
  }
}

/** Fire-and-forget. Never blocks the UI and never throws. */
export function playSound(name: SoundName, enabled: boolean): void {
  if (!enabled) return;
  if (process.env.CI || process.env.GROW_NO_SOUND === "1") return;
  let file: string;
  try {
    file = soundFile(name);
  } catch {
    bell();
    return;
  }
  void (async () => {
    for (const player of playersFor(file)) {
      if (await tryPlay(player)) return;
    }
    bell();
  })();
}

import { useEffect, useState } from "react";
import { useStdout } from "ink";

/** A frame counter for spinners, shimmers, and elapsed-time labels. */
export function useTick(ms: number, enabled = true): number {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!enabled || ms <= 0) return;
    const id = setInterval(() => setTick((value) => value + 1), ms);
    return () => clearInterval(id);
  }, [ms, enabled]);
  return tick;
}

export function useTerminalSize(): { columns: number; rows: number } {
  const { stdout } = useStdout();
  const stream = stdout as NodeJS.WriteStream;
  const [size, setSize] = useState({
    columns: stream.columns ?? 80,
    rows: stream.rows ?? 24,
  });
  useEffect(() => {
    const update = () =>
      setSize({ columns: stream.columns ?? 80, rows: stream.rows ?? 24 });
    update();
    stream.on("resize", update);
    return () => {
      stream.off("resize", update);
    };
  }, [stream]);
  return size;
}

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

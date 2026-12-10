export const C = {
  cyan: "#22d3ee",
  blue: "#60a5fa",
  violet: "#a78bfa",
  pink: "#f472b6",
  green: "#34d399",
  amber: "#fbbf24",
  red: "#fb7185",
  text: "#e2e8f0",
  muted: "#94a3b8",
  dim: "#64748b",
  border: "#334155",
  panel: "#0f172a",
  highlight: "#67e8f9",
} as const;

export const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"] as const;

export const STATUS: Record<string, { label: string; color: string }> = {
  ready: { label: "ready", color: C.green },
  thin: { label: "thin", color: C.amber },
  blocked: { label: "blocked", color: C.red },
  live: { label: "live", color: C.violet },
};

export const IMPLEMENTATION: Record<string, { label: string; color: string }> = {
  implemented: { label: "implemented", color: C.blue },
  pr_open: { label: "PR open", color: C.cyan },
  merged: { label: "merged", color: C.green },
  pr_closed: { label: "PR closed", color: C.red },
  failed: { label: "failed", color: C.red },
};

export function statusOf(status: string): { label: string; color: string } {
  return STATUS[status.toLowerCase()] ?? { label: status, color: C.muted };
}

export function implementationOf(status: string): { label: string; color: string } {
  return IMPLEMENTATION[status.toLowerCase()] ?? { label: status, color: C.muted };
}

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import type { ImplementationPlan, PlanEdit } from "./plan.js";
import { scanRepoEvidence } from "./repo-scan.js";
import type { RunTrace } from "./trace.js";

export type AnchorResolution =
  | { ok: true; index: number; end: number }
  | { ok: false; reason: string };

const BANNED_EDIT_PATHS = [
  /(^|\/)\.helix(\/|$)/,
  /(^|\/)\.env(?:\.|$)/,
  /(^|\/)(?:package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?)$/,
];

/** Whether a repo-relative edit path is safe for deterministic application. */
export function isSafeEditPath(file: string): boolean {
  const normalized = file.replace(/\\/g, "/").trim();
  if (!normalized) return false;
  if (normalized.startsWith("/")) return false;
  // Reject traversal segments exactly; a substring check wrongly rejects
  // legitimate Next.js catch-all directories such as [[...step]].
  if (normalized.split("/").some((segment) => segment === "..")) return false;
  return !BANNED_EDIT_PATHS.some((pattern) => pattern.test(normalized));
}

/**
 * Root dependency edits are owned by the CLI's deterministic SDK step
 * (provider removal + helix-cauldron insertion). Plans from the model may still
 * carry package.json edits whose anchors disappear once that step runs.
 */
export function isCliOwnedEditPath(file: string): boolean {
  return file.replace(/\\/g, "/").trim() === "package.json";
}

function normalizeContent(text: string): { content: string; crlf: boolean } {
  if (text.includes("\r\n")) {
    return { content: text.replace(/\r\n/g, "\n"), crlf: true };
  }
  return { content: text, crlf: false };
}

function restoreLineEndings(text: string, crlf: boolean): string {
  return crlf ? text.replace(/\n/g, "\r\n") : text;
}

/** Resolve one edit anchor in normalized LF content. Missing/ambiguous fails. */
export function resolveEditAnchor(content: string, edit: Pick<PlanEdit, "anchor" | "occurrence">): AnchorResolution {
  const anchor = String(edit.anchor ?? "");
  if (!anchor) return { ok: false, reason: "anchor must be a non-empty string" };
  const indices: number[] = [];
  let from = 0;
  while (from <= content.length) {
    const found = content.indexOf(anchor, from);
    if (found < 0) break;
    indices.push(found);
    from = found + Math.max(1, anchor.length);
  }
  if (indices.length === 0) {
    return { ok: false, reason: `anchor not found: ${JSON.stringify(anchor)}` };
  }
  const occurrence = edit.occurrence;
  if (occurrence !== undefined) {
    if (!Number.isInteger(occurrence) || occurrence < 1) {
      return { ok: false, reason: "occurrence must be a positive integer" };
    }
    if (occurrence > indices.length) {
      return {
        ok: false,
        reason: `anchor occurrence ${occurrence} requested but only ${indices.length} match(es) found`,
      };
    }
    const index = indices[occurrence - 1];
    return { ok: true, index, end: index + anchor.length };
  }
  if (indices.length > 1) {
    return {
      ok: false,
      reason: `anchor is ambiguous (${indices.length} matches); set occurrence`,
    };
  }
  return { ok: true, index: indices[0], end: indices[0] + anchor.length };
}

function lineStartAt(content: string, index: number): number {
  const prior = content.lastIndexOf("\n", Math.max(0, index - 1));
  return prior < 0 ? 0 : prior + 1;
}

function lineEndAt(content: string, index: number): number {
  const next = content.indexOf("\n", index);
  return next < 0 ? content.length : next;
}

function lineIndent(content: string, lineStart: number): string {
  const line = content.slice(lineStart, lineEndAt(content, lineStart));
  return /^[ \t]*/.exec(line)?.[0] ?? "";
}

function applySingleEdit(content: string, edit: PlanEdit): { ok: true; content: string } | { ok: false; reason: string } {
  const resolved = resolveEditAnchor(content, edit);
  if (!resolved.ok) return resolved;
  const text = String(edit.text ?? "");
  if (edit.op !== "remove" && !text.trim()) {
    return { ok: false, reason: "edit text must be non-empty" };
  }
  if (edit.op === "replace") {
    return {
      ok: true,
      content: `${content.slice(0, resolved.index)}${text}${content.slice(resolved.end)}`,
    };
  }
  if (edit.op === "remove") {
    const lineStart = lineStartAt(content, resolved.index);
    const lineEnd = lineEndAt(content, resolved.index);
    const line = content.slice(lineStart, lineEnd);
    const anchor = String(edit.anchor ?? "");
    if (line.trim() === anchor.trim()) {
      const through = lineEnd < content.length ? lineEnd + 1 : lineEnd;
      return {
        ok: true,
        content: `${content.slice(0, lineStart)}${content.slice(through)}`,
      };
    }
    return {
      ok: true,
      content: `${content.slice(0, resolved.index)}${content.slice(resolved.end)}`,
    };
  }
  const anchorLineStart = lineStartAt(content, resolved.index);
  const anchorLineEnd = lineEndAt(content, resolved.index);
  const indent = lineIndent(content, anchorLineStart);
  if (edit.op === "insert_after") {
    const remainder = content.slice(resolved.end, anchorLineEnd).trim();
    const insertAt = remainder.length === 0 ? anchorLineEnd : resolved.end;
    return {
      ok: true,
      content: `${content.slice(0, insertAt)}\n${indent}${text}${content.slice(insertAt)}`,
    };
  }
  if (edit.op === "insert_before") {
    const atLineStart = content
      .slice(anchorLineStart, resolved.index)
      .trim().length === 0;
    const insertAt = atLineStart ? anchorLineStart : resolved.index;
    const prefix = atLineStart ? `${indent}${text}\n` : `${text}\n${indent}`;
    return {
      ok: true,
      content: `${content.slice(0, insertAt)}${prefix}${content.slice(insertAt)}`,
    };
  }
  return { ok: false, reason: `unsupported edit operation: ${String((edit as { op?: unknown }).op)}` };
}

/**
 * Validate edit specs against a current file snapshot without writing anything.
 * Used by plan validation and by the applier.
 */
export function validateEditAgainstDir(
  dir: string,
  edit: PlanEdit,
): string | null {
  if (!isSafeEditPath(edit.file)) return `unsafe edit path: ${edit.file}`;
  const full = path.resolve(dir, edit.file);
  if (!full.startsWith(path.resolve(dir) + path.sep)) return `edit path escapes repo: ${edit.file}`;
  if (!fs.existsSync(full)) return `edit file not found: ${edit.file}`;
  let raw: string;
  try {
    raw = fs.readFileSync(full, "utf8");
  } catch (err) {
    return `cannot read edit file ${edit.file}: ${err instanceof Error ? err.message : String(err)}`;
  }
  if (edit.baseSha256) {
    const actual = cryptoHash(raw);
    if (actual !== edit.baseSha256) return `baseSha256 mismatch for ${edit.file}`;
  }
  const { content } = normalizeContent(raw);
  const resolved = resolveEditAnchor(content, edit);
  if (!resolved.ok) return `${edit.file}: ${resolved.reason}`;
  return null;
}

function cryptoHash(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export type ApplyEditsResult = {
  ok: boolean;
  applied: string[];
  skipped: string[];
  changedFiles: string[];
  errors: string[];
};

export function applyPlanEdits(input: {
  dir: string;
  implementation: ImplementationPlan;
  appliedEditIds?: readonly string[];
  trace?: RunTrace;
  onApplied?: (id: string) => void;
}): ApplyEditsResult {
  const appliedSet = new Set(input.appliedEditIds ?? []);
  const edits = [...(input.implementation.edits ?? [])];
  const byFile = new Map<string, PlanEdit[]>();
  for (const edit of edits) {
    const list = byFile.get(edit.file) ?? [];
    list.push(edit);
    byFile.set(edit.file, list);
  }
  const originals = new Map<string, { raw: string; crlf: boolean; content: string }>();
  const results: ApplyEditsResult = {
    ok: true,
    applied: [],
    skipped: [],
    changedFiles: [],
    errors: [],
  };
  input.trace?.event("edits_started", {
    strategy: input.implementation.strategy,
    edits: edits.length,
    files: byFile.size,
    alreadyApplied: appliedSet.size,
  });
  try {
    for (const [file, fileEdits] of byFile) {
      if (!isSafeEditPath(file)) {
        results.errors.push(`unsafe edit path: ${file}`);
        continue;
      }
      const full = path.resolve(input.dir, file);
      if (!full.startsWith(path.resolve(input.dir) + path.sep)) {
        results.errors.push(`edit path escapes repo: ${file}`);
        continue;
      }
      if (!fs.existsSync(full)) {
        results.errors.push(`edit file not found: ${file}`);
        continue;
      }
      const raw = fs.readFileSync(full, "utf8");
      const normalized = normalizeContent(raw);
      originals.set(file, { raw, ...normalized });
      let working = normalized.content;
      const pending: Array<{ edit: PlanEdit; index: number }> = [];
      for (const edit of fileEdits) {
        if (appliedSet.has(edit.id)) {
          results.skipped.push(edit.id);
          continue;
        }
        const resolved = resolveEditAnchor(working, edit);
        if (!resolved.ok) {
          results.errors.push(`${edit.id} (${file}): ${resolved.reason}`);
          continue;
        }
        pending.push({ edit, index: resolved.index });
      }
      if (pending.length === 0) continue;
      // Apply from the end of the file backwards so earlier offsets stay valid.
      pending.sort((a, b) => b.index - a.index);
      for (const { edit } of pending) {
        const applied = applySingleEdit(working, edit);
        if (!applied.ok) {
          results.errors.push(`${edit.id} (${file}): ${applied.reason}`);
          continue;
        }
        working = applied.content;
      }
      if (results.errors.length > 0) {
        // Roll back the in-memory edit for this file.
        working = normalized.content;
        continue;
      }
      if (working !== normalized.content) {
        fs.writeFileSync(full, restoreLineEndings(working, normalized.crlf), "utf8");
        results.changedFiles.push(file);
      }
      for (const { edit } of pending) {
        results.applied.push(edit.id);
        input.onApplied?.(edit.id);
        input.trace?.event("edit_applied", {
          id: edit.id,
          event: edit.event ?? null,
          file: edit.file,
          kind: edit.kind,
          op: edit.op,
        });
      }
    }
  } finally {
    if (results.errors.length > 0) {
      // Restore every changed file atomically on any failure.
      for (const file of results.changedFiles) {
        const original = originals.get(file);
        if (original) fs.writeFileSync(path.resolve(input.dir, file), original.raw, "utf8");
      }
      results.changedFiles = [];
      results.ok = false;
      input.trace?.event("edit_failed", { errors: results.errors });
    } else {
      input.trace?.event("edits_completed", {
        applied: results.applied.length,
        skipped: results.skipped.length,
        changedFiles: results.changedFiles,
      });
    }
  }
  return results;
}

/** Compare migration inventory event names against the post-edit source scan. */
export function verifyMigrationInventory(
  dir: string,
  inventory: readonly { name: string }[],
): { ok: boolean; existingEvents: number; missing: string[] } {
  const names = [...new Set(inventory.map((item) => String(item?.name ?? "").trim()).filter(Boolean))];
  if (names.length === 0) return { ok: true, existingEvents: 0, missing: [] };
  const evidence = scanRepoEvidence(dir);
  const present = new Set(evidence.existingCalls.map((call) => call.name));
  const missing = names.filter((name) => !present.has(name));
  return { ok: missing.length === 0, existingEvents: names.length, missing };
}

/** Collect all change size for a plan (used by trace/report). */
export function planEditFileCount(implementation: ImplementationPlan): number {
  return new Set((implementation.edits ?? []).map((edit) => edit.file)).size;
}

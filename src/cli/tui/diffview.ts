/**
 * Readable unified-diff rendering for approval previews.
 *
 * A one-line `+3 -1` does not tell a human what they are approving, and a raw
 * diff dump is unreadable inside a prompt. This module renders a bounded,
 * numbered hunk view: real old/new line numbers, colour for intent, a width
 * that respects the terminal, and an explicit "N more lines" marker instead of
 * silently truncating evidence.
 */

import { style } from "../coder/style.ts";
import { diffStats, unifiedDiff } from "../../util/unified-diff.ts";
import { fitAnsi, displayWidth } from "./width.ts";

export { unifiedDiff, diffStats };
export type { DiffStats } from "../../util/unified-diff.ts";

export interface DiffRenderOptions {
  /** Total terminal width. */
  width?: number;
  /** Maximum body rows (hunk lines), excluding the header. Default 24. */
  maxLines?: number;
  /** Show old/new line-number gutters (default true). */
  numbers?: boolean;
}

export interface RenderedDiff {
  lines: string[];
  added: number;
  removed: number;
  /** Body rows omitted by `maxLines`. */
  hidden: number;
}

const HUNK_RE = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

/**
 * Render a unified diff. The result is already styled (colours obey the coder
 * style module) and already clipped to `width`, so callers only indent.
 */
export function renderDiff(patch: string, options: DiffRenderOptions = {}): RenderedDiff {
  const width = Math.max(24, options.width ?? 80);
  const maxLines = Math.max(1, options.maxLines ?? 24);
  const numbers = options.numbers !== false;
  const all = patch.split("\n").filter((l, i, arr) => !(i === arr.length - 1 && l === ""));
  const stats = diffStats(patch);

  const body: string[] = [];
  let oldNo = 0;
  let newNo = 0;
  let gutter = 4;

  // Size the gutter from the largest line number the hunks can reach.
  for (const line of all) {
    const hunk = HUNK_RE.exec(line);
    if (!hunk) continue;
    oldNo = Number(hunk[1]);
    newNo = Number(hunk[2]);
    const span = Math.max(oldNo, newNo);
    gutter = Math.max(gutter, String(span).length);
  }
  oldNo = 0;
  newNo = 0;
  for (const line of all) {
    if (line.startsWith("---") || line.startsWith("+++") || line.startsWith("diff ") || line.startsWith("index ")) {
      continue;
    }
    const hunk = HUNK_RE.exec(line);
    if (hunk) {
      oldNo = Number(hunk[1]);
      newNo = Number(hunk[2]);
      body.push(fitAnsi(style.cyan(line), width));
      continue;
    }
    if (line.startsWith("\\")) {
      body.push(fitAnsi(style.dim(`     ${line}`), width));
      continue;
    }
    const marker = line[0] ?? " ";
    const text = line.slice(1);
    if (marker === "+") {
      const num = numbers ? `${" ".repeat(gutter)} ${String(newNo).padStart(gutter)} ` : "";
      body.push(fitAnsi(`${style.dim(num)}${style.green(`+${text}`)}`, width));
      newNo++;
      continue;
    }
    if (marker === "-") {
      const num = numbers ? `${String(oldNo).padStart(gutter)} ${" ".repeat(gutter)} ` : "";
      body.push(fitAnsi(`${style.dim(num)}${style.red(`-${text}`)}`, width));
      oldNo++;
      continue;
    }
    if (marker === " " || line === "") {
      const num = numbers ? `${String(oldNo).padStart(gutter)} ${String(newNo).padStart(gutter)} ` : "";
      body.push(fitAnsi(`${style.dim(num)}${style.dim(text)}`, width));
      oldNo++;
      newNo++;
      continue;
    }
    body.push(fitAnsi(style.dim(line), width));
  }

  const shown = body.slice(0, maxLines);
  const hidden = Math.max(0, body.length - shown.length);
  if (hidden > 0) {
    shown.push(style.dim(`  … ${hidden} more diff line${hidden === 1 ? "" : "s"} (press d for the full diff)`));
  }
  return { lines: shown, added: stats.added, removed: stats.removed, hidden };
}

/** Two-tone stat with a compact bar: used in approval headers and summaries. */
export function statLine(patch: string): string {
  const { added, removed } = diffStats(patch);
  if (added === 0 && removed === 0) return style.dim("no textual change");
  return `${style.green(`+${added}`)} ${style.red(`−${removed}`)}`;
}

/** Width-aware single-line file header for a diff. */
export function diffHeader(path: string, patch: string, width: number): string {
  const stat = statLine(patch);
  const left = `${style.bold(path)}  ${stat}`;
  return fitAnsi(left, width);
}

/** Plain-text length helper for callers that pre-reserve rows. */
export function diffRows(patch: string, maxLines = 24): number {
  const body = patch.split("\n").filter((l) => l !== "").length;
  return Math.min(body, maxLines) + (body > maxLines ? 1 : 0);
}

/** True when the patch has any visible content. */
export function hasDiff(patch: string): boolean {
  return patch.trim().length > 0 && diffStats(patch).added + diffStats(patch).removed > 0;
}

/** Indent every rendered row by `spaces` (for boxed panels). */
export function indentDiff(lines: readonly string[], spaces = 2): string[] {
  const prefix = " ".repeat(spaces);
  return lines.map((line) => `${prefix}${line}`);
}

/** Visible width of a rendered diff row (for tests and panel sizing). */
export function rowWidth(line: string): number {
  return displayWidth(line);
}

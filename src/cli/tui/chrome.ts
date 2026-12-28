/**
 * Pure painter functions for the coding-agent TUI's live region.
 *
 * Kept out of `app.ts` so the composer, command menu and caret can be tested
 * without a terminal or an engine: rows in, rows out.
 */

import { style } from "../coder/style.ts";
import type { SlashCommand } from "./commands.ts";
import type { LineEditor } from "./editor.ts";
import { composerHint } from "./status.ts";
import { displayWidth, fitAnsi } from "./width.ts";

/** Inverse-video caret at a cell column (never splits a wide glyph). */
export function caretAt(row: string, col: number): string {
  let used = 0;
  let index = 0;
  for (const char of row) {
    const w = displayWidth(char);
    // A caret inside a double-width glyph highlights the whole glyph.
    if (col < used + w) {
      return `${row.slice(0, index)}\x1b[7m${char}\x1b[27m${row.slice(index + char.length)}`;
    }
    used += w;
    index += char.length;
  }
  return `${row}\x1b[7m \x1b[27m`;
}

export interface ComposerOptions {
  width: number;
  /** Terminal rows available for the whole live block. */
  availableRows: number;
  focused: boolean;
  placeholder?: string;
}

/**
 * Composer rows: `❯ ` on the first row, two spaces on continuations, a visual
 * caret, and a window over the buffer so a pathological paste cannot push the
 * status line off the screen.
 */
export function renderComposerRows(editor: LineEditor, options: ComposerOptions): string[] {
  const width = Math.max(20, options.width);
  const contentWidth = Math.max(10, width - 2);
  const layout = editor.layout(contentWidth);
  const maxRows = Math.max(3, Math.min(10, options.availableRows));
  let start = 0;
  if (layout.rows.length > maxRows) start = Math.max(0, Math.min(layout.caretRow - maxRows + 1, layout.rows.length - maxRows));
  const visible = layout.rows.slice(start, start + maxRows);
  const caretRow = layout.caretRow - start;
  const rows: string[] = [];
  if (start > 0) rows.push(style.dim(`  … ${start} earlier line${start === 1 ? "" : "s"}`));
  for (let i = 0; i < visible.length; i++) {
    const prefix = i === 0 && start === 0 ? style.cyan(style.bold("❯ ")) : "  ";
    const row = visible[i] ?? "";
    if (editor.isEmpty && i === 0) {
      rows.push(`${prefix}${style.dim(options.placeholder ?? "Ask xr to build, fix or explain something…")}`);
      continue;
    }
    rows.push(`${prefix}${i === caretRow && options.focused ? caretAt(row, layout.caretCol) : row}`);
  }
  if (start + maxRows < layout.rows.length) rows.push(style.dim(`  … ${layout.rows.length - start - maxRows} more line(s)`));
  if (options.focused) rows.push(composerHint(width));
  return rows;
}

/** Slash-command suggestion rows. */
export function renderMenuRows(menu: readonly SlashCommand[], index: number, width: number): string[] {
  const selectedIndex = Math.max(0, Math.min(index, menu.length - 1));
  return menu.map((cmd, i) => {
    const usage = `${cmd.name}${cmd.args ? ` ${cmd.args}` : ""}`;
    const selected = i === selectedIndex;
    const marker = selected ? style.cyan(style.bold("❯")) : " ";
    const name = selected ? style.bold(style.cyan(usage.padEnd(24))) : style.dim(usage.padEnd(24));
    return fitAnsi(`  ${marker} ${name}${style.dim(cmd.description)}`, width);
  });
}

/**
 * A rule between the composer and the status line. Repainted every frame, so it
 * also acts as a visual anchor when the transcript is long.
 */
export function rule(width: number): string {
  return style.dim("─".repeat(Math.max(8, width)));
}

/** Canonical status ids read better with a verb; unknown labels pass through. */
export function statusLabelText(label: string): string {
  switch (label) {
    case "generating":
      return "generating";
    case "tool_running":
      return "running a tool";
    case "awaiting_approval":
      return "waiting for your approval";
    case "compacting_context":
      return "compacting context";
    case "provider_selection":
      return "selecting a provider";
    case "provider_ready":
      return "provider ready";
    case "finishing":
      return "finishing";
    case "budget_stopped":
      return "budget stop";
    case "unpriced_stopped":
      return "unpriced model";
    default:
      if (label.startsWith("tool_running: ")) return `running ${label.slice("tool_running: ".length)}`;
      return label;
  }
}

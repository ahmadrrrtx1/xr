/**
 * Approval previews for the coding-agent TUI.
 *
 * Approval is the highest-stakes moment in the CLI: the user is about to let an
 * agent write a file or run a command. The panel therefore shows the concrete
 * subject (path or command), a bounded diff or command detail, and — when the
 * policy flagged something dangerous — the reason, before any key is accepted.
 *
 * The decision itself stays in `src/cli/coder/permissions.ts`; this module only
 * renders it and defines which keys mean what, so the TUI cannot invent a
 * broader grant than the policy allows.
 */

import { style } from "../coder/style.ts";
import type { ApprovalInfo } from "../coder/ui.ts";
import type { ActionKind } from "../coder/permissions.ts";
import { renderDiff, statLine } from "./diffview.ts";
import { displayWidth, fitAnsi } from "./width.ts";

const CHOICES: Record<string, readonly string[]> = {
  edit: ["y", "n", "a", "d", "v"],
  shell: ["y", "n", "a", "d", "k"],
  read: ["y", "n", "a", "d"],
  network: ["y", "n", "a", "d"],
  other: ["y", "n", "a", "d"],
};

const FALLBACK: Record<string, string> = { edit: "y", shell: "n", read: "n", network: "n", other: "n" };

const MEANING: Record<string, string> = {
  y: "approve once",
  n: "deny",
  a: "always this session",
  d: "full diff / details",
  v: "edit in $EDITOR",
  k: "stop the turn",
};

export function approvalKeys(kind: ActionKind, allowDiff: boolean): string[] {
  const base = CHOICES[kind] ?? CHOICES.other!;
  return allowDiff ? [...base] : base.filter((k) => k !== "d");
}

export function approvalFallback(kind: ActionKind): string {
  return FALLBACK[kind] ?? "n";
}

/** `[y] approve once  [n] deny  …` for the line under the panel. */
export function renderChoiceHints(kind: ActionKind, allowDiff: boolean, width: number): string {
  const keys = approvalKeys(kind, allowDiff);
  const parts = keys.map((k) => `${style.bold(`[${k}]`)} ${style.dim(MEANING[k] ?? k)}`);
  return fitAnsi(parts.join("  "), Math.max(20, width));
}

function boxed(title: string, body: readonly string[], width: number, tone: "warn" | "danger" | "info"): string[] {
  const w = Math.max(28, Math.min(width, 100));
  const inner = w - 4;
  const paint = tone === "danger" ? style.red : tone === "warn" ? style.yellow : style.cyan;
  const head = `─ ${title} `;
  const headW = displayWidth(head);
  const top = `╭${paint(head)}${style.dim("─".repeat(Math.max(0, w - 2 - headW)))}${style.dim("╮")}`;
  const bottom = style.dim(`╰${"─".repeat(Math.max(0, w - 2))}╯`);
  const rows = body.map((row) => {
    const clipped = fitAnsi(row, inner);
    const pad = " ".repeat(Math.max(0, inner - displayWidth(clipped)));
    return `${style.dim("│")} ${clipped}${pad} ${style.dim("│")}`;
  });
  return [fitAnsi(top, w), ...rows, bottom];
}

export interface ApprovalPanelOptions {
  width: number;
  /** Body rows available for the diff preview (default 16). */
  maxDiffLines?: number;
}

/**
 * The approval panel. For edits it is a numbered diff; for shell commands it is
 * the exact command plus the dangerous-command reason when one applies.
 */
export function renderApprovalPanel(info: ApprovalInfo, options: ApprovalPanelOptions): string[] {
  const width = Math.max(28, Math.min(options.width, 100));
  const inner = width - 4;
  const kind = info.kind;
  const lines: string[] = [];

  if (kind === "edit") {
    const stat = info.preview ? statLine(info.preview) : style.dim("new file");
    lines.push(`${style.bold(info.subject)}  ${stat}  ${style.dim(info.tool)}`);
    if (info.preview) {
      lines.push(...renderDiff(info.preview, { width: inner, maxLines: options.maxDiffLines ?? 16 }).lines);
    } else {
      lines.push(style.dim("(no textual preview available — review the path carefully)"));
    }
    return boxed("Approve edit", lines, width, info.decision.dangerous ? "danger" : "warn");
  }

  if (kind === "shell") {
    for (const commandLine of info.subject.split("\n")) {
      lines.push(style.bold(`$ ${commandLine}`));
    }
    if (info.decision.dangerous) {
      lines.push(style.red(`⚠ dangerous: ${info.decision.dangerous}`));
      lines.push(style.dim("this always needs a human, even with auto-approval"));
    } else {
      lines.push(style.dim(`reason: ${info.decision.reason}`));
    }
    return boxed("Approve command", lines, width, info.decision.dangerous ? "danger" : "warn");
  }

  lines.push(style.bold(info.subject || info.tool));
  lines.push(style.dim(`reason: ${info.decision.reason}`));
  return boxed(`Approve ${kind}`, lines, width, "info");
}

/** Single-line summary used before the panel is opened (JSON/log parity). */
export function approvalSummary(info: ApprovalInfo): string {
  const subject = info.subject || info.tool;
  return `${info.kind} ${subject}`.trim();
}

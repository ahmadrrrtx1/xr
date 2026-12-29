/**
 * Status chrome for the coding-agent TUI: the always-visible line under the
 * composer and the busy line that replaces it during a turn.
 *
 * Everything here is a pure function of state (`StatusState` in, string out) so
 * token/cost truthfulness is testable: the numbers come from engine `usage`
 * events, never from a local guess.
 */

import { style } from "../coder/style.ts";
import { modePaint } from "../../ui/primitives.ts";
import { displayWidth, fitAnsi } from "./width.ts";

export interface StatusState {
  model?: string;
  provider?: string;
  /** Engine mode — the CLI runs the agent loop. */
  mode?: "agent" | "plan" | "ask";
  /** Approval policy currently in force. */
  approvals: "default" | "auto-edit" | "yolo";
  cwd: string;
  branch?: string;
  dirtyFiles?: number;
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number;
  budgetUsd?: number;
  dryRun?: boolean;
  busy?: boolean;
  /** Human status from the canonical vocabulary (`runStatusLabel`). */
  label?: string;
  elapsedMs?: number;
  spinner?: number;
}

export function formatTokens(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return "0 tok";
  if (tokens < 1000) return `${tokens} tok`;
  if (tokens < 1_000_000) {
    const k = tokens / 1000;
    return `${k < 10 ? k.toFixed(1) : Math.round(k)}k tok`;
  }
  return `${(tokens / 1_000_000).toFixed(2)}M tok`;
}

export function formatUsd(usd: number): string {
  if (!Number.isFinite(usd) || usd <= 0) return "$0";
  if (usd < 0.1) {
    // Sub-cent spend is the normal case for a short turn; two decimals would
    // round $0.0042 down to "$0.00" and read as free.
    const text = usd.toFixed(4).replace(/0+$/, "");
    return `$${text.endsWith(".") ? `${text}00` : text}`;
  }
  return `$${usd.toFixed(2)}`;
}

export function formatElapsed(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "0s";
  const total = Math.round(ms / 1000);
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}m${String(seconds).padStart(2, "0")}s`;
}

/** Compact the working directory against $HOME (never hides the folder name). */
export function displayCwd(cwd: string, home = process.env.HOME ?? process.env.USERPROFILE ?? ""): string {
  if (!home) return cwd;
  if (cwd === home) return "~";
  if (cwd.startsWith(`${home}/`) || cwd.startsWith(`${home}\\`)) return `~${cwd.slice(home.length)}`;
  return cwd;
}

/** Approval policy chip. Yolo is deliberately loud; auto-edit is amber. */
export function approvalChip(approvals: StatusState["approvals"]): string {
  if (approvals === "yolo") return style.red(style.bold("AUTO"));
  if (approvals === "auto-edit") return style.yellow("auto-edit");
  return style.dim("ask");
}

const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"] as const;

export function spinnerGlyph(frame: number): string {
  return SPINNER[((frame % SPINNER.length) + SPINNER.length) % SPINNER.length]!;
}

/**
 * The idle status line. Right-aligned spend/tokens win over low-priority left
 * chips when the terminal is narrow, so a number is never silently cut off.
 */
export function renderStatusBar(state: StatusState, width: number): string {
  const w = Math.max(20, width);
  const cwd = displayCwd(state.cwd);
  type Chip = { id: string; text: string };
  const chips: Chip[] = [
    { id: "brand", text: `${style.bold(style.cyan("xr"))} ${modePaint(state.mode ?? "agent")}` },
  ];
  if (state.model) chips.push({ id: "model", text: style.cyan(state.model) });
  if (state.provider) chips.push({ id: "provider", text: style.dim(state.provider) });
  chips.push({
    id: "branch",
    text: state.branch
      ? style.dim(`${state.branch}${state.dirtyFiles ? `*${state.dirtyFiles}` : ""}`)
      : style.dim(cwd),
  });
  if (state.dryRun) chips.push({ id: "dry", text: style.yellow("dry-run") });
  chips.push({ id: "approvals", text: approvalChip(state.approvals) });

  const tokens = (state.inputTokens ?? 0) + (state.outputTokens ?? 0);
  const right: string[] = [];
  if (tokens > 0) right.push(style.dim(formatTokens(tokens)));
  const cost = state.costUsd ?? 0;
  const budget = state.budgetUsd;
  right.push(
    style.dim(
      budget
        ? `${formatUsd(cost)}/${formatUsd(budget)}`
        : cost > 0
          ? `${formatUsd(cost)} est.`
          : "$0",
    ),
  );

  const separator = style.dim(" · ");
  const join = (parts: string[]) => parts.join(separator);
  const total = () => displayWidth(join(chips.map((c) => c.text))) + displayWidth(join(right)) + 2;
  // Drop low-priority context before clipping a number: branch, then provider,
  // then the dry-run badge. Model, spend/tokens and the approval chip stay.
  for (const id of ["branch", "provider", "dry"]) {
    if (total() <= w) break;
    const at = chips.findIndex((c) => c.id === id);
    if (at >= 0) chips.splice(at, 1);
  }
  const leftText = join(chips.map((c) => c.text));
  const rightText = join(right);
  const gap = Math.max(1, w - displayWidth(leftText) - displayWidth(rightText));
  return fitAnsi(`${leftText}${" ".repeat(gap)}${rightText}`, w);
}

/** The busy line that stands in for the composer while a turn is running. */
export function renderBusyLine(state: StatusState, width: number): string {
  const w = Math.max(20, width);
  const frame = spinnerGlyph(state.spinner ?? 0);
  const label = state.label?.trim() || "Working…";
  const parts = [`${style.cyan(frame)} ${style.bold(label)}`];
  if (state.elapsedMs !== undefined) parts.push(style.dim(formatElapsed(state.elapsedMs)));
  const tokens = (state.inputTokens ?? 0) + (state.outputTokens ?? 0);
  if (tokens > 0) parts.push(style.dim(formatTokens(tokens)));
  if ((state.costUsd ?? 0) > 0) parts.push(style.dim(`${formatUsd(state.costUsd!)} est.`));
  parts.push(style.dim("esc cancels"));
  return fitAnsi(parts.join(style.dim(" · ")), w);
}

/** Prompt marker for the composer's first row. */
export function composerPrompt(state: StatusState, focused: boolean): string {
  const mark = focused ? style.cyan(style.bold("❯")) : style.dim("❯");
  const hint = state.busy ? style.dim("…") : "";
  return `${mark} ${hint}`;
}

/** One-line hint under the composer when the user is new to the surface. */
export function composerHint(width: number): string {
  return fitAnsi(
    style.dim("enter send · ctrl+j newline · / commands · @file context · ctrl+c cancel · ctrl+d quit"),
    Math.max(20, width),
  );
}

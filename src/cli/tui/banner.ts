/**
 * Startup banner for the coding-agent TUI.
 *
 * The banner answers the three questions a coder has before typing: what model
 * am I talking to, where am I, and what will it be allowed to do. Everything is
 * measured from real state (provider route, git, rules file, budget) — there is
 * no decorative "connected" claim here.
 */

import { style } from "../coder/style.ts";
import { displayCwd } from "./status.ts";
import { displayWidth, fitAnsi } from "./width.ts";

export interface BannerInput {
  version: string;
  provider?: string;
  model?: string;
  cwd: string;
  branch?: string;
  changedFiles?: number;
  projectKinds?: string[];
  fileCount?: number;
  rulesSource?: string;
  budgetUsd?: number;
  maxTokens?: number;
  approvals: "default" | "auto-edit" | "yolo";
  dryRun?: boolean;
  /** Printed when the surface was reached through a legacy route name. */
  legacyNotice?: string;
  /** Provider routing hint (e.g. a key exists but no provider was selected). */
  providerHint?: string;
}

function label(text: string): string {
  return style.dim(text.padEnd(9));
}

/** Rows of `label value` context, clipped to the terminal width. */
export function renderContextRows(input: BannerInput, width: number): string[] {
  const rows: string[] = [];
  const route = [input.provider, input.model].filter(Boolean).join("/");
  if (route) rows.push(`${label("model")}${style.cyan(route)}`);
  if (input.projectKinds?.length) rows.push(`${label("project")}${input.projectKinds.join(", ")}`);
  rows.push(`${label("cwd")}${displayCwd(input.cwd)}`);
  const git = input.branch
    ? `${input.branch}${input.changedFiles ? style.yellow(` · ${input.changedFiles} changed`) : style.dim(" · clean")}`
    : style.dim("not a git repository");
  rows.push(`${label("git")}${git}`);
  const contextParts: string[] = [];
  if (input.fileCount !== undefined) contextParts.push(`${input.fileCount} files`);
  if (input.rulesSource) contextParts.push(`rules ${input.rulesSource}`);
  if (contextParts.length) rows.push(`${label("context")}${contextParts.join(" · ")}`);
  const limits: string[] = [];
  if (input.budgetUsd !== undefined) limits.push(`${style.dim("$")}${input.budgetUsd} per task`);
  if (input.maxTokens !== undefined) limits.push(`${input.maxTokens} token cap`);
  limits.push(input.approvals === "yolo" ? style.red("auto-approve") : style.dim(`approvals ${input.approvals}`));
  if (input.dryRun) limits.push(style.yellow("dry-run"));
  rows.push(`${label("limits")}${limits.join(" · ")}`);
  return rows.map((row) => fitAnsi(row, Math.max(20, width)));
}

/**
 * The full banner: brand line, context rows, then a single hint line. The
 * trailing hint is the only copy the surface needs for discoverability.
 */
export function renderBanner(input: BannerInput, width: number): string[] {
  const w = Math.max(20, width);
  const lines: string[] = [];
  const title = `${style.bold(style.cyan("xr"))} ${style.dim(`v${input.version}`)}  ${style.bold("coding agent")}`;
  const rule = style.dim("─".repeat(Math.max(8, Math.min(w, 64))));
  lines.push("");
  lines.push(fitAnsi(title, w));
  lines.push(rule);
  lines.push(...renderContextRows(input, w));
  lines.push(rule);
  lines.push(
    fitAnsi(
      `${style.dim("Type a task.")} ${style.dim("@file")} adds context · ${style.dim("/")} commands · ${style.dim("?")} keys · ${style.dim("ctrl+d")} quit`,
      w,
    ),
  );
  if (input.legacyNotice) lines.push(fitAnsi(style.yellow(`› ${input.legacyNotice}`), w));
  if (input.providerHint) lines.push(fitAnsi(style.yellow(`⚠ ${input.providerHint}`), w));
  lines.push("");
  return lines;
}

/** Width the banner prefers, so a caller can reserve scrollback rows. */
export function bannerHeight(): number {
  return 9;
}

/** Visible width of the longest row (used by tests to assert no overflow). */
export function bannerWidth(lines: readonly string[]): number {
  return lines.reduce((max, line) => Math.max(max, displayWidth(line)), 0);
}

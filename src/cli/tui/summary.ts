/**
 * End-of-turn summary line(s) for the coding-agent TUI.
 *
 * A turn can stop for seven different reasons and can be partially successful
 * (a failed command may still have run). The summary states what happened —
 * counts, file names, refusals, spend — and never claims more than the engine
 * reported. Pure so the wording is testable.
 */

import { style } from "../coder/style.ts";
import type { TurnSummary } from "../coder/ui.ts";
import { formatTokens, formatUsd } from "./status.ts";

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** Parse `≈ $0.0042` (or plain text) out of an engine meter string. */
export function costFromMeter(meter: string | undefined): number | undefined {
  if (!meter) return undefined;
  const match = /≈\s*\$([0-9]+(?:\.[0-9]+)?)/.exec(meter);
  if (!match) return undefined;
  const value = Number(match[1]);
  return Number.isFinite(value) ? value : undefined;
}

/** Parse `12.4k tok` out of an engine meter string. */
export function tokensFromMeter(meter: string | undefined): number | undefined {
  if (!meter) return undefined;
  const match = /([0-9]+(?:\.[0-9]+)?)([kM])?\s*tok/.exec(meter);
  if (!match) return undefined;
  const value = Number(match[1]);
  if (!Number.isFinite(value)) return undefined;
  const unit = match[2];
  return Math.round(unit === "M" ? value * 1_000_000 : unit === "k" ? value * 1000 : value);
}

/**
 * Render the summary. `stopped` decides the mark: a clean finish is `✓`, a
 * cancelled turn is neutral, everything else is a warning — a budget stop or a
 * denied approval is not success.
 */
export function renderTurnSummary(s: TurnSummary): string[] {
  const parts: string[] = [];
  if (s.filesChanged.length) {
    const shown = s.filesChanged.slice(0, 3).join(", ");
    const more = s.filesChanged.length > 3 ? ` +${s.filesChanged.length - 3} more` : "";
    parts.push(`edited ${shown}${more}`);
  } else {
    parts.push("no files edited");
  }
  parts.push(s.commands.length ? `${plural(s.commands.length, "command")} ok` : "no commands run");
  if (s.commandsFailedOrBlocked?.length) {
    parts.push(style.yellow(`${plural(s.commandsFailedOrBlocked.length, "shell action")} failed/blocked`));
  }
  if (s.denied) parts.push(style.yellow(`${s.denied} denied`));
  if (s.dryRun) parts.push(style.yellow("dry-run: nothing written"));

  const tokens = (s.inputTokens ?? 0) + (s.outputTokens ?? 0) || tokensFromMeter(s.meter) || 0;
  const cost = costFromMeter(s.meter);
  if (tokens) parts.push(formatTokens(tokens));
  if (cost !== undefined) parts.push(`${formatUsd(cost)} est.`);

  const mark =
    s.stopped === "done"
      ? s.commandsFailedOrBlocked?.length || s.denied
        ? style.yellow("!")
        : style.green("✓")
      : s.stopped === "cancelled"
        ? style.dim("•")
        : style.yellow("!");

  const lines = [`${mark} ${style.dim(parts.join(" · "))}`];
  if (s.stopped !== "done") {
    const why =
      s.stopped === "cancelled"
        ? "cancelled"
        : s.stopped === "budget"
          ? "stopped by the budget governor"
          : s.stopped === "unpriced"
            ? "stopped: the model has no known price"
            : s.stopped === "max_steps"
              ? "stopped at the step limit"
              : s.stopped === "approval"
                ? "stopped waiting for approval"
                : s.stopped;
    lines.push(style.yellow(`  ${why}`));
  }
  return lines;
}

/** Compact one-line usage for `/cost`. */
export function renderCostReport(input: {
  turns: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  budgetUsd?: number;
  lastMeter?: string;
}): string[] {
  const lines = [
    `${style.bold("session")}  ${plural(input.turns, "turn")} · ${formatTokens(input.inputTokens + input.outputTokens)} (${input.inputTokens} in / ${input.outputTokens} out)`,
    `${style.bold("spend")}    ${formatUsd(input.costUsd)} estimated${input.budgetUsd !== undefined ? ` · cap ${formatUsd(input.budgetUsd)} per task` : ""}`,
  ];
  if (input.lastMeter) lines.push(`${style.bold("engine")}   ${style.dim(input.lastMeter)}`);
  lines.push(style.dim("estimates come from the engine's cost governor; your provider invoice is authoritative"));
  return lines;
}

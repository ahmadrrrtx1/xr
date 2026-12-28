/**
 * `CoderUI` implementation for the interactive TUI.
 *
 * The engine emits canonical stream events; this renderer turns them into
 * transcript lines above the live composer. It never decides policy, never
 * touches the engine directly and never writes to stdout on its own — the host
 * owns the terminal so there is exactly one writer.
 */

import { style } from "../coder/style.ts";
import type { ApprovalInfo, CoderUI, ToolFailureInfo, TurnSummary } from "../coder/ui.ts";
import { fitAnsi } from "./width.ts";
import { diffHeader, renderDiff } from "./diffview.ts";
import { renderTurnSummary } from "./summary.ts";
import { StreamRenderer, type StreamSink } from "./stream.ts";

export interface TuiHost {
  width(): number;
  /** Print committed lines above the live region. */
  print(lines: string[]): void;
  /** Replace the open streamed line. */
  partial(text: string): void;
  /** Finish the open streamed line. */
  commitPartial(text?: string): void;
  /** Update the live status label (null clears it). */
  setStatus(label: string | null): void;
  /** Open the approval panel and resolve the user's single-key choice. */
  askApproval(info: ApprovalInfo, allowDiff: boolean): Promise<string>;
  /** Fold engine-reported usage into the session totals shown in the status line. */
  onUsage(input: number, output: number, usd?: number): void;
  /** Drop live per-turn counters once the engine has settled the turn. */
  resetUsage(): void;
}

function str(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === null || value === undefined) return "";
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/** Compact glyph line for read-only tool activity (edits/commands have panels). */
export function toolLine(tool: string, args: Record<string, unknown>): string | null {
  const dim = style.dim;
  switch (tool) {
    case "read_file":
      return `${style.cyan("◆")} ${dim(`read ${str(args.path)}`)}`;
    case "list_dir":
      return `${style.cyan("◆")} ${dim(`ls ${str(args.path) || "."}`)}`;
    case "search_code":
      return `${style.cyan("◆")} ${dim(`search “${str(args.pattern)}”${args.path ? ` in ${str(args.path)}` : ""}`)}`;
    case "fetch_url":
      return `${style.cyan("◆")} ${dim(`fetch ${str(args.url)}`)}`;
    case "web_search":
      return `${style.cyan("◆")} ${dim(`web “${str(args.query)}”`)}`;
    default:
      return null;
  }
}

export class TuiRenderer implements CoderUI {
  readonly canPrompt = true;
  private readonly stream = new StreamRenderer();
  private readonly sink: StreamSink;
  /** True while the viewport holds an unfinished streamed line. */
  private partialOpen = false;

  constructor(private readonly host: TuiHost) {
    this.sink = {
      line: (text) => {
        // A finished line supersedes the open partial instead of duplicating it.
        if (this.partialOpen) {
          this.host.commitPartial(text);
          this.partialOpen = false;
        } else {
          this.host.print([text]);
        }
      },
      partial: (text) => {
        this.host.partial(text);
        this.partialOpen = true;
      },
    };
  }

  banner(lines: string[]): void {
    this.host.print(lines.map((line) => style.dim(line)));
  }

  notice(message: string, level: "info" | "warn" | "error" = "info"): void {
    this.flushStream();
    const width = this.host.width();
    const marker = level === "error" ? style.red("✕") : level === "warn" ? style.yellow("⚠") : style.dim("›");
    const rows = message.split("\n");
    this.host.print(
      rows.map((row, i) =>
        fitAnsi(i === 0 ? `${marker} ${level === "info" ? style.dim(row) : row}` : style.dim(`  ${row}`), width),
      ),
    );
  }

  thinking(): void {
    this.host.setStatus("thinking");
  }

  status(label: string): void {
    this.host.setStatus(label);
  }

  usage(info: { inputTokens: number; outputTokens: number; usd?: number }): void {
    this.host.onUsage(info.inputTokens, info.outputTokens, info.usd);
  }

  token(text: string): void {
    this.stream.push(text, this.sink);
  }

  toolCall(_id: string, tool: string, args: Record<string, unknown>): void {
    this.flushStream();
    const line = toolLine(tool, args);
    if (line) this.host.print([fitAnsi(line, this.host.width())]);
  }

  toolResult(_id: string, tool: string, ok: boolean, text: string, failure?: ToolFailureInfo): void {
    this.flushStream();
    const width = this.host.width();
    if (!ok) {
      const first = text.split("\n")[0] ?? "failed";
      this.host.print([fitAnsi(`${style.red("✕")} ${style.dim(`${tool}: ${first}`)}`, width)]);
      if (failure) this.host.print([fitAnsi(style.dim(`    ${failure.reason} — ${failure.next}`), width)]);
      return;
    }
    if (tool === "shell") {
      const lines = text.split("\n").filter((l, i, all) => !(i === all.length - 1 && l === ""));
      if (lines.length === 0) return;
      const shown = lines.slice(-16);
      const out: string[] = [];
      if (lines.length > shown.length) out.push(style.dim(`  … ${lines.length - shown.length} earlier lines hidden`));
      for (const line of shown) out.push(fitAnsi(style.dim(`  ${line}`), width));
      this.host.print(out);
    }
  }

  approvalRequest(_info: ApprovalInfo): void {
    // The panel opened by promptApproval is the request.
  }

  async promptApproval(info: ApprovalInfo, allowDiff: boolean): Promise<string> {
    this.flushStream();
    return this.host.askApproval(info, allowDiff);
  }

  diff(path: string, patch: string): void {
    this.flushStream();
    const width = this.host.width();
    const out = [diffHeader(path, patch, width)];
    if (patch.trim()) out.push(...renderDiff(patch, { width, maxLines: 40 }).lines);
    this.host.print(out);
  }

  summary(s: TurnSummary): void {
    this.flushStream();
    // The engine has settled this turn: the session totals now include it, so
    // the live counters would double-count if they stayed on the status line.
    this.host.resetUsage();
    this.host.print(renderTurnSummary(s));
  }

  endTurn(): void {
    this.flushStream();
    this.host.resetUsage();
    this.host.setStatus(null);
    this.host.print([""]);
  }

  finish(): void {
    this.flushStream();
  }

  private flushStream(): void {
    this.stream.flush(this.sink);
    if (this.partialOpen) {
      this.host.commitPartial();
      this.partialOpen = false;
    }
  }
}

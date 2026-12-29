/**
 * XR coding-agent TUI — the interactive terminal surface (`xr`, `xr shell`).
 *
 * Non-negotiables, in priority order:
 *   1. ONE engine. This module composes `CoderSession`, which drives the same
 *      `AgentService` the daemon, desktop app and non-interactive CLI use. No
 *      policy, budget, approval, audit or tool logic is re-implemented here.
 *   2. Scrollback is sacred. Output streams into normal terminal history; only
 *      the composer, palette and status line are repainted, so copy/paste, page
 *      search and terminal scrollback keep working.
 *   3. Never own stdin twice. `Terminal` is the single raw-mode reader and all
 *      key routing (compose, approval, picker, busy) happens in one dispatcher.
 *   4. Degrade, never lie. Non-TTY runs use the plain printer; a terminal that
 *      cannot report its width still works at 80 columns.
 */

import type { AgentResult } from "../../core/agent.ts";
import { CORE_VERSION } from "../../core/version.ts";
import type { ConsentWrap } from "../coder/consent.ts";
import { providerChoices, type CoderConfig } from "../coder/config.ts";
import type { GitState, ProjectType, RulesFile } from "../coder/context.ts";
import { resolveMentions, withAttachments } from "../coder/mentions.ts";
import { CoderSession, type AgentPort } from "../coder/session.ts";
import type { ApprovalMode, PermissionRules } from "../coder/permissions.ts";
import type { ApprovalInfo } from "../coder/ui.ts";
import { style } from "../coder/style.ts";
import { appendHistory, loadHistory, type Key, type Terminal } from "../coder/tty.ts";
import { secretBrokerSync } from "../../security/secret-broker.ts";

import { approvalFallback, approvalKeys, renderApprovalPanel, renderChoiceHints } from "./approval.ts";
import { renderBanner } from "./banner.ts";
import { caretAt, renderComposerRows, renderMenuRows, rule, statusLabelText } from "./chrome.ts";
import { completeSlash, matchSlash, type SlashCommand } from "./commands.ts";
import { diffHeader, renderDiff } from "./diffview.ts";
import { LineEditor, echoPromptRows } from "./editor.ts";
import { createPickerState, pickerKey, renderPicker, type PickerItem, type PickerState } from "./picker.ts";
import { TuiRenderer } from "./renderer.ts";
import { handleSlash } from "./slash.ts";
import { renderBusyLine, renderStatusBar, type StatusState } from "./status.ts";
import { Viewport } from "./viewport.ts";
import { fitAnsi } from "./width.ts";

export interface TuiOptions {
  term: Terminal;
  agent: AgentPort;
  consent?: ConsentWrap;
  cwd: string;
  settings: { provider?: string; model?: string };
  tools: string[];
  permissions: PermissionRules;
  systemPrompt: string;
  mode: ApprovalMode;
  budget?: number;
  maxTokens?: number;
  dryRun: boolean;
  diffOnly: boolean;
  noHistory: boolean;
  files: string[];
  git: GitState;
  project: ProjectType;
  rules: RulesFile | null;
  providerHint?: string;
  /** Set when the surface was reached through `xr shell` / `--tui`. */
  legacyNotice?: string;
  /** Where the persistent prompt history lives. */
  historyPath: string;
  config?: CoderConfig;
}

type Zone = "compose" | "busy" | "approval" | "picker";

export class TuiApp {
  private readonly viewport: Viewport;
  private readonly editor: LineEditor;
  private readonly renderer: TuiRenderer;
  private readonly session: CoderSession;
  private readonly history: string[];

  private zone: Zone = "compose";
  private statusLabel: string | null = null;
  private spinner = 0;
  private spinnerTimer: ReturnType<typeof setInterval> | null = null;
  private turnStartedAt = 0;
  private turnAbort: AbortController | null = null;
  private liveInput = 0;
  private liveOutput = 0;
  private liveUsd = 0;
  private lastInterrupt = 0;
  private exiting = false;
  private keySink: ((key: Key) => void) | null = null;
  private promptResolve: ((value: string | null) => void) | null = null;
  /** Input submitted before the reader was ready (fast typists, piped test TTYs). */
  private pendingInput: string | null = null;
  private menuIndex = 0;
  private picker: PickerState | null = null;
  private pickerResolve: ((id: string | null) => void) | null = null;
  private approvalHint: string[] | null = null;

  constructor(private readonly opts: TuiOptions) {
    this.history = opts.noHistory ? [] : loadHistory(opts.historyPath);
    this.editor = new LineEditor(this.history);
    this.viewport = new Viewport(
      (text) => process.stdout.write(text),
      () => this.width(),
      () => Math.max(4, (process.stdout.rows ?? 24) - 4),
    );
    this.renderer = new TuiRenderer({
      width: () => this.width(),
      print: (lines) => this.print(lines),
      partial: (text) => this.viewport.setPartial(text),
      commitPartial: (text) => {
        if (this.viewport.hasPartial) this.viewport.commitPartial(text);
      },
      setStatus: (label) => {
        this.statusLabel = label;
        if (this.zone === "busy") this.draw();
      },
      askApproval: (info, allowDiff) => this.askApproval(info, allowDiff),
      onUsage: (input, output, usd) => {
        this.liveInput += input;
        this.liveOutput += output;
        if (usd !== undefined) this.liveUsd += usd;
        if (this.zone === "busy") this.draw();
      },
      resetUsage: () => this.resetLiveUsage(),
    });
    this.session = new CoderSession(opts.agent, this.renderer, {
      cwd: opts.cwd,
      systemPrompt: opts.systemPrompt,
      tools: opts.tools,
      ...(opts.consent ? { consent: opts.consent } : {}),
      ...(opts.settings.provider ? { provider: opts.settings.provider } : {}),
      ...(opts.settings.model ? { model: opts.settings.model } : {}),
      mode: opts.mode,
      rules: opts.permissions,
      interactive: true,
      diffOnly: opts.diffOnly,
      dryRun: opts.dryRun,
      ...(opts.budget !== undefined ? { budget: opts.budget } : {}),
      maxSteps: 16,
      ...(opts.maxTokens !== undefined ? { maxTokens: opts.maxTokens } : {}),
      editorHooks: { suspend: () => this.suspend(), resume: () => this.resume() },
    });
  }

  private width(): number {
    return Math.max(20, Math.min(process.stdout.columns ?? 80, 200));
  }

  private rows(): number {
    return Math.max(10, process.stdout.rows ?? 24);
  }

  async run(): Promise<number> {
    const { term } = this.opts;
    term.start();
    process.stdout.write("\x1b[?25l\x1b[?2004h");
    term.on((key) => this.onKey(key));
    const onResize = () => {
      if (this.exiting) return;
      this.viewport.reset();
      this.draw();
    };
    process.on("SIGWINCH", onResize);
    try {
      this.repaintBanner();
      for (;;) {
        const text = await this.readPrompt();
        if (text === null) break;
        await this.handleInput(text);
      }
    } finally {
      this.exiting = true;
      process.off("SIGWINCH", onResize);
      this.stopSpinner();
      this.viewport.dispose();
      process.stdout.write("\x1b[?2004l\x1b[?25h");
      term.stop();
      process.stdout.write(`${style.dim("bye")}\n`);
    }
    return 0;
  }

  // ── Terminal lifecycle ────────────────────────────────────────────────────

  private suspend(): void {
    this.stopSpinner();
    this.viewport.dispose();
    process.stdout.write("\x1b[?2004l\x1b[?25h");
    this.opts.term.stop();
  }

  private resume(): void {
    this.opts.term.start();
    process.stdout.write("\x1b[?25l\x1b[?2004h");
    this.draw();
  }

  // ── Output ────────────────────────────────────────────────────────────────

  private print(lines: readonly string[]): void {
    if (lines.length === 0) return;
    this.viewport.printLines(lines, false);
    // Repaint the live block from current state: printing above it must never
    // leave a stale composer (or a stale status line) on screen.
    this.draw();
  }

  private repaintBanner(): void {
    const { git, project, rules, files } = this.opts;
    const lines = renderBanner(
      {
        version: CORE_VERSION,
        ...(this.opts.settings.provider ? { provider: this.opts.settings.provider } : {}),
        ...(this.opts.settings.model ? { model: this.opts.settings.model } : {}),
        cwd: this.opts.cwd,
        ...(git.branch ? { branch: git.branch } : {}),
        ...(git.status.length ? { changedFiles: git.status.length } : {}),
        ...(project.kinds.length ? { projectKinds: project.kinds } : {}),
        fileCount: files.length,
        ...(rules ? { rulesSource: rules.source } : {}),
        ...(this.session.budgetUsd !== undefined ? { budgetUsd: this.session.budgetUsd } : {}),
        ...(this.opts.maxTokens !== undefined ? { maxTokens: this.opts.maxTokens } : {}),
        approvals: this.session.approvalMode === "yolo" ? "yolo" : this.session.approvalMode === "auto-edit" ? "auto-edit" : "default",
        ...(this.opts.dryRun ? { dryRun: true } : {}),
        ...(this.opts.legacyNotice ? { legacyNotice: this.opts.legacyNotice } : {}),
        ...(this.opts.providerHint ? { providerHint: this.opts.providerHint } : {}),
      },
      this.width(),
    );
    this.viewport.clear();
    process.stdout.write(`${lines.join("\n")}\n`);
  }

  // ── Chrome ────────────────────────────────────────────────────────────────

  private statusState(): StatusState {
    const totals = this.session.usageTotals;
    const busy = this.zone === "busy";
    return {
      ...(this.opts.settings.model ? { model: this.opts.settings.model } : {}),
      ...(this.opts.settings.provider ? { provider: this.opts.settings.provider } : {}),
      mode: "agent",
      approvals: this.session.approvalMode === "yolo" ? "yolo" : this.session.approvalMode === "auto-edit" ? "auto-edit" : "default",
      cwd: this.opts.cwd,
      ...(this.opts.git.branch ? { branch: this.opts.git.branch } : {}),
      ...(this.opts.git.status.length ? { dirtyFiles: this.opts.git.status.length } : {}),
      inputTokens: totals.inputTokens + this.liveInput,
      outputTokens: totals.outputTokens + this.liveOutput,
      costUsd: totals.usd + this.liveUsd,
      ...(this.session.budgetUsd !== undefined ? { budgetUsd: this.session.budgetUsd } : {}),
      ...(this.opts.dryRun ? { dryRun: true } : {}),
      ...(this.statusLabel ? { label: statusLabelText(this.statusLabel) } : {}),
      ...(busy ? { busy: true, elapsedMs: Date.now() - this.turnStartedAt, spinner: this.spinner } : {}),
    };
  }

  private draw(): void {
    const width = this.width();
    const lines: string[] = [];
    if (this.picker) {
      lines.push(...renderPicker(this.picker, width, Math.max(3, Math.min(8, this.rows() - 8))));
    } else if (this.approvalHint) {
      lines.push(...this.approvalHint.map((line) => fitAnsi(line, width)));
    } else if (this.zone === "busy") {
      lines.push(fitAnsi(renderBusyLine(this.statusState(), width), width));
    } else {
      const menu = this.menuMatches();
      if (menu.length > 0) lines.push(...renderMenuRows(menu, this.menuIndex, width));
      lines.push(
        ...renderComposerRows(this.editor, {
          width,
          availableRows: Math.max(3, this.rows() - 7),
          focused: true,
        }),
      );
    }
    lines.push(rule(width));
    lines.push(renderStatusBar(this.statusState(), width));
    this.viewport.setLive(lines);
  }

  private menuMatches(): SlashCommand[] {
    return matchSlash(this.editor.value);
  }

  // ── Input ─────────────────────────────────────────────────────────────────

  private onKey(key: Key): void {
    if (this.keySink) {
      this.keySink(key);
      return;
    }
    if (this.zone === "busy") {
      if (key.name === "ctrl-c" || key.name === "escape") {
        this.turnAbort?.abort();
        this.statusLabel = "cancelling";
        this.draw();
      }
      return;
    }
    if (this.zone === "compose") this.composeKey(key);
  }

  private composeKey(key: Key): void {
    const menu = this.menuMatches();
    switch (key.name) {
      case "enter": {
        if (this.editor.takeContinuation()) {
          this.editor.newline();
          this.menuIndex = 0;
          break;
        }
        const text = this.editor.value.trim();
        if (!text) break;
        if (menu.length > 0 && !text.includes(" ")) {
          const selected = menu[this.menuIndex] ?? menu[0];
          this.editor.setValue(completeSlash(text, selected) ?? text);
          if (selected?.args) break;
          this.submit();
          return;
        }
        this.submit();
        return;
      }
      case "newline":
        this.editor.newline();
        break;
      case "paste":
        this.editor.insert(key.text ?? "");
        break;
      case "char":
        this.editor.insert(key.char ?? "");
        this.menuIndex = 0;
        break;
      case "tab":
        if (menu.length > 0) this.editor.setValue(completeSlash(this.editor.value, menu[this.menuIndex]) ?? this.editor.value);
        else this.editor.insert("  ");
        break;
      case "shift-tab":
        if (menu.length > 0) this.menuIndex = (this.menuIndex + menu.length - 1) % menu.length;
        break;
      case "backspace":
        this.editor.backspace();
        this.menuIndex = 0;
        break;
      case "delete":
        this.editor.deleteForward();
        break;
      case "left":
        this.editor.moveLeft();
        break;
      case "right":
        this.editor.moveRight();
        break;
      case "home":
      case "ctrl-a":
        this.editor.moveHome();
        break;
      case "end":
      case "ctrl-e":
        this.editor.moveEnd();
        break;
      case "ctrl-left":
      case "alt-b":
        this.editor.moveWordLeft();
        break;
      case "ctrl-right":
      case "alt-f":
        this.editor.moveWordRight();
        break;
      case "ctrl-u":
        this.editor.deleteToLineStart();
        break;
      case "ctrl-k":
        this.editor.deleteToLineEnd();
        break;
      case "ctrl-w":
        this.editor.deleteWordBefore();
        break;
      case "ctrl-l":
        this.viewport.reset();
        break;
      case "ctrl-d":
        if (this.editor.isEmpty) {
          this.finishPrompt(null);
          return;
        }
        this.editor.deleteForward();
        break;
      case "ctrl-c":
        if (this.editor.isEmpty) {
          const now = Date.now();
          if (now - this.lastInterrupt < 2000) {
            this.finishPrompt(null);
            return;
          }
          this.lastInterrupt = now;
          this.print([style.dim("  press ctrl+c again (or ctrl+d) to quit")]);
          break;
        }
        this.editor.clear();
        this.menuIndex = 0;
        break;
      case "up":
        if (menu.length > 0) {
          this.menuIndex = (this.menuIndex + menu.length - 1) % menu.length;
          break;
        }
        if (!this.editor.moveUp(this.width() - 2)) this.editor.historyPrev();
        break;
      case "down":
        if (menu.length > 0) {
          this.menuIndex = (this.menuIndex + 1) % menu.length;
          break;
        }
        if (!this.editor.moveDown(this.width() - 2)) this.editor.historyNext();
        break;
      case "escape":
        this.editor.clear();
        this.menuIndex = 0;
        break;
      default:
        return;
    }
    this.draw();
  }

  private submit(): void {
    const text = this.editor.value;
    const value = text.trim();
    this.editor.setValue("");
    this.menuIndex = 0;
    this.editor.remember(text);
    if (!this.opts.noHistory) appendHistory(this.opts.historyPath, text, this.history);
    const resolve = this.promptResolve;
    this.promptResolve = null;
    if (resolve) resolve(value);
    else this.pendingInput = value;
  }

  private finishPrompt(value: string | null): void {
    const resolve = this.promptResolve;
    this.promptResolve = null;
    resolve?.(value);
  }

  private readPrompt(): Promise<string | null> {
    this.zone = "compose";
    this.statusLabel = null;
    const queued = this.pendingInput;
    this.pendingInput = null;
    if (queued !== null) return Promise.resolve(queued);
    this.draw();
    return new Promise((resolve) => {
      this.promptResolve = resolve;
    });
  }

  // ── Turn ──────────────────────────────────────────────────────────────────

  private async handleInput(input: string): Promise<void> {
    if (input.startsWith("/")) {
      await this.handleSlashCommand(input);
      return;
    }
    await this.runTurn(input);
  }

  private async runTurn(input: string): Promise<void> {
    const mentions = resolveMentions(this.opts.cwd, input);
    for (const note of mentions.notes) this.print([fitAnsi(style.yellow(`⚠ ${note}`), this.width())]);
    const fullPrompt = withAttachments(input, mentions.attachments);

    this.printEcho(input, mentions.attachments.length);
    this.zone = "busy";
    this.statusLabel = "thinking";
    this.spinner = 0;
    this.turnStartedAt = Date.now();
    this.liveInput = 0;
    this.liveOutput = 0;
    this.liveUsd = 0;
    this.turnAbort = new AbortController();
    this.startSpinner();
    this.draw();

    let result: AgentResult;
    try {
      result = await this.session.turn(fullPrompt, this.turnAbort.signal);
    } catch (error) {
      this.stopSpinner();
      this.zone = "compose";
      this.print([fitAnsi(style.red(`✕ ${error instanceof Error ? error.message : String(error)}`), this.width())]);
      this.resetLiveUsage();
      return;
    } finally {
      this.stopSpinner();
    }
    this.zone = "compose";
    this.resetLiveUsage();
    if (this.opts.diffOnly) {
      for (const diff of this.session.proposedDiffs) this.renderer.diff(diff.path, diff.patch);
    }
    if (result.stopped === "cancelled") this.print([style.dim("• cancelled")]);
    this.draw();
  }

  private printEcho(text: string, attachments: number): void {
    const width = this.width();
    const rows = echoPromptRows(text, width - 2);
    const lines = rows.map((row, i) => fitAnsi(`${i === 0 ? style.cyan(style.bold("❯ ")) : "  "}${style.bold(row)}`, width));
    if (attachments > 0) lines.push(style.dim(`  (+${attachments} attached context block${attachments === 1 ? "" : "s"})`));
    this.print(lines);
  }

  private resetLiveUsage(): void {
    this.liveInput = 0;
    this.liveOutput = 0;
    this.liveUsd = 0;
  }

  private startSpinner(): void {
    this.stopSpinner();
    this.spinnerTimer = setInterval(() => {
      this.spinner = (this.spinner + 1) % 10;
      if (this.zone === "busy") this.draw();
    }, 100);
    this.spinnerTimer.unref?.();
  }

  private stopSpinner(): void {
    if (this.spinnerTimer) clearInterval(this.spinnerTimer);
    this.spinnerTimer = null;
  }

  // ── Approval ──────────────────────────────────────────────────────────────

  private async askApproval(info: ApprovalInfo, allowDiff: boolean): Promise<string> {
    const width = this.width();
    this.print(renderApprovalPanel(info, { width, maxDiffLines: 14 }));
    for (;;) {
      this.approvalHint = [renderChoiceHints(info.kind, allowDiff, width)];
      this.zone = "approval";
      this.draw();
      const choice = await this.readChoice(approvalKeys(info.kind, allowDiff), approvalFallback(info.kind));
      if (choice !== "d") {
        this.approvalHint = null;
        this.zone = "busy";
        this.draw();
        return choice;
      }
      this.printFullPreview(info);
    }
  }

  private printFullPreview(info: ApprovalInfo): void {
    const width = this.width();
    if (info.kind === "edit") {
      this.print([diffHeader(info.subject, info.preview, width), ...renderDiff(info.preview, { width, maxLines: 400 }).lines]);
      return;
    }
    this.print([`${style.bold("command")} ${info.subject}`, style.dim(`cwd ${this.opts.cwd}`), style.dim(`reason ${info.decision.reason}`)]);
  }

  private readChoice(allowed: readonly string[], fallback: string): Promise<string> {
    return new Promise((resolve) => {
      this.keySink = (key) => {
        if (key.name === "ctrl-c" || key.name === "escape") {
          this.keySink = null;
          resolve(allowed.includes("k") ? "k" : "n");
          return;
        }
        if (key.name === "enter") {
          this.keySink = null;
          resolve(fallback);
          return;
        }
        const char = (key.char ?? "").toLowerCase();
        if (char && allowed.includes(char)) {
          this.keySink = null;
          resolve(char);
        }
      };
    });
  }

  // ── Picker ────────────────────────────────────────────────────────────────

  private pick(title: string, items: PickerItem[], current?: string): Promise<string | null> {
    return new Promise((resolve) => {
      this.picker = createPickerState(title, items, current);
      this.pickerResolve = resolve;
      this.zone = "picker";
      this.keySink = (key) => {
        const state = this.picker;
        if (!state) return;
        const outcome = pickerKey(state, key);
        if (outcome.done) {
          this.picker = null;
          this.keySink = null;
          this.zone = "compose";
          const finish = this.pickerResolve;
          this.pickerResolve = null;
          this.draw();
          finish?.(outcome.value);
          return;
        }
        this.draw();
      };
      this.draw();
    });
  }

  // ── Slash commands ────────────────────────────────────────────────────────

  private async handleSlashCommand(input: string): Promise<void> {
    await handleSlash(input, {
      width: () => this.width(),
      print: (lines) => this.print(lines),
      draw: () => this.draw(),
      exit: () => this.finishPrompt(null),
      clearScreen: () => {
        this.viewport.clear();
        process.stdout.write("\x1b[2J\x1b[H");
        this.repaintBanner();
      },
      pick: (title, items, current) => this.pick(title, items, current),
      session: this.session,
      settings: this.opts.settings,
      cwd: this.opts.cwd,
      files: this.opts.files,
      git: this.opts.git,
      project: this.opts.project,
      rules: this.opts.rules,
      permissions: this.opts.permissions,
      dryRun: this.opts.dryRun,
      ...(this.opts.maxTokens !== undefined ? { maxTokens: this.opts.maxTokens } : {}),
      applyProvider: (choice) => this.applyProvider(choice),
      showDiff: (path, patch) => this.renderer.diff(path, patch),
    });
  }

  private applyProvider(choice: { id: string; label: string; keyEnv?: string; keyless: boolean; defaultModel: string }): void {
    if (!choice.keyless && choice.keyEnv && !secretBrokerSync(choice.keyEnv)) {
      this.print([style.yellow(`⚠ ${choice.label} needs ${choice.keyEnv}; set it and try again`)]);
      return;
    }
    this.opts.settings.provider = choice.id;
    this.opts.settings.model = choice.defaultModel;
    this.session.setRoute({ provider: choice.id, model: choice.defaultModel });
    this.print([style.dim(`› provider → ${choice.id} · model → ${choice.defaultModel}`)]);
  }
}

export async function runTui(opts: TuiOptions): Promise<number> {
  const app = new TuiApp(opts);
  return app.run();
}

export { providerChoices };
export type { PickerItem };
export { caretAt };

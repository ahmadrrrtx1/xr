/**
 * Slash-command handlers for the coding-agent TUI.
 *
 * Handlers read and change the same `CoderSession` the turns run through, so a
 * route, budget or approval change applies to the very next engine call. The
 * host interface keeps terminal painting in `app.ts`; nothing here writes to
 * stdout directly.
 */

import { style } from "../coder/style.ts";
import type { CoderSession } from "../coder/session.ts";
import type { PermissionRules } from "../coder/permissions.ts";
import type { GitState, ProjectType, RulesFile } from "../coder/context.ts";
import { providerChoices, type ProviderChoice } from "../coder/config.ts";
import { secretBrokerSync } from "../../security/secret-broker.ts";
import { PRESETS } from "../../providers/presets.ts";
import { KEY_HELP, parseSlash, renderSlashHelp } from "./commands.ts";
import type { PickerItem } from "./picker.ts";
import { renderCostReport } from "./summary.ts";
import { formatUsd } from "./status.ts";
import { fitAnsi } from "./width.ts";

export interface SlashHost {
  width(): number;
  print(lines: string[]): void;
  draw(): void;
  /** Resolve the prompt so the REPL loop exits. */
  exit(): void;
  /** Clear the screen and repaint the banner (used by /clear). */
  clearScreen(): void;
  pick(title: string, items: PickerItem[], current?: string): Promise<string | null>;
  session: CoderSession;
  settings: { provider?: string; model?: string };
  cwd: string;
  files: string[];
  git: GitState;
  project: ProjectType;
  rules: RulesFile | null;
  permissions: PermissionRules;
  dryRun: boolean;
  maxTokens?: number;
  /** Route a provider choice through the same validation the app uses. */
  applyProvider(choice: ProviderChoice): void;
  /** Print a rendered diff for an edit made this session. */
  showDiff(path: string, patch: string): void;
}

export async function handleSlash(input: string, host: SlashHost): Promise<void> {
  const parsed = parseSlash(input);
  if (!parsed) {
    host.print([fitAnsi(style.yellow(`⚠ unknown command ${input.split(/\s/)[0]} — /help lists commands`), host.width())]);
    host.draw();
    return;
  }
  const { command, arg } = parsed;
  switch (command.name) {
    case "/help": {
      const width = host.width();
      const keyRows = KEY_HELP.map(([keys, meaning]) => `  ${style.bold(keys.padEnd(22))}${style.dim(meaning)}`);
      host.print([
        ...renderSlashHelp().map((l) => fitAnsi(l, width)),
        "",
        style.bold("Keys"),
        ...keyRows.map((l) => fitAnsi(l, width)),
      ]);
      break;
    }
    case "/status": {
      const totals = host.session.usageTotals;
      const rows = [
        `${style.bold("route")}    ${[host.settings.provider, host.settings.model].filter(Boolean).join("/") || style.yellow("not configured")}`,
        `${style.bold("approvals")} ${host.session.approvalMode} · dry-run ${host.dryRun ? "on" : "off"}`,
        `${style.bold("tools")}    ${host.session.toolList.join(", ")}`,
        `${style.bold("budget")}   ${host.session.budgetUsd !== undefined ? `$${host.session.budgetUsd} per task` : "no per-task cap"}${host.maxTokens ? ` · ${host.maxTokens} tokens` : ""}`,
        `${style.bold("usage")}    ${totals.turns} turns · ${totals.inputTokens + totals.outputTokens} tokens · ${formatUsd(totals.usd)} est.`,
        `${style.bold("context")} ${host.files.length} files${host.rules ? ` · rules ${host.rules.source}` : ""}`,
      ];
      host.print(rows.map((r) => fitAnsi(r, host.width())));
      break;
    }
    case "/model": {
      if (arg) {
        host.session.setRoute({ model: arg });
        host.settings.model = arg;
        host.print([style.dim(`› model → ${arg}`)]);
        break;
      }
      const provider = host.settings.provider;
      const known = provider ? (PRESETS[provider]?.knownModels ?? []) : Object.values(PRESETS).flatMap((p) => p.knownModels.slice(0, 3));
      const models = [...new Set([...(host.settings.model ? [host.settings.model] : []), ...known])];
      const picked = await host.pick(
        `Choose a model${provider ? ` for ${provider}` : ""}`,
        models.map((m) => ({
          id: m,
          label: m,
          ...(provider && m === PRESETS[provider]?.defaultModel ? { note: "default" } : {}),
        })),
        host.settings.model,
      );
      if (picked) {
        host.session.setRoute({ model: picked });
        host.settings.model = picked;
        host.print([style.dim(`› model → ${picked}`)]);
      }
      break;
    }
    case "/provider": {
      const choices = providerChoices();
      if (arg) {
        const match = choices.find((c) => c.id === arg);
        if (!match) {
          host.print([style.yellow(`⚠ unknown provider ${arg} (available: ${choices.map((c) => c.id).join(", ")})`)]);
          break;
        }
        host.applyProvider(match);
        break;
      }
      const picked = await host.pick(
        "Choose a provider",
        choices.map((c) => ({
          id: c.id,
          label: c.label,
          note: c.keyless ? "local · no key" : c.keyEnv && secretBrokerSync(c.keyEnv) ? "key available" : `needs ${c.keyEnv}`,
          disabled: !c.keyless && !!c.keyEnv && !secretBrokerSync(c.keyEnv),
        })),
        host.settings.provider,
      );
      if (picked) {
        const choice = choices.find((c) => c.id === picked);
        if (choice) host.applyProvider(choice);
      }
      break;
    }
    case "/cost": {
      const totals = host.session.usageTotals;
      host.print(
        renderCostReport({
          turns: totals.turns,
          inputTokens: totals.inputTokens,
          outputTokens: totals.outputTokens,
          costUsd: totals.usd,
          ...(host.session.budgetUsd !== undefined ? { budgetUsd: host.session.budgetUsd } : {}),
          ...(totals.lastMeter ? { lastMeter: totals.lastMeter } : {}),
        }),
      );
      break;
    }
    case "/budget": {
      if (!arg || arg === "off" || arg === "none") {
        host.session.setBudget(undefined);
        host.print([style.dim("› per-task budget cap cleared")]);
        break;
      }
      const usd = Number(arg.replace(/^\$/, ""));
      if (!Number.isFinite(usd) || usd <= 0) {
        host.print([style.yellow("⚠ usage: /budget 0.50   or   /budget off")]);
        break;
      }
      host.session.setBudget(usd);
      host.print([style.dim(`› per-task budget cap → $${usd}`)]);
      break;
    }
    case "/approvals": {
      const next = host.session.approvalMode === "default" ? "auto-edit" : "default";
      host.session.setApprovalMode(next);
      host.print([
        fitAnsi(
          next === "auto-edit"
            ? style.yellow("⚠ approvals: auto-edit — file edits run without asking (shell commands still ask)")
            : style.dim("› approvals: ask before every edit and command"),
          host.width(),
        ),
      ]);
      break;
    }
    case "/context": {
      const git = host.git;
      const rows = [
        `${style.bold("cwd")}     ${host.cwd}`,
        `${style.bold("project")} ${host.project.kinds.join(", ") || "unknown"}${host.project.name ? ` · ${host.project.name}` : ""}`,
        `${style.bold("rules")}   ${host.rules ? `${host.rules.source}${host.rules.truncated ? " (truncated)" : ""}` : "none found (add AGENTS.md or .xr/rules.md)"}`,
        `${style.bold("git")}     ${git.isRepo ? `${git.branch ?? "(detached)"} · ${git.status.length} changed` : "not a git repository"}`,
        `${style.bold("files")}   ${host.files.length} in context (bounded repo map)`,
        style.dim(`  deny ${host.permissions.deny?.length ?? 0} · ask ${host.permissions.ask?.length ?? 0} · allow ${host.permissions.allow?.length ?? 0} rule(s)`),
      ];
      host.print(rows.map((r) => fitAnsi(r, host.width())));
      break;
    }
    case "/files": {
      const filter = arg.toLowerCase();
      const matches = host.files.filter((f) => f.toLowerCase().includes(filter)).slice(0, 40);
      host.print(matches.length ? matches.map((f) => `  ${style.dim(f)}`) : [style.dim("  no matching files in the bounded repo map")]);
      break;
    }
    case "/diff": {
      const edits = host.session.editHistory;
      if (edits.length === 0) {
        host.print([style.dim("› no edits this session")]);
        break;
      }
      for (const edit of edits.slice(-3)) host.showDiff(edit.path, edit.patch);
      host.draw();
      break;
    }
    case "/compact":
      host.session.compact(1);
      host.print([style.dim("› older turns dropped from model context (transcript stays on screen)")]);
      break;
    case "/clear":
      host.session.clear();
      host.clearScreen();
      break;
    case "/exit":
      host.exit();
      return;
  }
  host.draw();
}

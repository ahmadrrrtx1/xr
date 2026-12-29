/**
 * Slash commands for the coding-agent TUI.
 *
 * The table is data, not control flow: `app.ts` owns the handlers, this module
 * owns discovery, prefix matching, completion and the help text. That split is
 * what lets the palette, the completion menu and `/help` never disagree.
 */

export interface SlashCommand {
  /** Canonical name including the slash, e.g. `/model`. */
  name: string;
  /** Argument hint shown in the palette (never parsed here). */
  args?: string;
  description: string;
  aliases?: string[];
  /** Grouping in `/help`. */
  group: "session" | "model" | "context" | "safety";
}

export const SLASH_COMMANDS: readonly SlashCommand[] = [
  { name: "/help", description: "keys, commands and gestures", group: "session" },
  { name: "/model", args: "[name]", description: "choose or set the model", group: "model" },
  { name: "/provider", args: "[id]", description: "choose or set the provider", group: "model" },
  { name: "/status", description: "provider, model, tools and limits", group: "model" },
  { name: "/cost", description: "tokens and estimated spend this session", group: "model" },
  { name: "/budget", args: "<usd|off>", description: "per-task spend cap", group: "safety" },
  { name: "/approvals", description: "cycle approval mode (ask → auto-edit)", group: "safety" },
  { name: "/context", description: "project rules, git state and repo size", group: "context" },
  { name: "/files", args: "[filter]", description: "list project files in context", group: "context" },
  { name: "/diff", description: "show the edits proposed or made this session", group: "session" },
  { name: "/compact", description: "drop older turns from model context", group: "session" },
  { name: "/clear", description: "forget this conversation and clear the screen", group: "session", aliases: ["/new"] },
  { name: "/exit", description: "quit the coding agent", group: "session", aliases: ["/quit"] },
];

const BY_ALIAS: ReadonlyMap<string, SlashCommand> = new Map(
  SLASH_COMMANDS.flatMap((cmd) => [cmd.name, ...(cmd.aliases ?? [])].map((n) => [n, cmd] as const)),
);

export function findCommand(name: string): SlashCommand | undefined {
  return BY_ALIAS.get(name.toLowerCase());
}

export interface ParsedSlash {
  command: SlashCommand;
  arg: string;
  raw: string;
}

/** Parse `/model gpt-5` into the command and the rest of the line. */
export function parseSlash(input: string): ParsedSlash | null {
  const text = input.trim();
  if (!text.startsWith("/")) return null;
  const space = text.search(/\s/);
  const name = (space === -1 ? text : text.slice(0, space)).toLowerCase();
  const command = findCommand(name);
  if (!command) return null;
  return { command, arg: space === -1 ? "" : text.slice(space + 1).trim(), raw: text };
}

/**
 * Palette suggestions for a partially typed command. A slash command stops
 * matching once the user typed a space (the argument editor takes over).
 */
export function matchSlash(input: string): SlashCommand[] {
  const text = input.trimStart();
  if (!text.startsWith("/") || /\s/.test(text)) return [];
  const prefix = text.toLowerCase();
  const score = (cmd: SlashCommand): number => {
    const names = [cmd.name, ...(cmd.aliases ?? [])];
    if (names.some((n) => n === prefix)) return 0;
    if (names.some((n) => n.startsWith(prefix))) return 1;
    if (names.some((n) => n.includes(prefix.slice(1)))) return 2;
    return 99;
  };
  return SLASH_COMMANDS.filter((cmd) => score(cmd) < 99)
    .sort((a, b) => score(a) - score(b) || a.name.localeCompare(b.name))
    .slice(0, 6);
}

/** Tab completion: the canonical spelling plus a trailing space for arguments. */
export function completeSlash(input: string, selected?: SlashCommand): string | null {
  const matches = matchSlash(input);
  const pick = selected ?? matches[0];
  if (!pick) return null;
  return `${pick.name}${pick.args ? " " : ""}`;
}

/** `/help` body: commands grouped, then the keyboard gestures. */
export function renderSlashHelp(): string[] {
  const lines: string[] = ["Commands"];
  const groups: Array<[SlashCommand["group"], string]> = [
    ["session", "Session"],
    ["model", "Model & spend"],
    ["context", "Project context"],
    ["safety", "Approvals"],
  ];
  for (const [group, label] of groups) {
    lines.push(`  ${label}`);
    for (const cmd of SLASH_COMMANDS.filter((c) => c.group === group)) {
      const usage = `${cmd.name}${cmd.args ? ` ${cmd.args}` : ""}`;
      const alias = cmd.aliases?.length ? ` (${cmd.aliases.join(", ")})` : "";
      lines.push(`    ${usage.padEnd(20)}${cmd.description}${alias}`);
    }
  }
  return lines;
}

/** Keyboard reference shown by `/help` and at the end of the banner. */
export const KEY_HELP: ReadonlyArray<readonly [string, string]> = [
  ["Enter", "send the task"],
  ["Ctrl+J / Alt+Enter", "new line (or end a line with \\)"],
  ["↑ / ↓", "history at the edges, cursor inside"],
  ["Ctrl+C", "cancel the running turn (twice to quit)"],
  ["Ctrl+D", "quit on an empty prompt"],
  ["Ctrl+L", "redraw the screen"],
  ["Tab", "complete a slash command / next suggestion"],
  ["@file", "attach a file (also @dir/ and @file:10-40)"],
];

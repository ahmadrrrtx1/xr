/**
 * Slash-command discovery and completion. The palette, Tab completion and
 * `/help` all read this table, so a missing command is a broken advert.
 */

import { describe, expect, test } from "bun:test";
import {
  SLASH_COMMANDS,
  KEY_HELP,
  completeSlash,
  findCommand,
  matchSlash,
  parseSlash,
  renderSlashHelp,
} from "../../../src/cli/tui/commands.ts";

describe("slash command table", () => {
  test("every command is unique and documented", () => {
    const names = SLASH_COMMANDS.map((c) => c.name);
    expect(new Set(names).size).toBe(names.length);
    for (const cmd of SLASH_COMMANDS) {
      expect(cmd.name.startsWith("/")).toBe(true);
      expect(cmd.description.length).toBeGreaterThan(8);
    }
  });

  test("aliases resolve to the canonical command", () => {
    expect(findCommand("/quit")?.name).toBe("/exit");
    expect(findCommand("/new")?.name).toBe("/clear");
    expect(findCommand("/nope")).toBeUndefined();
  });
});

describe("parsing", () => {
  test("name, argument and unknown commands", () => {
    expect(parseSlash("/model gpt-5")?.command.name).toBe("/model");
    expect(parseSlash("/model gpt-5")?.arg).toBe("gpt-5");
    expect(parseSlash("  /cost  ")?.command.name).toBe("/cost");
    expect(parseSlash("hello")).toBeNull();
    expect(parseSlash("/unknown x")).toBeNull();
  });
});

describe("completion", () => {
  test("prefix matching is ranked and capped", () => {
    const matches = matchSlash("/co");
    expect(matches.length).toBeGreaterThan(0);
    expect(matches.length).toBeLessThanOrEqual(6);
    expect(matches.some((c) => c.name === "/cost")).toBe(true);
  });

  test("matching stops once an argument is typed", () => {
    expect(matchSlash("/model gp")).toEqual([]);
  });

  test("completion inserts a trailing space only for commands that take arguments", () => {
    expect(completeSlash("/mo")).toBe("/model ");
    expect(completeSlash("/he")).toBe("/help");
    expect(completeSlash("/zzz")).toBeNull();
  });
});

describe("help", () => {
  test("/help lists every command and the keyboard gestures", () => {
    const help = renderSlashHelp().join("\n");
    for (const cmd of SLASH_COMMANDS) expect(help).toContain(cmd.name);
    const keys = KEY_HELP.map(([k]) => k).join(" ");
    expect(keys).toContain("Ctrl+J");
    expect(keys).toContain("Ctrl+D");
  });
});

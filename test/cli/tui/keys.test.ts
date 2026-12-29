/**
 * Keyboard decoding is the one place a TUI can silently eat a keystroke, so it
 * is pinned here: every gesture the composer advertises is decoded, paste is
 * reassembled across chunk boundaries, and sequences split mid-read survive.
 */

import { describe, expect, test } from "bun:test";
import { KeyParser, parseKeys, normalizePaste } from "../../../src/cli/tui/keys.ts";

const names = (chunk: string) => parseKeys(chunk).map((k) => k.name);

describe("key parser — editing keys", () => {
  test("arrows, home/end and page keys", () => {
    expect(names("\x1b[A\x1b[B\x1b[C\x1b[D")).toEqual(["up", "down", "right", "left"]);
    expect(names("\x1b[H\x1b[F\x1bOH\x1bOF")).toEqual(["home", "end", "home", "end"]);
    expect(names("\x1b[5~\x1b[6~")).toEqual(["page-up", "page-down"]);
  });

  test("delete/home/end tilde forms", () => {
    expect(names("\x1b[3~\x1b[1~\x1b[4~")).toEqual(["delete", "home", "end"]);
  });

  test("ctrl and alt modifiers are named, not dropped", () => {
    expect(names("\x1b[1;5C\x1b[1;5D")).toEqual(["ctrl-right", "ctrl-left"]);
    expect(names("\x01\x05\x0b\x15\x17")).toEqual(["ctrl-a", "ctrl-e", "ctrl-k", "ctrl-u", "ctrl-w"]);
    expect(names("\x1bb\x1bf")).toEqual(["alt-b", "alt-f"]);
  });

  test("shift-tab and insert", () => {
    expect(names("\x1b[Z\x1b[2~")).toEqual(["shift-tab", "insert"]);
  });
});

describe("key parser — Enter, newline and paste", () => {
  test("Enter submits; Ctrl+J and Alt+Enter insert a newline", () => {
    expect(names("\r")).toEqual(["enter"]);
    expect(names("\r\n")).toEqual(["enter"]);
    expect(names("\n")).toEqual(["newline"]);
    expect(names("\x1b\r")).toEqual(["newline"]);
    expect(names("\x1b[13;2u")).toEqual(["newline"]);
  });

  test("bracketed paste is one key and keeps newlines", () => {
    const keys = parseKeys("\x1b[200~line one\r\nline two\x1b[201~");
    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatchObject({ name: "paste", text: "line one\nline two" });
  });

  test("a paste split across chunks is reassembled", () => {
    const parser = new KeyParser();
    const first = parser.feed("before \x1b[200~abc");
    expect(first.map((k) => k.name)).toEqual(["char"]);
    expect(parser.inPaste).toBe(true);
    const second = parser.feed("def\x1b[20");
    expect(second).toHaveLength(0);
    const third = parser.feed("1~ after");
    expect(third.map((k) => k.name)).toEqual(["paste", "char"]);
    expect(third[0]?.text).toBe("abcdef");
  });

  test("an escape sequence split mid-read is not mistaken for Escape", () => {
    const parser = new KeyParser();
    expect(parser.feed("a\x1b[")).toEqual([{ name: "char", char: "a" }]);
    expect(parser.feed("A")).toEqual([{ name: "up" }]);
  });

  test("a lone ESC is the Escape key", () => {
    expect(names("\x1b")).toEqual(["escape"]);
  });

  test("control characters cannot smuggle text into the buffer", () => {
    expect(normalizePaste("a\x00b\x07c\td")).toBe("abc  d");
  });
});

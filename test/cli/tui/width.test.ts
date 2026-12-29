/**
 * Layout correctness starts with honest width measurement. These tests pin the
 * cases that break naive `string.length` layout: CJK, emoji, combining marks,
 * ANSI colour and clipping.
 */

import { describe, expect, test } from "bun:test";
import { displayWidth, fitAnsi, hardWrap, padTo, stripAnsi, wordWrap, charWidth } from "../../../src/cli/tui/width.ts";

describe("display width", () => {
  test("ASCII, ANSI and zero-width characters", () => {
    expect(displayWidth("hello")).toBe(5);
    expect(displayWidth("\x1b[31mred\x1b[39m")).toBe(3);
    expect(displayWidth("e\u0301")).toBe(1);
    expect(charWidth("👍")).toBe(2);
    expect(displayWidth("日本語")).toBe(6);
    expect(stripAnsi("\x1b[1mhi\x1b[22m")).toBe("hi");
  });

  test("padding is measured, not counted", () => {
    expect(padTo("日本", 6)).toBe("日本  ");
    expect(padTo("abcd", 2)).toBe("abcd");
  });
});

describe("clipping", () => {
  test("fitAnsi truncates on a cell boundary and closes colour", () => {
    const clipped = fitAnsi("\x1b[32mabcdefghij\x1b[39m", 5);
    expect(displayWidth(clipped)).toBeLessThanOrEqual(5);
    expect(stripAnsi(clipped)).toBe("abcd…");
    expect(clipped).toContain("\x1b[0m");
  });

  test("wide glyphs are never split in half", () => {
    const clipped = fitAnsi("日本語です", 5);
    expect(stripAnsi(clipped)).toBe("日本…");
    expect(displayWidth(clipped)).toBe(5);
  });

  test("short text is returned unchanged", () => {
    expect(fitAnsi("ok", 10)).toBe("ok");
  });
});

describe("wrapping", () => {
  test("hard wrap keeps every cell and respects wide glyphs", () => {
    expect(hardWrap("abcdef", 3)).toEqual(["abc", "def"]);
    expect(hardWrap("日本語", 2)).toEqual(["日", "本", "語"]);
    expect(hardWrap("a\n\nb", 5)).toEqual(["a", "", "b"]);
  });

  test("word wrap prefers word boundaries and hard-breaks long words", () => {
    expect(wordWrap("the quick brown fox", 10)).toEqual(["the quick", "brown fox"]);
    expect(wordWrap("supercalifragilistic", 5)).toEqual(["super", "calif", "ragil", "istic"]);
    expect(wordWrap("", 10)).toEqual([""]);
  });
});

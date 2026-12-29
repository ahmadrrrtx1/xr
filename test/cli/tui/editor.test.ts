/**
 * The composer must behave like an editor, not a line reader: multiline input,
 * code-point-safe movement, history at the buffer edges, visual wrapping and a
 * caret that lands where the user sees it.
 */

import { describe, expect, test } from "bun:test";
import { LineEditor, wrapLineWithBounds } from "../../../src/cli/tui/editor.ts";

describe("LineEditor — editing", () => {
  test("insert, newline and caret movement", () => {
    const editor = new LineEditor();
    editor.insert("abc");
    editor.moveLeft();
    editor.insert("X");
    expect(editor.value).toBe("abXc");
    editor.newline();
    expect(editor.value).toBe("abX\nc");
    editor.insert("next");
    expect(editor.value).toBe("abX\nnextc");
  });

  test("backspace and delete remove whole code points, never half an emoji", () => {
    const editor = new LineEditor();
    editor.insert("a👍b");
    editor.moveLeft();
    editor.backspace();
    expect(editor.value).toBe("ab");
    editor.moveHome();
    editor.deleteForward();
    expect(editor.value).toBe("b");
  });

  test("home/end are line-scoped in a multiline buffer", () => {
    const editor = new LineEditor();
    editor.setValue("one\ntwo\nthree", 5);
    editor.moveHome();
    expect(editor.caret).toBe(4);
    editor.moveEnd();
    expect(editor.caret).toBe(7);
  });

  test("word movement and word deletion", () => {
    const editor = new LineEditor();
    editor.insert("alpha beta gamma");
    editor.moveWordLeft();
    expect(editor.caret).toBe(11);
    editor.deleteWordBefore();
    expect(editor.value).toBe("alpha gamma");
  });

  test("delete to line start and end", () => {
    const editor = new LineEditor();
    editor.setValue("abc\ndef", 5);
    editor.deleteToLineStart();
    expect(editor.value).toBe("abc\nef");
    const second = new LineEditor();
    second.setValue("abc\ndef", 1);
    second.deleteToLineEnd();
    expect(second.value).toBe("a\ndef");
  });

  test("pasted newlines are preserved and control bytes dropped", () => {
    const editor = new LineEditor();
    editor.insert("a\r\nb\u0000c");
    expect(editor.value).toBe("a\nbc");
  });
});

describe("LineEditor — history", () => {
  test("history walks backwards then forwards and restores the draft", () => {
    const editor = new LineEditor(["first", "second"]);
    editor.insert("draft");
    expect(editor.historyPrev()).toBe(true);
    expect(editor.value).toBe("second");
    expect(editor.historyPrev()).toBe(true);
    expect(editor.value).toBe("first");
    expect(editor.historyPrev()).toBe(false);
    expect(editor.historyNext()).toBe(true);
    expect(editor.value).toBe("second");
    expect(editor.historyNext()).toBe(true);
    expect(editor.value).toBe("draft");
  });

  test("remembered prompts are appended once", () => {
    const editor = new LineEditor();
    editor.remember("task");
    editor.remember("task");
    editor.remember("  ");
    expect(editor.historyPrev()).toBe(true);
    expect(editor.value).toBe("task");
  });
});

describe("LineEditor — layout", () => {
  test("wrapping reports the caret row and column", () => {
    const editor = new LineEditor();
    editor.insert("abcdef");
    const layout = editor.layout(4);
    expect(layout.rows).toEqual(["abcd", "ef"]);
    expect(layout.caretRow).toBe(1);
    expect(layout.caretCol).toBe(2);
  });

  test("an empty line is one row", () => {
    const editor = new LineEditor();
    const layout = editor.layout(10);
    expect(layout.rows).toEqual([""]);
    expect(layout.caretRow).toBe(0);
    expect(layout.caretCol).toBe(0);
  });

  test("multiline layout maps rows back to the right line", () => {
    const editor = new LineEditor();
    editor.setValue("ab\ncd", 2);
    const layout = editor.layout(10);
    expect(layout.rows).toEqual(["ab", "cd"]);
    expect(layout.caretRow).toBe(0);
    expect(layout.caretCol).toBe(2);
  });

  test("up/down move within the buffer and report the edge", () => {
    const editor = new LineEditor();
    editor.setValue("abc\ndef", 6);
    expect(editor.moveUp(20)).toBe(true);
    expect(editor.caret).toBe(2);
    expect(editor.moveUp(20)).toBe(false);
    expect(editor.moveDown(20)).toBe(true);
  });

  test("wrapLineWithBounds keeps code-unit bounds", () => {
    const rows = wrapLineWithBounds("abcdef", 3);
    expect(rows.map((r) => r.text)).toEqual(["abc", "def"]);
    expect(rows[1]).toMatchObject({ start: 3, end: 6 });
  });

  test("the continuation gesture only strips a trailing backslash at the end", () => {
    const editor = new LineEditor();
    editor.insert("line \\");
    expect(editor.takeContinuation()).toBe(true);
    expect(editor.value).toBe("line ");
    editor.insert("no");
    editor.moveHome();
    expect(editor.takeContinuation()).toBe(false);
  });
});

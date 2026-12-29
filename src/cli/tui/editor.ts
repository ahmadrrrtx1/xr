/**
 * Multiline composer for the coding-agent TUI.
 *
 * An editor, not a line reader: the agent needs pasted stack traces, multi-line
 * instructions and code blocks. The buffer is a plain string with a caret
 * offset; all movement is by code point so an emoji or an accented glyph is
 * never split in half. Rendering is a pure projection (`layout`) that the TUI
 * paints with a visual caret, which keeps cursor arithmetic out of the terminal
 * writer and makes every editing behaviour testable without a pty.
 */

import { charWidth, displayWidth, hardWrap } from "./width.ts";

export interface Row {
  text: string;
  /** Offset (code units) in the logical line where this visual row starts. */
  start: number;
  /** Offset (code units) in the logical line where this visual row ends. */
  end: number;
}

/** Wrap one logical line, keeping the code-unit bounds of every visual row. */
export function wrapLineWithBounds(line: string, width: number): Row[] {
  const w = Math.max(1, width);
  const rows: Row[] = [];
  let rowStart = 0;
  let used = 0;
  let i = 0;
  if (line === "") return [{ text: "", start: 0, end: 0 }];
  while (i < line.length) {
    const char = String.fromCodePoint(line.codePointAt(i) ?? 0);
    const cw = charWidth(char);
    if (used + cw > w && i > rowStart) {
      rows.push({ text: line.slice(rowStart, i), start: rowStart, end: i });
      rowStart = i;
      used = 0;
    }
    used += cw;
    i += char.length;
  }
  rows.push({ text: line.slice(rowStart), start: rowStart, end: line.length });
  return rows;
}

export interface EditorLayout {
  rows: string[];
  /** Row index (0-based) containing the caret. */
  caretRow: number;
  /** Cell column (0-based) of the caret inside that row. */
  caretCol: number;
}

const MAX_HISTORY = 500;

export class LineEditor {
  private buffer = "";
  private cursor = 0;
  private history: string[];
  private histIndex: number;
  private saved = "";

  constructor(history: readonly string[] = []) {
    this.history = history.slice(-MAX_HISTORY);
    this.histIndex = this.history.length;
  }

  get value(): string {
    return this.buffer;
  }

  get caret(): number {
    return this.cursor;
  }

  get isEmpty(): boolean {
    return this.buffer.trim() === "";
  }

  setValue(text: string, caret: number = text.length): void {
    this.buffer = text;
    this.cursor = Math.max(0, Math.min(caret, text.length));
    this.histIndex = this.history.length;
  }

  clear(): void {
    this.buffer = "";
    this.cursor = 0;
    this.histIndex = this.history.length;
    this.saved = "";
  }

  /** Add a submitted value to history (never duplicates the last entry). */
  remember(text: string): void {
    const value = text.trim();
    if (!value) return;
    if (this.history[this.history.length - 1] !== value) {
      this.history.push(value);
      if (this.history.length > MAX_HISTORY) this.history.splice(0, this.history.length - MAX_HISTORY);
    }
    this.histIndex = this.history.length;
  }

  insert(text: string): void {
    const clean = text
      .replace(/\r\n?/g, "\n")
      .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "");
    if (!clean) return;
    this.buffer = this.buffer.slice(0, this.cursor) + clean + this.buffer.slice(this.cursor);
    this.cursor += clean.length;
  }

  newline(): void {
    this.insert("\n");
  }

  backspace(): void {
    if (this.cursor === 0) return;
    const start = this.prevBoundary(this.cursor);
    this.buffer = this.buffer.slice(0, start) + this.buffer.slice(this.cursor);
    this.cursor = start;
  }

  deleteForward(): void {
    if (this.cursor >= this.buffer.length) return;
    const end = this.nextBoundary(this.cursor);
    this.buffer = this.buffer.slice(0, this.cursor) + this.buffer.slice(end);
  }

  moveLeft(): void {
    this.cursor = this.prevBoundary(this.cursor);
  }

  moveRight(): void {
    this.cursor = this.nextBoundary(this.cursor);
  }

  moveWordLeft(): void {
    let i = this.cursor;
    while (i > 0 && /\s/.test(this.buffer[i - 1] ?? "")) i--;
    while (i > 0 && !/\s/.test(this.buffer[i - 1] ?? "")) i--;
    this.cursor = i;
  }

  moveWordRight(): void {
    let i = this.cursor;
    while (i < this.buffer.length && !/\s/.test(this.buffer[i] ?? "")) i++;
    while (i < this.buffer.length && /\s/.test(this.buffer[i] ?? "")) i++;
    this.cursor = i;
  }

  moveHome(): void {
    const lineStart = this.buffer.lastIndexOf("\n", Math.max(0, this.cursor - 1));
    this.cursor = lineStart === -1 ? 0 : lineStart + 1;
  }

  moveEnd(): void {
    const lineEnd = this.buffer.indexOf("\n", this.cursor);
    this.cursor = lineEnd === -1 ? this.buffer.length : lineEnd;
  }

  deleteToLineStart(): void {
    const start = (() => {
      const idx = this.buffer.lastIndexOf("\n", Math.max(0, this.cursor - 1));
      return idx === -1 ? 0 : idx + 1;
    })();
    this.buffer = this.buffer.slice(0, start) + this.buffer.slice(this.cursor);
    this.cursor = start;
  }

  deleteToLineEnd(): void {
    const end = (() => {
      const idx = this.buffer.indexOf("\n", this.cursor);
      return idx === -1 ? this.buffer.length : idx;
    })();
    this.buffer = this.buffer.slice(0, this.cursor) + this.buffer.slice(end);
  }

  deleteWordBefore(): void {
    const before = this.cursor;
    this.moveWordLeft();
    const start = this.cursor;
    this.buffer = this.buffer.slice(0, start) + this.buffer.slice(before);
    this.cursor = start;
  }

  /**
   * Move one visual row up/down. Returns false at the buffer edge, which is the
   * signal for the caller to walk history instead.
   */
  moveUp(width: number): boolean {
    const layout = this.layout(width);
    if (layout.caretRow === 0) return false;
    this.moveToVisualRow(layout, layout.caretRow - 1, layout.caretCol, width);
    return true;
  }

  moveDown(width: number): boolean {
    const layout = this.layout(width);
    if (layout.caretRow >= layout.rows.length - 1) return false;
    this.moveToVisualRow(layout, layout.caretRow + 1, layout.caretCol, width);
    return true;
  }

  historyPrev(): boolean {
    if (this.histIndex === 0) return false;
    if (this.histIndex === this.history.length) this.saved = this.buffer;
    this.histIndex--;
    this.setBufferRaw(this.history[this.histIndex] ?? "");
    return true;
  }

  historyNext(): boolean {
    if (this.histIndex >= this.history.length) return false;
    this.histIndex++;
    this.setBufferRaw(this.histIndex === this.history.length ? this.saved : (this.history[this.histIndex] ?? ""));
    return true;
  }

  /** Drop a trailing `\` continuation marker (for the `\`+Enter gesture). */
  takeContinuation(): boolean {
    if (this.cursor !== this.buffer.length) return false;
    if (!this.buffer.endsWith("\\")) return false;
    this.buffer = this.buffer.slice(0, -1);
    this.cursor = this.buffer.length;
    return true;
  }

  /** Pure projection: wrapped rows plus the visual caret position. */
  layout(contentWidth: number): EditorLayout {
    const width = Math.max(4, contentWidth);
    const logicalLines = this.buffer.split("\n");
    const rows: string[] = [];
    let caretRow = 0;
    let caretCol = 0;
    let offset = 0;
    for (let li = 0; li < logicalLines.length; li++) {
      const line = logicalLines[li]!;
      const wrapped = wrapLineWithBounds(line, width);
      for (let ri = 0; ri < wrapped.length; ri++) {
        const row = wrapped[ri]!;
        const rowIndex = rows.length;
        rows.push(row.text);
        const inRow = this.cursor - offset;
        const isLastRow = ri === wrapped.length - 1;
        if (inRow >= row.start && (inRow < row.end || (isLastRow && inRow <= row.end))) {
          caretRow = rowIndex;
          caretCol = displayWidth(row.text.slice(0, Math.max(0, inRow - row.start)));
        }
      }
      offset += line.length + 1; // + the newline
    }
    if (rows.length === 0) rows.push("");
    if (caretRow >= rows.length) {
      caretRow = rows.length - 1;
      caretCol = displayWidth(rows[caretRow] ?? "");
    }
    return { rows, caretRow, caretCol };
  }

  private moveToVisualRow(layout: EditorLayout, targetRow: number, targetCol: number, width: number): void {
    // Reconstruct the code-unit offset of (row, col) in the buffer.
    const logicalLines = this.buffer.split("\n");
    let offset = 0;
    let rowIndex = 0;
    for (const line of logicalLines) {
      const wrapped = wrapLineWithBounds(line, Math.max(4, width));
      for (const row of wrapped) {
        if (rowIndex === targetRow) {
          let used = 0;
          let idx = row.start;
          while (idx < line.length) {
            const char = String.fromCodePoint(line.codePointAt(idx) ?? 0);
            const w = charWidth(char);
            if (used + w > targetCol) break;
            used += w;
            idx += char.length;
          }
          this.cursor = offset + idx;
          return;
        }
        rowIndex++;
      }
      offset += line.length + 1;
    }
    this.cursor = this.buffer.length;
  }

  private setBufferRaw(text: string): void {
    this.buffer = text;
    this.cursor = text.length;
  }

  private prevBoundary(index: number): number {
    if (index <= 0) return 0;
    let i = index - 1;
    const code = this.buffer.charCodeAt(i);
    if (code >= 0xdc00 && code <= 0xdfff && i > 0) i--;
    return i;
  }

  private nextBoundary(index: number): number {
    if (index >= this.buffer.length) return this.buffer.length;
    const code = this.buffer.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) return Math.min(this.buffer.length, index + 2);
    return index + 1;
  }
}

/** Wrap a submitted prompt for transcript echo (never loses indentation). */
export function echoPromptRows(text: string, width: number): string[] {
  return text.split("\n").flatMap((line) => hardWrap(line, Math.max(8, width)));
}

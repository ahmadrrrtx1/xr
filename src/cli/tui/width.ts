/**
 * Display width for the coding-agent TUI.
 *
 * Terminals are not byte streams: a CJK glyph or an emoji occupies two cells,
 * a combining mark occupies none, and ANSI escapes occupy none but must survive
 * clipping. Every layout decision in `src/cli/tui/` measures text with the
 * functions here, so a composer border stays straight on Japanese output and a
 * status bar clipped at the terminal edge never leaves a dangling escape
 * sequence behind.
 *
 * Pure and dependency-free (tested in test/cli/tui/width.test.ts).
 */

// eslint-disable-next-line no-control-regex
const ANSI_RE = /\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07/g;

/** Remove ANSI escapes (colours, cursor moves, OSC titles). */
export function stripAnsi(text: string): string {
  return text.replace(ANSI_RE, "");
}

/** Zero-width code points: combining marks, joiners, variation selectors. */
function isZeroWidth(cp: number): boolean {
  return (
    (cp >= 0x0300 && cp <= 0x036f) ||
    (cp >= 0x0483 && cp <= 0x0489) ||
    (cp >= 0x0591 && cp <= 0x05bd) ||
    (cp >= 0x0610 && cp <= 0x061a) ||
    (cp >= 0x064b && cp <= 0x065f) ||
    (cp >= 0x0e31 && cp <= 0x0e3a) ||
    (cp >= 0x1ab0 && cp <= 0x1aff) ||
    (cp >= 0x1dc0 && cp <= 0x1dff) ||
    (cp >= 0x20d0 && cp <= 0x20ff) ||
    (cp >= 0xfe00 && cp <= 0xfe0f) ||
    (cp >= 0xfe20 && cp <= 0xfe2f) ||
    cp === 0x200b ||
    cp === 0x200c ||
    cp === 0x200d ||
    cp === 0xfeff
  );
}

/** East-Asian wide / emoji ranges occupying two terminal cells. */
function isWide(cp: number): boolean {
  return (
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x2e80 && cp <= 0x303e) ||
    (cp >= 0x3041 && cp <= 0x33ff) ||
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0xa000 && cp <= 0xa4cf) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe30 && cp <= 0xfe4f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1f300 && cp <= 0x1f64f) ||
    (cp >= 0x1f900 && cp <= 0x1f9ff) ||
    (cp >= 0x1fa70 && cp <= 0x1faff) ||
    (cp >= 0x20000 && cp <= 0x3fffd)
  );
}

/** Cells one code point occupies. */
export function charWidth(char: string): number {
  const cp = char.codePointAt(0) ?? 0;
  if (cp === 0) return 0;
  if (cp < 32 || (cp >= 0x7f && cp < 0xa0)) return 0;
  if (isZeroWidth(cp)) return 0;
  return isWide(cp) ? 2 : 1;
}

/** Cells a string occupies once ANSI escapes are ignored. */
export function displayWidth(text: string): number {
  let width = 0;
  for (const char of stripAnsi(text)) width += charWidth(char);
  return width;
}

/**
 * Clip to `width` cells, appending `ellipsis` when something was dropped.
 * ANSI-aware: escapes keep their order and a reset is appended so colour never
 * leaks into the live composer drawn below.
 */
export function fitAnsi(text: string, width: number, ellipsis = "…"): string {
  if (width <= 0) return "";
  if (displayWidth(text) <= width) return text;
  const budget = Math.max(0, width - displayWidth(ellipsis));
  let used = 0;
  let out = "";
  let sawAnsi = false;
  for (let i = 0; i < text.length; ) {
    if (text[i] === "\x1b") {
      const match = /^\x1b\[[0-9;?]*[A-Za-z]/.exec(text.slice(i)) ?? /^\x1b\][^\x07]*\x07/.exec(text.slice(i));
      if (match) {
        out += match[0];
        sawAnsi = true;
        i += match[0].length;
        continue;
      }
    }
    const char = String.fromCodePoint(text.codePointAt(i) ?? 0);
    const w = charWidth(char);
    if (used + w > budget) break;
    out += char;
    used += w;
    i += char.length;
  }
  return `${out}${ellipsis}${sawAnsi ? "\x1b[0m" : ""}`;
}

/** Pad to exactly `width` cells (never truncates; callers clip first). */
export function padTo(text: string, width: number): string {
  const missing = width - displayWidth(text);
  return missing > 0 ? text + " ".repeat(missing) : text;
}

/**
 * Hard-wrap plain text at `width` cells, breaking on code-point boundaries.
 * Used for composer input, where the user's own newlines are authoritative and
 * re-flowing words would move the caret under them.
 */
export function hardWrap(text: string, width: number): string[] {
  if (width <= 0) return [text];
  const rows: string[] = [];
  for (const line of text.split("\n")) {
    if (line === "") {
      rows.push("");
      continue;
    }
    let row = "";
    let used = 0;
    for (const char of line) {
      const w = charWidth(char);
      if (used + w > width && row !== "") {
        rows.push(row);
        row = "";
        used = 0;
      }
      row += char;
      used += w;
    }
    rows.push(row);
  }
  return rows;
}

/** Soft-wrap prose on word boundaries; long words are hard-broken. */
export function wordWrap(text: string, width: number): string[] {
  if (width <= 0) return [text];
  const rows: string[] = [];
  for (const paragraph of text.split("\n")) {
    if (paragraph === "") {
      rows.push("");
      continue;
    }
    let row = "";
    for (const word of paragraph.split(/(\s+)/)) {
      if (word === "") continue;
      if (/^\s+$/.test(word)) {
        if (row !== "") row += " ";
        continue;
      }
      if (displayWidth(row) + displayWidth(word) <= width) {
        row += word;
        continue;
      }
      if (row !== "") {
        rows.push(row.replace(/\s+$/, ""));
        row = "";
      }
      if (displayWidth(word) <= width) {
        row = word;
        continue;
      }
      const pieces = hardWrap(word, width);
      rows.push(...pieces.slice(0, -1));
      row = pieces[pieces.length - 1] ?? "";
    }
    if (row.trim() !== "") rows.push(row.replace(/\s+$/, ""));
  }
  return rows.length > 0 ? rows : [""];
}

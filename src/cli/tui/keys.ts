/**
 * Keyboard decoding for the coding-agent TUI.
 *
 * One incremental parser handles the whole keyboard surface the agent needs:
 * cursor/editing keys, Home/End, PageUp/PageDown, Ctrl chords, Alt chords,
 * Shift+Enter (CSI-u and Alt+Enter), and bracketed paste — including a paste
 * that is split across several `data` chunks, which is the normal case for a
 * large paste.
 *
 * The parser is a pure state machine (`feed()` in, `Key[]` out) so it can be
 * tested without a terminal. `src/cli/coder/tty.ts` owns the raw-mode stdin
 * listener and feeds chunks here; nothing else may read stdin while the TUI is
 * running.
 */

export type KeyName =
  | "char"
  | "paste"
  | "enter"
  | "newline"
  | "tab"
  | "shift-tab"
  | "backspace"
  | "delete"
  | "insert"
  | "left"
  | "right"
  | "up"
  | "down"
  | "home"
  | "end"
  | "page-up"
  | "page-down"
  | "escape"
  | `ctrl-${string}`
  | `alt-${string}`;

export interface Key {
  name: KeyName;
  /** Printable text for `char` (one or more code points) and `paste`. */
  char?: string;
  /** Pasted text for `paste`. */
  text?: string;
}

const CSI_LETTER: Record<string, KeyName> = {
  A: "up",
  B: "down",
  C: "right",
  D: "left",
  H: "home",
  F: "end",
  Z: "shift-tab",
};

const CSI_TILDE: Record<string, KeyName> = {
  "1": "home",
  "2": "insert",
  "3": "delete",
  "4": "end",
  "5": "page-up",
  "6": "page-down",
  "7": "home",
  "8": "end",
};

const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";

/** Modifier number from an xterm CSI parameter (`1;5C` → 5). */
function modifierPrefix(mod: string | undefined): string {
  switch (mod) {
    case "2":
      return "shift-";
    case "3":
      return "alt-";
    case "4":
      return "shift-alt-";
    case "5":
      return "ctrl-";
    case "6":
      return "shift-ctrl-";
    case "7":
      return "alt-ctrl-";
    case "8":
      return "shift-alt-ctrl-";
    default:
      return "";
  }
}

/** Map a CSI sequence (`params` + final byte) to a key, or null when unknown. */
function csiKey(params: string, final: string): Key | null {
  const parts = params.split(";").filter((p) => p !== "");
  // Shift+Enter arrives as a CSI-u sequence in terminals with modifyOtherKeys.
  if (final === "u") {
    const code = Number(parts[0]);
    const prefix = modifierPrefix(parts[1]);
    if (code === 13) return { name: prefix.includes("shift") || prefix.includes("alt") ? "newline" : "enter" };
    if (code === 9) return { name: prefix.includes("shift") ? "shift-tab" : "tab" };
    if (code === 27) return { name: "escape" };
    if (code >= 32 && code <= 0x10ffff) {
      const char = String.fromCodePoint(code);
      return prefix ? { name: `${prefix}${char.toLowerCase()}` as KeyName, char } : { name: "char", char };
    }
    return null;
  }
  if (final === "~") {
    const base = CSI_TILDE[parts[0] ?? ""];
    if (!base) return null;
    const prefix = modifierPrefix(parts[1]);
    return prefix ? { name: `${prefix}${base}` as KeyName } : { name: base };
  }
  const base = CSI_LETTER[final];
  if (!base) return null;
  const prefix = modifierPrefix(parts[1]);
  return prefix ? { name: `${prefix}${base}` as KeyName } : { name: base };
}

/**
 * Incremental key parser. Feed decoded UTF-8 strings; get keys back.
 *
 * State that survives between `feed()` calls is deliberate: bracketed paste and
 * an escape sequence split across reads must not turn into stray characters.
 */
export class KeyParser {
  private paste: string | null = null;
  private pending = "";

  feed(chunk: string): Key[] {
    const data = this.pending + chunk;
    this.pending = "";
    const keys: Key[] = [];
    let i = 0;

    while (i < data.length) {
      // ── Inside a bracketed paste: everything is text until the end marker ──
      if (this.paste !== null) {
        const end = data.indexOf(PASTE_END, i);
        if (end === -1) {
          // Hold back a suffix that may be the start of the end marker; the
          // marker itself can be split across reads (normal for large pastes).
          const rest = data.slice(i);
          const keep = partialSuffixLength(rest, PASTE_END);
          this.paste += rest.slice(0, rest.length - keep);
          this.pending = rest.slice(rest.length - keep);
          i = data.length;
          continue;
        }
        this.paste += data.slice(i, end);
        keys.push({ name: "paste", text: normalizePaste(this.paste) });
        this.paste = null;
        i = end + PASTE_END.length;
        continue;
      }

      const ch = data[i]!;

      if (ch === "\x1b") {
        const rest = data.slice(i);
        if (rest.startsWith(PASTE_START)) {
          this.paste = "";
          i += PASTE_START.length;
          continue;
        }
        const csi = /^\x1b\[([0-9;]*)([A-Za-z~])/.exec(rest);
        if (csi) {
          const key = csiKey(csi[1] ?? "", csi[2]!);
          if (key) keys.push(key);
          i += csi[0].length;
          continue;
        }
        const ss3 = /^\x1bO([A-Za-z])/.exec(rest);
        if (ss3) {
          const base = CSI_LETTER[ss3[1]!];
          if (base) keys.push({ name: base });
          i += ss3[0].length;
          continue;
        }
        if (rest.startsWith("\x1b\r") || rest.startsWith("\x1b\n")) {
          keys.push({ name: "newline" });
          i += 2;
          continue;
        }
        if (rest.length === 1) {
          // A lone ESC at the end of a chunk is the Escape key.
          keys.push({ name: "escape" });
          i += 1;
          continue;
        }
        if (/^\x1b\[[0-9;]*$/.test(rest)) {
          // Incomplete CSI: wait for the rest of the sequence.
          this.pending = rest;
          i = data.length;
          continue;
        }
        // Alt+<key>: keep the printable character so alt-b/alt-f can move by word.
        const altChar = String.fromCodePoint(rest.codePointAt(1) ?? 0);
        const lower = altChar.toLowerCase();
        keys.push({ name: `alt-${lower}` as KeyName, char: altChar });
        i += 1 + altChar.length;
        continue;
      }

      if (ch === "\r") {
        if (data[i + 1] === "\n") {
          keys.push({ name: "enter" });
          i += 2;
          continue;
        }
        keys.push({ name: "enter" });
        i += 1;
        continue;
      }
      if (ch === "\n") {
        // Ctrl+J is the portable "insert newline" gesture (Enter submits).
        keys.push({ name: "newline" });
        i += 1;
        continue;
      }
      if (ch === "\t") {
        keys.push({ name: "tab" });
        i += 1;
        continue;
      }
      if (ch === "\x7f" || ch === "\b") {
        keys.push({ name: "backspace" });
        i += 1;
        continue;
      }

      const code = ch.codePointAt(0) ?? 0;
      if (code >= 1 && code <= 26) {
        keys.push({ name: `ctrl-${String.fromCharCode(code + 96)}` as KeyName });
        i += 1;
        continue;
      }
      if (code < 32) {
        // Other control bytes carry no meaning for the composer.
        i += 1;
        continue;
      }

      // Accumulate a printable run into one key (fewer redraws per keystroke).
      let run = "";
      while (i < data.length) {
        const c = data[i]!;
        const cp = c.codePointAt(0) ?? 0;
        if (c === "\x1b" || cp < 32 || c === "\x7f") break;
        run += c;
        i += c.length;
      }
      if (run) keys.push({ name: "char", char: run });
    }

    return keys;
  }

  /** True while a bracketed paste is still incomplete. */
  get inPaste(): boolean {
    return this.paste !== null;
  }
}

/** Length of the longest suffix of `text` that is a prefix of `marker`. */
export function partialSuffixLength(text: string, marker: string): number {
  for (let n = Math.min(marker.length - 1, text.length); n > 0; n--) {
    if (text.endsWith(marker.slice(0, n))) return n;
  }
  return 0;
}

/** Normalize newlines in pasted text; drop NULs and other control bytes. */
export function normalizePaste(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "")
    .replace(/\t/g, "  ");
}

/** Convenience for tests and one-shot decoding. */
export function parseKeys(chunk: string): Key[] {
  return new KeyParser().feed(chunk);
}

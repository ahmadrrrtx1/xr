/**
 * Bottom-anchored live region for the coding-agent TUI.
 *
 * The transcript streams into normal scrollback (so terminals keep selection,
 * copy and scrollback behaviour), while the composer, the command palette and
 * the status line live in a small region pinned under it. This class owns that
 * region and the one line of partial output currently above it.
 *
 * The invariant is simple and is what makes repainting cheap and flicker-free:
 * after every render the cursor sits at the first row of the live region. A
 * render therefore only has to move up over the open partial line, clear to the
 * end of the screen, and draw both again.
 */

import { displayWidth } from "./width.ts";

export class Viewport {
  private live: string[] = [];
  private partial: string | null = null;
  private partialRows = 0;
  private drawn = 0;

  constructor(
    private readonly write: (text: string) => void,
    private readonly width: () => number,
    private readonly maxLiveRows: () => number = () => 14,
  ) {}

  /** Replace the live block (composer + palette + status). */
  setLive(lines: readonly string[]): void {
    this.live = [...lines];
    this.render();
  }

  get liveLines(): readonly string[] {
    return this.live;
  }

  /** Show streamed text on the single open line above the live block. */
  setPartial(text: string): void {
    this.partial = text;
    this.render();
  }

  /** Finish the open line (a newline is written) and leave the live block. */
  commitPartial(text?: string): void {
    const final = text ?? this.partial;
    this.erase();
    if (final !== null) this.write(`${final}\n`);
    this.partial = null;
    this.partialRows = 0;
    this.writeLive();
  }

  get hasPartial(): boolean {
    return this.partial !== null;
  }

  /** Commit finished lines to scrollback, above the live block. */
  /**
   * Print finished lines above the live block. `redraw` is false when the
   * caller repaints the block itself (the TUI does), which avoids writing the
   * previous frame and then erasing it.
   */
  printLines(lines: readonly string[], redraw = true): void {
    if (lines.length === 0) return;
    this.erase();
    this.write(`${lines.join("\n")}\n`);
    // An open streamed line survives output printed above it.
    if (this.partial !== null) {
      this.write(this.partial);
      this.partialRows = rowsFor(this.partial, this.width());
      this.write("\n");
    }
    if (redraw) this.writeLive();
    else this.drawn = 0;
  }

  /** Forget the live block without drawing it (used when suspending the TUI). */
  clear(): void {
    this.erase();
    this.live = [];
  }

  /** Terminal was resized: geometry (and therefore row counts) changed. */
  reset(): void {
    this.write("\r\x1b[J");
    this.drawn = 0;
    this.partialRows = 0;
    this.writeLive();
  }

  /** Exit: keep the open partial line, drop the live block, no trailing cursor moves. */
  dispose(): void {
    this.erase();
    if (this.partial !== null) this.write(`${this.partial}\n`);
    this.partial = null;
    this.partialRows = 0;
    this.live = [];
  }

  /** Repaint the live block after external output (used by async notices). */
  redraw(): void {
    this.render();
  }

  private render(): void {
    this.erase();
    if (this.partial !== null) {
      this.write(this.partial);
      this.partialRows = rowsFor(this.partial, this.width());
      this.write("\n");
    }
    this.writeLive();
  }

  private writeLive(): void {
    if (this.live.length === 0) {
      this.drawn = 0;
      return;
    }
    this.write(this.live.join("\n"));
    this.drawn = this.live.length;
    if (this.drawn > 1) this.write(`\r\x1b[${this.drawn - 1}A`);
  }

  private erase(): void {
    if (this.partial !== null && this.partialRows > 0) this.write(`\x1b[${this.partialRows}A`);
    this.write("\r\x1b[J");
    this.drawn = 0;
    this.partialRows = 0;
  }
}

/** Rows a single logical line occupies at `width` cells. */
export function rowsFor(text: string, width: number): number {
  const w = Math.max(1, width);
  return Math.max(1, Math.ceil(displayWidth(text) / w));
}

/**
 * Incremental markdown for streamed model output.
 *
 * Unlike `src/cli/coder/markdown.ts` (line-buffered, used by the non-interactive
 * printer), the TUI needs to show the line the model is still writing. This
 * renderer emits a committed line whenever a newline arrives and a partial
 * rendering of the open line in between, while keeping fenced-code state.
 */

import { style } from "../coder/style.ts";
import { formatProse } from "../coder/markdown.ts";

export interface StreamSink {
  /** A finished line, ready to be printed above the live region. */
  line(text: string): void;
  /** The open line, re-rendered as it grows. */
  partial(text: string): void;
}

export class StreamRenderer {
  private buffer = "";
  private inFence = false;
  private fenceLabel = "";

  push(delta: string, sink: StreamSink): void {
    if (!delta) return;
    this.buffer += delta;
    let index = this.buffer.indexOf("\n");
    while (index >= 0) {
      const line = this.buffer.slice(0, index);
      this.buffer = this.buffer.slice(index + 1);
      sink.line(this.completeLine(line));
      index = this.buffer.indexOf("\n");
    }
    if (this.buffer.length > 0) sink.partial(this.partialLine(this.buffer));
  }

  /** Finish any open line/fence (never drops text). */
  flush(sink: StreamSink): void {
    if (this.buffer.length > 0) {
      sink.line(this.completeLine(this.buffer));
      this.buffer = "";
    }
    if (this.inFence) {
      this.inFence = false;
      this.fenceLabel = "";
    }
  }

  get openLine(): string {
    return this.buffer;
  }

  private completeLine(line: string): string {
    const trimmed = line.trimStart();
    if (trimmed.startsWith("```")) {
      if (this.inFence) {
        this.inFence = false;
        this.fenceLabel = "";
        return "";
      }
      this.inFence = true;
      const info = trimmed.slice(3).trim();
      this.fenceLabel = info;
      return info ? style.dim(`┄ ${info}`) : style.dim("┄");
    }
    if (this.inFence) return style.codeBg(`  ${line}`);
    return formatProse(line);
  }

  private partialLine(line: string): string {
    if (this.inFence) return style.codeBg(`  ${line}`);
    return formatProse(line);
  }
}

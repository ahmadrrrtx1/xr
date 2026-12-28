/**
 * Rendering gates for the TUI chrome: diffs show real line numbers, approval
 * panels name the target before any key is accepted, the status line carries
 * tokens and spend, and nothing overflows the terminal width.
 */

import { beforeAll, describe, expect, test } from "bun:test";
import { initStyle } from "../../../src/cli/coder/style.ts";
import { approvalFallback, approvalKeys, renderApprovalPanel, renderChoiceHints } from "../../../src/cli/tui/approval.ts";
import { renderBanner } from "../../../src/cli/tui/banner.ts";
import { caretAt, renderMenuRows, statusLabelText } from "../../../src/cli/tui/chrome.ts";
import { SLASH_COMMANDS } from "../../../src/cli/tui/commands.ts";
import { diffStats, renderDiff } from "../../../src/cli/tui/diffview.ts";
import { renderBusyLine, renderStatusBar, formatTokens, formatUsd, formatElapsed } from "../../../src/cli/tui/status.ts";
import { renderTurnSummary, costFromMeter, tokensFromMeter } from "../../../src/cli/tui/summary.ts";
import { StreamRenderer } from "../../../src/cli/tui/stream.ts";
import { Viewport, rowsFor } from "../../../src/cli/tui/viewport.ts";
import { displayWidth, stripAnsi } from "../../../src/cli/tui/width.ts";
import type { ApprovalInfo, TurnSummary } from "../../../src/cli/coder/ui.ts";

beforeAll(() => initStyle({ isTTY: false, noColor: true }));

const PATCH = [
  "--- a/src/x.ts",
  "+++ b/src/x.ts",
  "@@ -1,3 +1,4 @@",
  " one",
  "-two",
  "+2",
  "+three",
  " four",
].join("\n");

describe("diff view", () => {
  test("counts come from the patch, not from guesses", () => {
    expect(diffStats(PATCH)).toMatchObject({ added: 2, removed: 1 });
  });

  test("renders numbered hunks and colour-free text is still readable", () => {
    const rendered = renderDiff(PATCH, { width: 80, maxLines: 20 });
    const text = stripAnsi(rendered.lines.join("\n"));
    expect(text).toContain("@@ -1,3 +1,4 @@");
    expect(text).toContain("+2");
    expect(text).toContain("-two");
    expect(rendered.added).toBe(2);
    expect(rendered.removed).toBe(1);
    expect(rendered.hidden).toBe(0);
    for (const line of rendered.lines) expect(displayWidth(line)).toBeLessThanOrEqual(80);
  });

  test("truncation is explicit, never silent", () => {
    const big = ["@@ -1,20 +1,20 @@", ...Array.from({ length: 20 }, (_, i) => ` line ${i}`)].join("\n");
    const rendered = renderDiff(big, { width: 60, maxLines: 5 });
    expect(rendered.hidden).toBeGreaterThan(0);
    expect(stripAnsi(rendered.lines.join("\n"))).toContain("more diff line");
  });
});

describe("approval panel", () => {
  const edit: ApprovalInfo = {
    kind: "edit",
    tool: "write_file",
    subject: "src/x.ts",
    preview: PATCH,
    decision: { action: "ask", reason: "requires approval" },
  };

  test("an edit panel names the file and shows the diff before a key is read", () => {
    const panel = stripAnsi(renderApprovalPanel(edit, { width: 80 }).join("\n"));
    expect(panel).toContain("src/x.ts");
    expect(panel).toContain("+2");
    expect(panel).toContain("Approve edit");
  });

  test("a dangerous shell command is shown with its reason", () => {
    const shell: ApprovalInfo = {
      kind: "shell",
      tool: "shell",
      subject: "sudo rm -rf /",
      preview: "sudo rm -rf /",
      decision: { action: "ask", reason: "dangerous command: privilege escalation", dangerous: "privilege escalation (sudo)" },
    };
    const panel = stripAnsi(renderApprovalPanel(shell, { width: 80 }).join("\n"));
    expect(panel).toContain("$ sudo rm -rf /");
    expect(panel).toContain("dangerous");
  });

  test("keys are the policy's keys, and the safe answer is the default", () => {
    expect(approvalKeys("edit", true)).toEqual(["y", "n", "a", "d", "v"]);
    expect(approvalKeys("shell", true)).toEqual(["y", "n", "a", "d", "k"]);
    expect(approvalKeys("edit", false)).not.toContain("d");
    expect(approvalFallback("edit")).toBe("y");
    expect(approvalFallback("shell")).toBe("n");
    expect(stripAnsi(renderChoiceHints("edit", true, 100))).toContain("approve once");
  });
});

describe("status line", () => {
  test("formatters are compact and honest", () => {
    expect(formatTokens(0)).toBe("0 tok");
    expect(formatTokens(999)).toBe("999 tok");
    expect(formatTokens(1234)).toBe("1.2k tok");
    expect(formatTokens(2_400_000)).toBe("2.40M tok");
    expect(formatUsd(0)).toBe("$0");
    expect(formatUsd(0.0042)).toBe("$0.0042");
    expect(formatUsd(1.5)).toBe("$1.50");
    expect(formatElapsed(3_000)).toBe("3s");
    expect(formatElapsed(63_000)).toBe("1m03s");
  });

  test("shows route, spend, tokens and the approval mode without overflowing", () => {
    const bar = stripAnsi(
      renderStatusBar(
        {
          model: "claude-sonnet-4",
          provider: "anthropic",
          mode: "agent",
          approvals: "default",
          cwd: "/home/dev/xr",
          branch: "main",
          dirtyFiles: 2,
          inputTokens: 900,
          outputTokens: 300,
          costUsd: 0.0123,
          budgetUsd: 0.25,
        },
        100,
      ),
    );
    expect(bar).toContain("claude-sonnet-4");
    expect(bar).toContain("anthropic");
    expect(bar).toContain("main");
    expect(bar).toContain("1.2k tok");
    expect(bar).toContain("$0.0123/$0.25");
    expect(displayWidth(bar)).toBeLessThanOrEqual(100);
  });

  test("a narrow terminal drops context before it clips a number", () => {
    const bar = stripAnsi(
      renderStatusBar(
        { model: "m", provider: "p", approvals: "default", cwd: "/x", branch: "b", inputTokens: 10, costUsd: 0.5 },
        40,
      ),
    );
    expect(bar).toContain("$0.50");
    expect(displayWidth(bar)).toBeLessThanOrEqual(40);
  });

  test("busy line names the work and the cancel gesture", () => {
    const busy = stripAnsi(renderBusyLine({ approvals: "default", cwd: "/x", busy: true, label: "generating", elapsedMs: 2000, spinner: 0 }, 80));
    expect(busy).toContain("generating");
    expect(busy).toContain("2s");
    expect(busy).toContain("esc cancels");
  });

  test("canonical status ids are humanised, unknown ids pass through", () => {
    expect(statusLabelText("awaiting_approval")).toBe("waiting for your approval");
    expect(statusLabelText("something_new")).toBe("something_new");
  });
});

describe("banner", () => {
  test("states the model, location, rules and limits it was given", () => {
    const banner = stripAnsi(
      renderBanner(
        {
          version: "1.2.0-preview.7",
          provider: "anthropic",
          model: "claude-sonnet-4",
          cwd: "/work/xr",
          branch: "main",
          changedFiles: 3,
          projectKinds: ["node", "bun"],
          fileCount: 421,
          rulesSource: "AGENTS.md",
          budgetUsd: 0.25,
          approvals: "default",
        },
        100,
      ).join("\n"),
    );
    expect(banner).toContain("1.2.0-preview.7");
    expect(banner).toContain("anthropic/claude-sonnet-4");
    expect(banner).toContain("main");
    expect(banner).toContain("421 files");
    expect(banner).toContain("AGENTS.md");
    expect(banner).toContain("$0.25 per task");
  });

  test("every banner row fits the width", () => {
    const lines = renderBanner({ version: "9.9.9", cwd: "/x".repeat(200), approvals: "default" }, 40);
    for (const line of lines) expect(displayWidth(line)).toBeLessThanOrEqual(40);
  });
});

describe("composer chrome", () => {
  test("the caret is inverse video and survives wide glyphs", () => {
    const rendered = caretAt("日本", 1);
    expect(rendered).toContain("\x1b[7m");
    expect(stripAnsi(rendered)).toBe("日本");
    expect(caretAt("ab", 5)).toContain("\x1b[7m");
  });

  test("menu rows are clipped to the terminal width", () => {
    const rows = renderMenuRows(SLASH_COMMANDS, 0, 30);
    for (const row of rows) expect(displayWidth(row)).toBeLessThanOrEqual(30);
  });
});

describe("streamed markdown", () => {
  test("committed lines and the open line are separated", () => {
    const lines: string[] = [];
    const partials: string[] = [];
    const renderer = new StreamRenderer();
    const sink = { line: (t: string) => lines.push(t), partial: (t: string) => partials.push(t) };
    renderer.push("hello **wor", sink);
    renderer.push("ld**\nnext", sink);
    renderer.flush(sink);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("hello");
    expect(lines[0]).not.toContain("**");
    expect(partials.length).toBeGreaterThan(0);
  });

  test("fenced code is marked and never loses content", () => {
    const lines: string[] = [];
    const renderer = new StreamRenderer();
    const sink = { line: (t: string) => lines.push(t), partial: () => {} };
    renderer.push("```ts\nconst x = 1;\n```\n", sink);
    const text = stripAnsi(lines.join("\n"));
    expect(text).toContain("┄ ts");
    expect(text).toContain("const x = 1;");
  });
});

describe("turn summary", () => {
  const summary: TurnSummary = {
    stopped: "done",
    steps: 3,
    filesChanged: ["src/a.ts", "src/b.ts"],
    commands: ["npm test"],
    denied: 0,
    autoDenied: 0,
    inputTokens: 900,
    outputTokens: 300,
    meter: "💰 1.2k tok ≈ $0.0042 / $0.25 estimated admission threshold",
  };

  test("reports edits, commands, tokens and spend", () => {
    const text = stripAnsi(renderTurnSummary(summary).join("\n"));
    expect(text).toContain("edited src/a.ts, src/b.ts");
    expect(text).toContain("1 command ok");
    expect(text).toContain("1.2k tok");
    expect(text).toContain("$0.0042");
  });

  test("a budget stop is not dressed up as success", () => {
    const text = stripAnsi(renderTurnSummary({ ...summary, stopped: "budget" }).join("\n"));
    expect(text).toContain("budget governor");
  });

  test("meter parsing understands the engine's own format", () => {
    expect(costFromMeter("💰 1.2k tok ≈ $0.0042 / $0.25")).toBe(0.0042);
    expect(costFromMeter("💰 900 tok (no provider token fee)")).toBeUndefined();
    expect(tokensFromMeter("💰 1.2k tok ≈ $0.0042")).toBe(1200);
    expect(tokensFromMeter("💰 12.5M tok")).toBe(12_500_000);
  });
});

describe("viewport", () => {
  test("repaints erase the block, print above it and return to its top", () => {
    let out = "";
    const viewport = new Viewport((text) => (out += text), () => 40);
    viewport.setLive(["composer", "status"]);
    expect(out).toContain("composer");
    expect(out).toContain("\x1b[1A");
    out = "";
    viewport.printLines(["transcript"]);
    expect(out).toContain("transcript\n");
    expect(out).toContain("composer");
    out = "";
    viewport.dispose();
    expect(out).toContain("\r\x1b[J");
    expect(out).not.toContain("composer");
  });

  test("an open streamed line is committed once and stays above the block", () => {
    let out = "";
    const viewport = new Viewport((text) => (out += text), () => 40);
    viewport.setLive(["live"]);
    viewport.setPartial("half");
    out = "";
    viewport.commitPartial();
    expect(out).toContain("half\n");
    expect(out).toContain("live");
    expect(viewport.hasPartial).toBe(false);
  });

  test("row counting wraps on cell width", () => {
    expect(rowsFor("abc", 10)).toBe(1);
    expect(rowsFor("x".repeat(21), 10)).toBe(3);
    expect(rowsFor("日本語", 4)).toBe(2);
  });
});

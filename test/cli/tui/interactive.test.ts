/**
 * End-to-end terminal UX: drive the real TUI through a fake TTY and assert what
 * a user would see — streamed answer, approval panel, summary line and a clean
 * exit. This is the regression test for "the terminal still works" that a unit
 * test of the renderer cannot give.
 */

import { expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { runCoder, tuiAvailable } from "../../../src/cli/coder/index.ts";
import type { AgentPort } from "../../../src/cli/coder/session.ts";
import { Terminal } from "../../../src/cli/coder/tty.ts";

async function waitFor(predicate: () => boolean, timeoutMs = 4000, screen?: () => string): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) {
      throw new Error(`timed out waiting for terminal output\n--- screen ---\n${screen ? screen() : ""}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function fakeTty() {
  const input = new PassThrough() as unknown as NodeJS.ReadStream;
  Object.defineProperty(input, "isTTY", { value: true, configurable: true });
  Object.defineProperty(input, "setRawMode", { value: () => input, configurable: true });
  const output: string[] = [];
  const stdoutTty = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
  Object.defineProperty(process.stdout, "isTTY", { value: true, configurable: true });
  const write = spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
    output.push(String(chunk));
    return true;
  });
  const restore = () => {
    write.mockRestore();
    if (stdoutTty) Object.defineProperty(process.stdout, "isTTY", stdoutTty);
    else delete (process.stdout as { isTTY?: boolean }).isTTY;
    input.destroy();
  };
  return { input, output, restore };
}

/**
 * `tuiAvailable` refuses the full-screen TUI when the environment says it is not
 * a terminal (`CI`, `XR_CI`, `NO_TUI`, `XR_CLI_PLAIN=1`, `TERM=dumb`). On a
 * hosted runner `CI=true`, so these tests silently exercised the plain REPL and
 * timed out waiting for a screen that was never going to be drawn — green
 * locally, red on every PR. A test that drives the TUI must pin the environment
 * it needs instead of inheriting the runner's, and restore it afterwards.
 */
function forceTuiEnv(): () => void {
  const keys = ["CI", "XR_CI", "NO_TUI", "XR_CLI_PLAIN", "TERM"] as const;
  const saved = new Map<string, string | undefined>();
  for (const key of keys) {
    saved.set(key, process.env[key]);
    delete process.env[key];
  }
  process.env.TERM = "xterm-256color";
  return () => {
    for (const key of keys) {
      const value = saved.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
}

test("a turn streams, renders a summary and exits on ctrl+d", async () => {
  const dir = mkdtempSync(join(tmpdir(), "xr-tui-turn-"));
  const config = join(dir, "cli.json");
  writeFileSync(config, JSON.stringify({ provider: "ollama", model: "qwen2.5:7b" }));
  const tty = fakeTty();
  const term = new Terminal(tty.input);
  const restoreEnv = forceTuiEnv();
  const agent: AgentPort = {
    async runTask(_task, _mode, overrides) {
      overrides.onStreamEvent?.({ type: "status", status: "generating" });
      overrides.onStreamEvent?.({ type: "token", text: "I read the file." });
      overrides.onStreamEvent?.({ type: "usage", usage: { inTokens: 12, outTokens: 4 }, usdEstimate: 0.0005 });
      return { sessionId: "s", finalMessage: "I read the file.", steps: 1, stopped: "done", inputTokens: 12, outputTokens: 4 };
    },
  };
  try {
    // Fail loudly here rather than by timing out on a screen that never draws.
    expect(tuiAvailable({ agent, term })).toBe(true);
    const run = runCoder(
      { print: false, json: false, diffOnly: false, approveAll: false, noHistory: true, noColor: true, cwd: dir, configPath: config },
      { agent, term },
    );
    await waitFor(() => tty.output.join("").includes("coding agent"));
    tty.input.write("explain this repo\r");
    await waitFor(() => tty.output.join("").includes("I read the file."));
    await waitFor(() => tty.output.join("").includes("no files edited"));
    tty.input.write("\x04");
    const exit = await run;
    expect(exit).toBe(0);
    const screen = tty.output.join("");
    expect(screen).toContain("❯ explain this repo");
    expect(screen).toContain("16 tok");
    expect(screen).toContain("bye");
  } finally {
    restoreEnv();
    tty.restore();
    term.stop();
    rmSync(dir, { recursive: true, force: true });
  }
}, 20_000);

test("an edit is shown as a numbered diff and needs an explicit yes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "xr-tui-approve-"));
  const config = join(dir, "cli.json");
  writeFileSync(config, JSON.stringify({ provider: "ollama", model: "qwen2.5:7b" }));
  const tty = fakeTty();
  const term = new Terminal(tty.input);
  const restoreEnv = forceTuiEnv();
  let approvals = 0;
  const agent: AgentPort = {
    async runTask(_task, _mode, overrides) {
      const ok = await overrides.approve?.({
        tool: "write_file",
        args: { path: "hello.txt", content: "hello\n" },
        reason: "test",
      } as never);
      approvals++;
      return {
        sessionId: "s",
        finalMessage: ok ? "wrote hello.txt" : "denied",
        steps: 1,
        stopped: "done",
        inputTokens: 1,
        outputTokens: 1,
      };
    },
  };
  try {
    expect(tuiAvailable({ agent, term })).toBe(true);
    const run = runCoder(
      { print: false, json: false, diffOnly: false, approveAll: false, noHistory: true, noColor: true, cwd: dir, configPath: config },
      { agent, term },
    );
    await waitFor(() => tty.output.join("").includes("coding agent"));
    tty.input.write("create hello.txt\r");
    await waitFor(() => tty.output.join("").includes("Approve edit"), 4000, () => tty.output.join(""));
    const panel = tty.output.join("");
    expect(panel).toContain("hello.txt");
    expect(panel).toContain("+1");
    expect(panel).toContain("[y] approve once");
    tty.input.write("y");
    await waitFor(() => tty.output.join("").includes("✓"), 4000, () => tty.output.join(""));
    expect(approvals).toBe(1);
    tty.input.write("\x04");
    expect(await run).toBe(0);
  } finally {
    restoreEnv();
    tty.restore();
    term.stop();
    rmSync(dir, { recursive: true, force: true });
  }
}, 20_000);

test("XR_CLI_PLAIN=1 keeps the linear line REPL as an accessibility/scripting fallback", async () => {
  const dir = mkdtempSync(join(tmpdir(), "xr-tui-plain-"));
  const config = join(dir, "cli.json");
  writeFileSync(config, JSON.stringify({ provider: "ollama", model: "qwen2.5:7b" }));
  const tty = fakeTty();
  const term = new Terminal(tty.input);
  const previous = process.env.XR_CLI_PLAIN;
  process.env.XR_CLI_PLAIN = "1";
  const agent: AgentPort = {
    async runTask() {
      throw new Error("no task should run");
    },
  };
  try {
    const run = runCoder(
      { print: false, json: false, diffOnly: false, approveAll: false, noHistory: true, noColor: true, cwd: dir, configPath: config },
      { agent, term },
    );
    await waitFor(() => tty.output.join("").includes("Type a task or @file"));
    tty.input.write("\x04");
    expect(await run).toBe(0);
  } finally {
    if (previous === undefined) delete process.env.XR_CLI_PLAIN;
    else process.env.XR_CLI_PLAIN = previous;
    tty.restore();
    term.stop();
    rmSync(dir, { recursive: true, force: true });
  }
}, 20_000);

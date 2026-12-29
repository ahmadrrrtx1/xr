/**
 * The TUI's session adapter: route/budget/approval changes apply to the next
 * engine call, and token/cost accounting is counted exactly once from engine
 * evidence (result counters or `usage` events, never both).
 */

import { describe, expect, test } from "bun:test";
import type { AgentResult } from "../../../src/core/agent.ts";
import type { ChatStreamEvent } from "../../../src/core/types.ts";
import type { AgentRunOverrides } from "../../../src/services/agent-service.ts";
import { CoderSession, type AgentPort } from "../../../src/cli/coder/session.ts";
import type { ApprovalInfo, CoderUI, TurnSummary } from "../../../src/cli/coder/ui.ts";

class RecordingUI implements CoderUI {
  readonly canPrompt = false;
  readonly notices: string[] = [];
  readonly summaries: TurnSummary[] = [];
  readonly statuses: string[] = [];
  readonly usages: Array<{ inputTokens: number; outputTokens: number; usd?: number }> = [];
  banner(): void {}
  notice(message: string): void {
    this.notices.push(message);
  }
  thinking(): void {}
  status(label: string): void {
    this.statuses.push(label);
  }
  usage(info: { inputTokens: number; outputTokens: number; usd?: number }): void {
    this.usages.push(info);
  }
  token(): void {}
  toolCall(): void {}
  toolResult(): void {}
  approvalRequest(_info: ApprovalInfo): void {}
  async promptApproval(): Promise<string> {
    return "y";
  }
  diff(): void {}
  summary(s: TurnSummary): void {
    this.summaries.push(s);
  }
  endTurn(): void {}
}

function makeAgent(events: ChatStreamEvent[], result: Partial<AgentResult> = {}): { agent: AgentPort; seen: AgentRunOverrides[] } {
  const seen: AgentRunOverrides[] = [];
  const agent: AgentPort = {
    async runTask(_task, _mode, overrides) {
      seen.push(overrides);
      for (const event of events) overrides.onStreamEvent?.(event);
      return {
        sessionId: "s",
        finalMessage: "done",
        steps: 1,
        stopped: "done",
        ...result,
      } as AgentResult;
    },
  };
  return { agent, seen };
}

const baseOptions = {
  cwd: "/tmp/xr-test",
  systemPrompt: "prompt",
  tools: ["read_file"],
  mode: "default" as const,
  rules: {},
  interactive: false,
  diffOnly: false,
  maxSteps: 4,
};

describe("CoderSession accounting", () => {
  test("usage events are surfaced live and counted once when the result reports tokens", async () => {
    const ui = new RecordingUI();
    const { agent } = makeAgent(
      [
        { type: "status", status: "generating" },
        { type: "usage", usage: { inTokens: 100, outTokens: 40 }, usdEstimate: 0.002 },
      ],
      { inputTokens: 120, outputTokens: 50, meter: "💰 170 tok ≈ $0.0024" },
    );
    const session = new CoderSession(agent, ui, baseOptions);
    await session.turn("hi", new AbortController().signal);

    expect(ui.statuses).toEqual(["generating"]);
    expect(ui.usages[0]).toMatchObject({ inputTokens: 100, outputTokens: 40 });
    // The result's cumulative counters win over the per-attempt event sums.
    expect(session.usageTotals).toMatchObject({ inputTokens: 120, outputTokens: 50, turns: 1 });
    // The stream's per-attempt usdEstimate is the authoritative price evidence;
    // the meter string is a rounded human rendering, used only as a fallback.
    expect(session.usageTotals.usd).toBeCloseTo(0.002, 6);
  });

  test("event usage is the fallback when the result carries no counters", async () => {
    const ui = new RecordingUI();
    const { agent } = makeAgent([{ type: "usage", usage: { inTokens: 10, outTokens: 5 }, usdEstimate: 0.001 }]);
    const session = new CoderSession(agent, ui, baseOptions);
    await session.turn("hi", new AbortController().signal);
    expect(session.usageTotals).toMatchObject({ inputTokens: 10, outputTokens: 5, turns: 1 });
    expect(session.usageTotals.usd).toBeCloseTo(0.001, 6);
  });

  test("totals accumulate across turns", async () => {
    const ui = new RecordingUI();
    const { agent } = makeAgent([], { inputTokens: 7, outputTokens: 3 });
    const session = new CoderSession(agent, ui, baseOptions);
    await session.turn("one", new AbortController().signal);
    await session.turn("two", new AbortController().signal);
    expect(session.usageTotals).toMatchObject({ inputTokens: 14, outputTokens: 6, turns: 2 });
  });
});

describe("CoderSession live controls", () => {
  test("route, budget and approval changes reach the next run", async () => {
    const ui = new RecordingUI();
    const { agent, seen } = makeAgent([], { inputTokens: 1, outputTokens: 1 });
    const session = new CoderSession(agent, ui, { ...baseOptions, provider: "ollama", model: "qwen2.5:7b" });
    session.setRoute({ provider: "anthropic", model: "claude-sonnet-4" });
    session.setBudget(0.5);
    session.setApprovalMode("auto-edit");
    expect(session.route).toEqual({ provider: "anthropic", model: "claude-sonnet-4" });
    expect(session.budgetUsd).toBe(0.5);
    expect(session.approvalMode).toBe("auto-edit");

    await session.turn("go", new AbortController().signal);
    expect(seen[0]).toMatchObject({ provider: "anthropic", model: "claude-sonnet-4", budget: 0.5 });

    session.setBudget(undefined);
    expect(session.budgetUsd).toBeUndefined();
  });

  test("clear forgets context and compact keeps only recent turns", async () => {
    const ui = new RecordingUI();
    const { agent, seen } = makeAgent([], { inputTokens: 1, outputTokens: 1 });
    const session = new CoderSession(agent, ui, baseOptions);
    await session.turn("one", new AbortController().signal);
    await session.turn("two", new AbortController().signal);
    expect(seen[1]?.history?.length).toBe(2);
    session.compact(1);
    await session.turn("three", new AbortController().signal);
    expect(seen[2]?.history?.length).toBe(2);
    session.clear();
    await session.turn("four", new AbortController().signal);
    expect(seen[3]?.history?.length).toBe(0);
  });
});

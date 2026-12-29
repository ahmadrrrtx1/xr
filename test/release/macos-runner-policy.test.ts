import { test, expect } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const PR_MACOS15_GUARD = "github.event_name != 'pull_request' || matrix.runsOn != 'macos-15'";

test("journeys keep supported macOS arm64 and Intel legs without retired runners", () => {
  const cli = readFileSync(".github/workflows/journey.yml", "utf8");
  const desktop = readFileSync(".github/workflows/desktop-app.yml", "utf8");

  // Every supported image is still requested (main, tags and dispatch keep the
  // full matrix; the CLI journey documents the retired-runner policy for 14).
  for (const runner of ["macos-26", "macos-15", "macos-15-intel"]) expect(cli).toContain(runner);

  // macOS 15 on Apple silicon is skipped on pull requests: GitHub's macos-15
  // arm64 pool starved every attempt on 2026-12-28/29, and a journey that never
  // acquires a runner fails the gate with nothing wrong in the code. Both macOS
  // architectures stay covered by macos-26 (arm64) and macos-15-intel (x64).
  expect(cli, "CLI journey PR guard").toContain(PR_MACOS15_GUARD);
  expect(desktop, "desktop journey PR guard").toContain(PR_MACOS15_GUARD);
  expect(cli.match(new RegExp(PR_MACOS15_GUARD.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g"))).toHaveLength(1);

  // Both macOS architectures are present in the desktop journey matrix, and the
  // macos-15 leg is the only one the guard can skip.
  for (const leg of ["darwin-arm64, runsOn: macos-26", "darwin-arm64, runsOn: macos-15", "darwin-x64, runsOn: macos-15-intel"]) {
    expect(desktop).toContain(`slug: ${leg}`);
  }

  for (const file of readdirSync(".github/workflows").filter((f) => /\.ya?ml$/.test(f))) {
    const content = readFileSync(join(".github/workflows", file), "utf8");
    expect(content).not.toMatch(/runsOn:\s*macos-14\b|runs-on:\s*macos-14\b|\bmacos-14\s*[,\]]/);
  }
});

import { test, expect } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

/**
 * Every `fromJSON('[...]')` matrix list in a workflow, in file order. These are
 * the event-conditioned matrices: the pull-request list comes first, the
 * release-grade (main/tag/dispatch) list second.
 */
function matrixLists(source: string): string[][] {
  return [...source.matchAll(/fromJSON\('(\[[^']*\])'\)/g)].map((m) => JSON.parse(m[1]!) as string[]);
}

test("journeys keep supported macOS arm64 and Intel legs without retired runners", () => {
  const cli = readFileSync(".github/workflows/journey.yml", "utf8");
  const desktop = readFileSync(".github/workflows/desktop-app.yml", "utf8");
  for (const runner of ["macos-26", "macos-15", "macos-15-intel"]) expect(cli).toContain(runner);

  // macOS 15 on Apple silicon is release-grade only: its hosted pool starved
  // every pull-request attempt on 2026-12-28/29, and a leg that never acquires a
  // runner fails the journey gate without anything wrong in the code. Pull
  // requests must still cover BOTH macOS architectures, and main/tag/dispatch
  // must still request all three images.
  const [cliPr, cliRelease] = matrixLists(cli) as [string[], string[]];
  expect(cliPr, "PR matrix").toContain("macos-26"); // arm64
  expect(cliPr).toContain("macos-15-intel"); // x64
  expect(cliPr).not.toContain("macos-15"); // arm64, starved image
  expect(cliRelease, "release matrix").toContain("macos-26");
  expect(cliRelease).toContain("macos-15");
  expect(cliRelease).toContain("macos-15-intel");

  const [desktopPr, desktopRelease] = matrixLists(desktop) as [
    { slug: string; runsOn: string }[],
    { slug: string; runsOn: string }[],
  ];
  const legs = (list: { slug: string; runsOn: string }[]) => list.map((leg) => `${leg.slug}@${leg.runsOn}`);
  expect(legs(desktopPr), "PR desktop journeys").toContain("darwin-arm64@macos-26");
  expect(legs(desktopPr)).toContain("darwin-x64@macos-15-intel");
  expect(legs(desktopPr)).not.toContain("darwin-arm64@macos-15");
  expect(legs(desktopRelease), "release desktop journeys").toContain("darwin-arm64@macos-15");
  expect(legs(desktopRelease)).toContain("darwin-arm64@macos-26");
  expect(legs(desktopRelease)).toContain("darwin-x64@macos-15-intel");

  for (const file of readdirSync(".github/workflows").filter((f) => /\.ya?ml$/.test(f))) {
    const content = readFileSync(join(".github/workflows", file), "utf8");
    expect(content).not.toMatch(/runsOn:\s*macos-14\b|runs-on:\s*macos-14\b|\bmacos-14\s*[,\]]/);
  }
});

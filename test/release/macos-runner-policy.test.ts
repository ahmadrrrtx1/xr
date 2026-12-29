import { test, expect } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

type DesktopLeg = { slug: string; runson: string };

/** Every `fromJSON('[...]')` matrix list, in file order: PR first, release second. */
function matrixLists<T>(source: string): T[] {
  return [...source.matchAll(/fromJSON\('(\[[^']*\])'\)/g)].map((m) => JSON.parse(m[1]!) as T);
}

/** The two event-conditioned lists every matrix in this policy must declare. */
function prAndRelease<T>(source: string, what: string): [T, T] {
  const lists = matrixLists<T>(source);
  expect(lists.length, `${what} declares a PR matrix and a release matrix`).toBe(2);
  return [lists[0]!, lists[1]!];
}

const legs = (list: DesktopLeg[]) => list.map((leg) => `${leg.slug}@${leg.runson}`);

test("journeys keep supported macOS arm64 and Intel legs without retired runners", () => {
  const cli = readFileSync(".github/workflows/journey.yml", "utf8");
  const desktop = readFileSync(".github/workflows/desktop-app.yml", "utf8");

  // macOS 15 on Apple silicon is requested for release-grade events only:
  // GitHub's macos-15 arm64 pool starved every pull-request attempt on
  // 2026-12-28/29, and a leg that never acquires a runner fails the gate with
  // nothing wrong in the code. Both macOS architectures stay covered on pull
  // requests (macos-26 is arm64, macos-15-intel is x64); main, tags and dispatch
  // keep every image.
  const [cliPr, cliRelease] = prAndRelease<string[]>(cli, "journey.yml");
  expect(cliPr, "journey PR matrix").toContain("macos-26");
  expect(cliPr).toContain("macos-15-intel");
  expect(cliPr).not.toContain("macos-15");
  expect(cliRelease, "journey release matrix").toContain("macos-26");
  expect(cliRelease).toContain("macos-15");
  expect(cliRelease).toContain("macos-15-intel");

  const [desktopPr, desktopRelease] = prAndRelease<DesktopLeg[]>(desktop, "desktop-app.yml");
  expect(legs(desktopPr), "desktop PR journeys").toContain("darwin-arm64@macos-26");
  expect(legs(desktopPr)).toContain("darwin-x64@macos-15-intel");
  expect(legs(desktopPr)).not.toContain("darwin-arm64@macos-15");
  expect(legs(desktopRelease), "desktop release journeys").toContain("darwin-arm64@macos-15");
  expect(legs(desktopRelease)).toContain("darwin-arm64@macos-26");
  expect(legs(desktopRelease)).toContain("darwin-x64@macos-15-intel");

  for (const file of readdirSync(".github/workflows").filter((f) => /\.ya?ml$/.test(f))) {
    const content = readFileSync(join(".github/workflows", file), "utf8");
    expect(content).not.toMatch(/runsOn:\s*macos-14\b|runs-on:\s*macos-14\b|\bmacos-14\s*[,\]]/);
  }
});

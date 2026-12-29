import { test, expect } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

test("journeys keep supported macOS arm64 and Intel legs without retired runners", () => {
  const cli = readFileSync(".github/workflows/journey.yml", "utf8");
  const desktop = readFileSync(".github/workflows/desktop-app.yml", "utf8");
  for (const runner of ["macos-26", "macos-15", "macos-15-intel"]) expect(cli).toContain(runner);
  // macOS 15 on Apple silicon is release-grade only (see the matrix comment in
  // journey.yml): a pull-request leg that never acquires a runner cancels the
  // whole journey gate, and GitHub's macos-15 arm64 pool did exactly that on
  // every attempt through 2026-12-29. Pull requests must still cover both
  // architectures, and main/tag/dispatch must still run the full leg set.
  const lists = [...cli.matchAll(/fromJSON\('(\[[^']*\])'\)/g)].map((m) => m[1]!);
  expect(lists.length, "journey.yml declares both the PR and the release matrix").toBe(2);
  const [prList, releaseList] = lists as [string, string];
  expect(prList).toContain('"macos-26"'); // arm64
  expect(prList).toContain('"macos-15-intel"'); // x64
  expect(prList).not.toContain('"macos-15"'); // the starved arm64 image
  expect(releaseList).toContain('"macos-15"');
  expect(releaseList).toContain('"macos-15-intel"');
  expect(desktop).toContain("slug: darwin-arm64, runsOn: macos-26");
  expect(desktop).toContain("slug: darwin-arm64, runsOn: macos-15");
  expect(desktop).toContain("slug: darwin-x64, runsOn: macos-15-intel");
  for (const file of readdirSync(".github/workflows").filter(f => /\.ya?ml$/.test(f))) {
    const content = readFileSync(join(".github/workflows", file), "utf8");
    expect(content).not.toMatch(/runsOn:\s*macos-14\b|runs-on:\s*macos-14\b|\bmacos-14\s*[,\]]/);
  }
});

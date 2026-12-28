import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { lockedDependencies, type LockPackage } from "../../scripts/sbom.ts";

/**
 * The 2026-12-24..28 advisory wave (the one that made the Supply Chain gate red
 * on main) hit four locked workspaces. Every finding had a fix inside the
 * current dependency graph, so all four were moved onto patched releases rather
 * than parked behind an OSV ignore — the repo's standing rule ("fixed rather
 * than excused").
 *
 *   vite      GHSA-p4f5-76q4-ffq7 (CVE-2026-140097)
 *             range >=4.0.0 <6.4.6 → 6.4.6      mobile
 *             range >=8.3.0 <8.3.7 → 8.3.7      desktop
 *   hono      GHSA-fchq-xxfc-3c5m (CVE-2026-154431)
 *             range <4.13.26        → 4.13.26   cloud
 *   css-what  GHSA-9j36-46c5-8qff (CVE-2026-141399) 8.x line only: <8.1.0
 *   domutils  GHSA-f3vc-4w2g-4762 (CVE-2026-145167) <=4.0.2
 *             both reached ONLY through @vscode/vsce's cheerio chain, so the
 *             fix is the vsce 3 -> 4 upgrade that drops cheerio from the lock.
 */

const ROOT = resolve(import.meta.dir, "../..");

function copies(lock: string, name: string): LockPackage[] {
  return lockedDependencies(resolve(ROOT, lock)).filter(
    (pkg: LockPackage) => pkg.name === name,
  );
}

function assertOutside(lock: string, pkg: LockPackage, vulnerable: string, severity: string) {
  expect({
    lock: `${lock}:${pkg.name}@${pkg.version} violates ${vulnerable}`,
    vulnerable: Bun.semver.satisfies(pkg.version, vulnerable),
    severity,
  }).toEqual({
    lock: `${lock}:${pkg.name}@${pkg.version} violates ${vulnerable}`,
    vulnerable: false,
    severity,
  });
}

test("the mobile Vite is past the dev-server RCE fix", () => {
  const locked = copies("mobile/bun.lock", "vite");
  expect(locked.length).toBeGreaterThan(0);
  for (const pkg of locked) assertOutside("mobile/bun.lock", pkg, ">=4.0.0 <6.4.6", "high");
});

test("the desktop Vite is past the dev-server RCE fix", () => {
  const locked = copies("desktop/bun.lock", "vite");
  expect(locked.length).toBeGreaterThan(0);
  for (const pkg of locked) assertOutside("desktop/bun.lock", pkg, ">=8.3.0 <8.3.7", "high");
});

test("the cloud Hono is past the Lambda Host-header fix", () => {
  const locked = copies("cloud/bun.lock", "hono");
  expect(locked.length).toBeGreaterThan(0);
  for (const pkg of locked) assertOutside("cloud/bun.lock", pkg, "<4.13.26", "moderate");
});

test("the VS Code extension lock carries no cheerio chain at all", () => {
  // The packaging tool is the only thing that ever pulled cheerio; vsce 4 drops
  // it, which removes css-what and domutils with it. If cheerio comes back, the
  // two DOM advisories come back with it.
  const lock = JSON.parse(
    readFileSync(resolve(ROOT, "extensions/vscode/package-lock.json"), "utf8"),
  ) as { packages: Record<string, { version?: string; dependencies?: Record<string, string> }> };
  const names = Object.keys(lock.packages).filter((path) => path.startsWith("node_modules/"));
  for (const banned of ["cheerio", "cheerio-select", "css-what", "domutils", "css-select"]) {
    expect({ banned, present: names.includes(`node_modules/${banned}`) })
      .toEqual({ banned, present: false });
  }
});

test("the VS Code extension pins the vsce major that made that true", () => {
  const manifest = JSON.parse(
    readFileSync(resolve(ROOT, "extensions/vscode/package.json"), "utf8"),
  ) as { devDependencies: Record<string, string> };
  const vsce = manifest.devDependencies["@vscode/vsce"];
  expect(vsce).toBeString();
  // ^4.1.1: cheerio gone, msal-node 7.2.5 (past GHSA-xcx6-jx8p-x3h5's fix).
  expect(Bun.semver.satisfies("4.1.1", vsce!)).toBe(true);
  expect(Bun.semver.satisfies("3.9.2", vsce!)).toBe(false);
});

test("none of the four findings is parked behind an OSV ignore", () => {
  const policies: [string, string[]][] = [
    ["mobile/osv-scanner.toml", ["GHSA-p4f5-76q4-ffq7"]],
    ["desktop/osv-scanner.toml", ["GHSA-p4f5-76q4-ffq7"]],
    ["cloud/osv-scanner.toml", ["GHSA-fchq-xxfc-3c5m"]],
    [
      "extensions/vscode/osv-scanner.toml",
      ["GHSA-9j36-46c5-8qff", "GHSA-f3vc-4w2g-4762", "GHSA-xcx6-jx8p-x3h5"],
    ],
  ];
  for (const [policyPath, retired] of policies) {
    const policy = Bun.TOML.parse(
      readFileSync(resolve(ROOT, policyPath), "utf8"),
    ) as { IgnoredVulns?: { id: string }[] };
    const ids = (policy.IgnoredVulns ?? []).map((entry) => entry.id);
    for (const id of retired) {
      expect({ policyPath, id, ignored: ids.includes(id) })
        .toEqual({ policyPath, id, ignored: false });
    }
  }
});

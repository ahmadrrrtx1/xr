/**
 * Surface wiring: the retired fullscreen Shell routes must resolve to the
 * coding agent, the plain fallback must stay available, and the catalog must
 * not advertise a surface that no longer exists.
 */

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { decideRoute } from "../../../src/cli/route-decision.ts";
import { getCatalogEntry } from "../../../src/cli/catalog.ts";
import { parseGlobalFlags } from "../../../src/cli/flags.ts";
import { coderRequestError, tuiAvailable } from "../../../src/cli/coder/index.ts";
import { Terminal } from "../../../src/cli/coder/tty.ts";

const REPO = join(import.meta.dir, "../../..");

describe("routing", () => {
  test("bare xr opens the coding agent", () => {
    expect(decideRoute({ head: undefined })).toEqual({ kind: "coder" });
  });

  test("shell/tui/--tui keep working as aliases of the coding agent", () => {
    for (const head of ["shell", "tui", "--tui"]) {
      expect(decideRoute({ head }).kind).toBe("shell");
    }
  });

  test("--tui survives the global flag parser as a positional", () => {
    const flags = parseGlobalFlags(["--tui"]);
    expect(flags.args).toEqual(["--tui"]);
    expect(decideRoute({ head: flags.args[0] }).kind).toBe("shell");
  });

  test("a real command is not shadowed by the aliases", () => {
    expect(decideRoute({ head: "doctor" })).toMatchObject({ kind: "command", command: "doctor" });
    expect(decideRoute({ head: "serve" }).kind).toBe("serve");
  });

  test("the catalog describes the alias honestly", () => {
    const entry = getCatalogEntry("shell");
    expect(entry?.description).toContain("retired");
    expect(entry?.description).toContain("coding agent");
    expect(entry?.aliases).toContain("--tui");
  });

  test("the retired shell modules are gone", () => {
    for (const rel of ["src/interfaces/tui.ts", "src/interfaces/shell/app.ts", "src/ui/terminal.ts"]) {
      expect(() => readFileSync(join(REPO, rel), "utf8")).toThrow();
    }
  });
});

describe("fallback policy", () => {
  test("the TUI is not used when stdout is not a terminal (tests, pipes, CI)", () => {
    const term = new Terminal();
    // bun test captures stdout, so this is exactly the non-interactive case.
    expect(tuiAvailable({ agent: {} as never, term })).toBe(false);
  });

  test("the plain fallback is documented in code, not implicit", () => {
    const source = readFileSync(join(REPO, "src/cli/coder/index.ts"), "utf8");
    expect(source).toContain("XR_CLI_PLAIN");
    expect(source).toContain("runRepl(");
  });
});

describe("request contract", () => {
  test("the legacy alias does not change the safety contract", () => {
    expect(coderRequestError({})).toBeUndefined();
    expect(coderRequestError({ resume: "x" })).toContain("--resume");
    expect(coderRequestError({ mode: "plan" })).toContain("not yet supported");
    expect(coderRequestError({ budget: 0 })).toContain("--budget");
  });
});

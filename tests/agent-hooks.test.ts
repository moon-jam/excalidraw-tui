import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { textOf, update } from "../scripts/agent-failure-loop.ts";

const state = () => join(mkdtempSync(join(tmpdir(), "loop-")), "state.json");

describe("failure loop reminder", () => {
  it("reminds on the second identical failure, not the first", () => {
    const file = state();
    expect(update("failed gates: test", file)).toBeUndefined();
    expect(update("failed gates: test", file)).toMatch(/2 times in a row: test/);
  });

  it("starts over when different checks fail or everything passes", () => {
    const file = state();
    update("failed gates: test", file);
    expect(update("failed gates: biome", file)).toBeUndefined();
    expect(update("failed gates: none", file)).toBeUndefined();
    expect(existsSync(file)).toBe(false);
  });

  it("ignores output without a gate line", () => {
    expect(update("npm ERR!", state())).toBeUndefined();
  });

  it("finds the gate line anywhere in the tool response", () => {
    expect(textOf({ stdout: "x", nested: ["failed gates: test"] })).toContain("failed gates: test");
  });
});

describe("hook commands", () => {
  // A hook that fails when its script is missing would block every Bash call on a
  // branch without the script.
  it("pass when the script does not exist", () => {
    const result = spawnSync(
      "sh",
      ["-c", '[ ! -f "$D/scripts/none.ts" ] || node "$D/scripts/none.ts"'],
      {
        env: { ...process.env, D: tmpdir() },
      },
    );
    expect(result.status).toBe(0);
  });

  it("let the stop hook through when the agent is already fixing a failure", () => {
    const out = execFileSync("node", ["scripts/agent-stop-check.ts"], {
      input: JSON.stringify({ stop_hook_active: true }),
    });
    expect(out.toString()).toBe("");
  });
});

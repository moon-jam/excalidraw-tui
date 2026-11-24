// Claude Code PostToolUse hook: warn an agent when the same check fails twice in a row.
// It reads the "failed gates:" line that scripts/check.sh prints and keeps the last
// result in the git directory. It only adds a reminder and never blocks.
import { spawnSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const MESSAGE =
  "scripts/check.sh failed on the same checks {count} times in a row: {gates}. " +
  "Your fixes probably share a wrong assumption. Write that assumption in one " +
  "sentence and test it directly before you write another fix.";

// Record this run in the state file and return the reminder to show, if any.
export function update(output: string, state: string): string | undefined {
  const found = [...output.matchAll(/^failed gates: (.*)$/gm)];
  const gates = found.at(-1)?.[1]?.trim();
  if (!gates) return undefined;
  if (gates === "none") {
    rmSync(state, { force: true });
    return undefined;
  }
  let last: { gates?: string; count?: number } = {};
  try {
    last = JSON.parse(readFileSync(state, "utf8"));
  } catch {}
  const count = last.gates === gates ? (last.count ?? 0) + 1 : 1;
  writeFileSync(state, JSON.stringify({ gates, count }));
  return count >= 2
    ? MESSAGE.replace("{count}", String(count)).replace("{gates}", gates)
    : undefined;
}

export function textOf(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(textOf).join("\n");
  if (value && typeof value === "object") return Object.values(value).map(textOf).join("\n");
  return "";
}

if (import.meta.main) {
  try {
    const event = JSON.parse(readFileSync(0, "utf8"));
    if (String(event.tool_input?.command ?? "").includes("scripts/check.sh")) {
      const root = join(dirname(fileURLToPath(import.meta.url)), "..");
      const gitDir = spawnSync("git", ["rev-parse", "--git-common-dir"], {
        cwd: root,
        encoding: "utf8",
      }).stdout.trim();
      const output = `${textOf(event.tool_response)}\n${textOf(event.error)}`;
      const message = update(output, resolve(root, gitDir, "agent-failure-loop.json"));
      if (message) {
        const hookEventName = event.hook_event_name ?? "PostToolUse";
        console.log(
          JSON.stringify({ hookSpecificOutput: { hookEventName, additionalContext: message } }),
        );
      }
    }
  } catch {}
}

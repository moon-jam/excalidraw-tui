// Claude Code Stop hook: run scripts/check.sh before an agent ends a turn with changes.
// Exit 2 hands the failure back to the agent, which keeps working. It blocks once per
// turn: when stop_hook_active says the agent is already fixing a failure, it lets it stop.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function main(): number {
  let event: { stop_hook_active?: boolean };
  try {
    event = JSON.parse(readFileSync(0, "utf8"));
  } catch {
    return 0;
  }
  if (event.stop_hook_active) return 0;
  const changed = spawnSync("git", ["status", "--porcelain", "--", ".", ":(exclude,glob)**/*.md"], {
    cwd: root,
    encoding: "utf8",
  }).stdout;
  if (!changed) return 0;
  const check = spawnSync(join(root, "scripts/check.sh"), { cwd: root, encoding: "utf8" });
  if (check.status === 0) return 0;
  const tail = `${check.stdout}${check.stderr}`.split("\n").slice(-60).join("\n");
  process.stderr.write(`scripts/check.sh failed. Fix it before you finish.\n${tail}\n`);
  return 2;
}

process.exitCode = main();

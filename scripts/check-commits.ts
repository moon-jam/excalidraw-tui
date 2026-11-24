// Check the commit messages in BASE..HEAD against CONTRIBUTING.md.
//   node scripts/check-commits.ts BASE
import { execFileSync } from "node:child_process";

const TYPE_PREFIX = /^[a-z]+(\([^)]*\))?!?: /;
const TRAILER = /^[A-Za-z-]+: /;
const BODY_REQUIRED_LINES = 20;

export function problems(message: string, changedLines = 0): string[] {
  const lines = message.replace(/\n+$/, "").split("\n");
  const subject = lines[0] ?? "";
  const found: string[] = [];
  if ([...message].some((c) => (c.codePointAt(0) ?? 0) > 127)) {
    found.push("write the message in English");
  }
  if (subject.length > 50) {
    found.push(`the subject has ${subject.length} characters, keep it within 50`);
  }
  const description = subject.replace(TYPE_PREFIX, "");
  if (!/^[A-Z]/.test(description)) found.push("start the subject with a capital letter");
  if (subject.endsWith(".")) found.push("drop the period at the end of the subject");
  if (lines.length > 1 && lines[1]) found.push("leave a blank line after the subject");
  lines.slice(2).forEach((line, index) => {
    // A line with no space is a URL or a path, which cannot be wrapped.
    if (line.length > 72 && line.includes(" ")) {
      found.push(`line ${index + 3} has ${line.length} characters, wrap the body at 72`);
    }
  });
  const body = lines.slice(2).filter((line) => line && !TRAILER.test(line));
  if (changedLines > BODY_REQUIRED_LINES && body.length === 0) {
    found.push(`the commit changes ${changedLines} lines, explain what and why in a body`);
  }
  return found;
}

function git(...args: string[]): string {
  return execFileSync("git", args, { encoding: "utf8" });
}

function changedLines(sha: string): number {
  let total = 0;
  for (const row of git("show", "--numstat", "--format=", sha).split("\n")) {
    const [added, deleted] = row.split("\t");
    if (added && deleted && added !== "-") total += Number(added) + Number(deleted);
  }
  return total;
}

if (import.meta.main) {
  const base = process.argv[2];
  if (!base) {
    console.error("usage: node scripts/check-commits.ts BASE");
    process.exit(2);
  }
  let failed = false;
  for (const sha of git("rev-list", "--no-merges", "--reverse", `${base}..HEAD`).split(/\s+/)) {
    if (!sha) continue;
    const message = git("show", "-s", "--format=%B", sha);
    for (const problem of problems(message, changedLines(sha))) {
      console.log(`${sha.slice(0, 7)} '${message.split("\n")[0]}': ${problem}`);
      failed = true;
    }
  }
  if (failed) {
    console.log(
      "Fix the messages with `git commit --amend` or `git rebase -i`. See CONTRIBUTING.md.",
    );
  }
  process.exitCode = failed ? 1 : 0;
}

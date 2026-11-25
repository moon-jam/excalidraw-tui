import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";

const dir = "docs/diagrams";
for (const source of readdirSync(dir).filter((f) => f.endsWith(".excalidraw"))) {
  const target = join(dir, source.replace(/\.excalidraw$/, ".png"));
  execFileSync(
    "node",
    ["dist/cli.js", "export", join(dir, source), "--out", target, "--scale", "2"],
    {
      stdio: "inherit",
    },
  );
  console.log(target);
}

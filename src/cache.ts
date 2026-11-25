import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// Compiled code kept between runs, so every start after the first skips compiling Excalidraw
// and jsdom. Only this user can enter it: V8 runs what it finds there.
export function cacheDir(): string | undefined {
  const base =
    process.env.XDG_CACHE_HOME ||
    join(homedir(), ...(process.platform === "darwin" ? ["Library", "Caches"] : [".cache"]));
  const dir = join(base, "excalidraw-tui");
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    return dir;
  } catch {
    return undefined;
  }
}

import { readFileSync, renameSync, writeFileSync } from "node:fs";

// What the editor needs from a .excalidraw file. Excalidraw restores everything else.
export type Scene = {
  type: "excalidraw";
  elements: unknown[];
  appState?: Record<string, unknown>;
  files?: Record<string, unknown>;
};

export function parseScene(text: string, source: string): Scene {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (error) {
    throw new Error(`${source} is not JSON: ${(error as Error).message}`);
  }
  if (typeof data !== "object" || data === null) throw new Error(`${source} is not an object`);
  const scene = data as Record<string, unknown>;
  if (scene.type !== "excalidraw") throw new Error(`${source} has type ${String(scene.type)}`);
  if (!Array.isArray(scene.elements)) throw new Error(`${source} has no elements array`);
  return scene as Scene;
}

export function readScene(path: string): Scene {
  return parseScene(readFileSync(path, "utf8"), path);
}

// Write to a sibling file first, so a crash mid-write never leaves a truncated drawing. wx
// refuses a file or symlink already at that name, which in a shared directory someone else
// could have put there.
export function writeScene(path: string, json: string): void {
  const temporary = `${path}.tmp-${process.pid}`;
  writeFileSync(temporary, json.endsWith("\n") ? json : `${json}\n`, { flag: "wx" });
  renameSync(temporary, path);
}

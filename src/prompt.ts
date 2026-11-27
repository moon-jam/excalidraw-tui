import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { extname, relative, resolve } from "node:path";
import type { InputEvent } from "./input.ts";

// The name typed at the status line when a drawing with no file is saved. replacing holds the
// path of an existing file that the next Enter replaces.
export type SavePrompt = { value: string; replacing?: string; error?: string };

export type PromptResult =
  | { prompt: SavePrompt }
  | { save: string }
  | { cancel: true }
  // Keys a one-line field does not take, such as arrows and shortcuts.
  | { ignored: true };

export function promptInput(prompt: SavePrompt, event: InputEvent): PromptResult {
  if (event.kind === "text") return { prompt: { value: prompt.value + oneLine(event.text) } };
  if (event.kind !== "key" || event.action !== "down") return { ignored: true };
  if (event.key === "Escape") return { cancel: true };
  if (event.key === "Enter") {
    const path = savePath(prompt.value);
    if (!path) return { prompt: { value: prompt.value, error: "type a file name" } };
    if (existsSync(path) && prompt.replacing !== path) {
      return { prompt: { value: prompt.value, replacing: path } };
    }
    return { save: path };
  }
  if (event.key === "Backspace")
    return { prompt: { value: [...prompt.value].slice(0, -1).join("") } };
  if (event.mods.ctrl || event.mods.meta || !event.text) return { ignored: true };
  return { prompt: { value: prompt.value + oneLine(event.text) } };
}

// A name without an extension gets .excalidraw, and ~/ means the home directory.
export function savePath(value: string, cwd = process.cwd(), home = homedir()): string | undefined {
  const name = value.trim();
  if (!name) return undefined;
  const expanded = name === "~" || name.startsWith("~/") ? home + name.slice(1) : name;
  return resolve(cwd, extname(expanded) ? expanded : `${expanded}.excalidraw`);
}

export function promptText(prompt: SavePrompt): { text: string; caret: number } {
  const label = `Save as: ${prompt.value}`;
  const help = prompt.replacing
    ? `${shown(prompt.replacing)} exists: Enter replaces it, Esc cancels`
    : prompt.error
      ? `${prompt.error}, or Esc to cancel`
      : "Enter saves, Esc cancels";
  return { text: `${label}  ${help}`, caret: cells(label) };
}

function shown(path: string): string {
  const near = relative(process.cwd(), path);
  return near && !near.startsWith("..") ? near : path;
}

function oneLine(text: string): string {
  return text.replace(/[\r\n\t]/g, "");
}

// Terminal cells a string takes: two for East Asian wide characters, one for the rest.
export function cells(text: string): number {
  let count = 0;
  for (const char of text) {
    count += /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦\u{1f300}-\u{1faff}\u{20000}-\u{3fffd}]/u.test(char)
      ? 2
      : 1;
  }
  return count;
}

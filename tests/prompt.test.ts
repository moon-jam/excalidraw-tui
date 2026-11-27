import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { InputParser } from "../src/input.ts";
import { cells, promptInput, promptText, type SavePrompt, savePath } from "../src/prompt.ts";

// Feeds the bytes kitty sends to the save prompt, as the app does.
function type(bytes: string, start: SavePrompt = { value: "" }) {
  let prompt = start;
  const results = [];
  for (const event of new InputParser().feed(bytes)) {
    const result = promptInput(prompt, event);
    if ("prompt" in result) prompt = result.prompt;
    results.push(result);
  }
  return { prompt, last: results.at(-1) };
}
const keys = (text: string) =>
  [...text].map((c) => `\x1b[${c.codePointAt(0)};1;${c.codePointAt(0)}u`).join("");
const ENTER = "\x1b[13u";

describe("the save prompt", () => {
  it("takes typed keys, input method commits, and Backspace", () => {
    expect(type(`${keys("plan")}\x1b[127u${keys("n")}`).prompt.value).toBe("plan");
    // An input method commits its text without a key event, through bracketed paste here.
    expect(type("\x1b[200~草稿\x1b[201~").prompt.value).toBe("草稿");
  });

  it("saves to the typed name, adding .excalidraw when it has no extension", () => {
    const dir = mkdtempSync(join(tmpdir(), "prompt-"));
    expect(savePath("plan", dir)).toBe(join(dir, "plan.excalidraw"));
    expect(savePath(" notes.json ", dir)).toBe(join(dir, "notes.json"));
    expect(savePath("~/a", dir, "/home/me")).toBe("/home/me/a.excalidraw");
    expect(savePath("  ", dir)).toBeUndefined();
    expect(type(ENTER).last).toEqual({ prompt: { value: "", error: "type a file name" } });
  });

  it("asks before it replaces a file that exists", () => {
    const dir = mkdtempSync(join(tmpdir(), "prompt-"));
    const path = join(dir, "plan.excalidraw");
    writeFileSync(path, "{}");
    const first = type(ENTER, { value: join(dir, "plan") });
    expect(first.last).toEqual({ prompt: { value: join(dir, "plan"), replacing: path } });
    expect(promptText(first.prompt).text).toContain("exists: Enter replaces it");
    expect(type(ENTER, first.prompt).last).toEqual({ save: path });
    // Editing the name after the warning asks again.
    const edited = type(`\x1b[127u${keys("n")}${ENTER}`, {
      ...first.prompt,
      value: join(dir, "plan"),
    });
    expect(edited.last).toEqual({ prompt: { value: join(dir, "plan"), replacing: path } });
  });

  it("cancels with Escape and leaves shortcuts and arrows alone", () => {
    expect(type("\x1b[27u").last).toEqual({ cancel: true });
    expect(type("\x1b[115;5u").last).toEqual({ ignored: true });
    expect(type("\x1b[D").last).toEqual({ ignored: true });
  });

  it("puts the input method's cursor after the name, counting wide characters twice", () => {
    expect(cells("草稿 a")).toBe(6);
    expect(promptText({ value: "草稿" }).caret).toBe("Save as: ".length + 4);
  });
});

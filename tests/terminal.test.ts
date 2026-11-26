import { EventEmitter } from "node:events";
import { existsSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { describe, expect, it } from "vitest";
import { Terminal } from "../src/terminal.ts";

// A terminal on fake streams, 80x24 cells, that records what the CLI writes.
function fake() {
  const written: string[] = [];
  const input = Object.assign(new EventEmitter(), {
    setRawMode: () => input,
    setEncoding: () => input,
    resume: () => input,
    pause: () => input,
  });
  const output = { rows: 24, columns: 80, write: (text: string) => written.push(text) };
  const terminal = new Terminal(
    input as unknown as typeof process.stdin,
    output as unknown as typeof process.stdout,
  );
  terminal.enter();
  return { terminal, written };
}

describe("the cursor, where kitty draws an input method's preedit", () => {
  it("goes back under the text caret after each frame and status line", () => {
    const { terminal, written } = fake();
    terminal.imeAt({ row: 5, column: 7 });
    terminal.status("drawing.excalidraw");
    expect(written.at(-1)?.endsWith("\x1b[5;7H")).toBe(true);
    const frame = { layer: "scene" as const, width: 2, height: 1, data: Buffer.alloc(8) };
    terminal.draw(frame);
    expect(written.at(-1)?.endsWith("\x1b[5;7H")).toBe(true);
    // Without text being edited, it waits on the status line.
    terminal.imeAt(undefined);
    terminal.status("drawing.excalidraw");
    expect(written.at(-1)?.endsWith("\x1b[24;1H")).toBe(true);
    terminal.leave();
  });

  it("puts the images under the text, so kitty's preedit shows above them", () => {
    const { terminal, written } = fake();
    const frame = { width: 2, height: 1, data: Buffer.alloc(8) };
    terminal.draw({ layer: "scene", ...frame });
    terminal.draw({ layer: "controls", ...frame });
    expect(written.join("")).toMatch(/a=T,[^;]*i=1,[^;]*z=-2,/);
    expect(written.join("")).toMatch(/a=T,[^;]*i=2,[^;]*z=-1,/);
    terminal.leave();
  });
});

describe("the files kitty reads frames from", () => {
  it("live in a directory only this user can enter, removed on leaving", () => {
    const { terminal, written } = fake();
    terminal.draw({ layer: "scene", width: 2, height: 1, data: Buffer.alloc(8) });
    const encoded = /a=T,[^;]*;([A-Za-z0-9+/=]*)/.exec(written.join(""))?.[1] ?? "";
    const directory = dirname(Buffer.from(encoded, "base64").toString());
    expect(directory).toContain("tty-graphics-protocol");
    expect(statSync(directory).mode & 0o777).toBe(0o700);
    terminal.leave();
    expect(existsSync(directory)).toBe(false);
  });
});

describe("the mouse pointer", () => {
  it("takes a shape once per change and gives the terminal's back on leaving", () => {
    const { terminal, written } = fake();
    terminal.pointerAs("crosshair");
    terminal.pointerAs("crosshair");
    terminal.pointerAs("pointer");
    terminal.leave();
    expect(written.filter((text) => text.startsWith("\x1b]22;"))).toEqual([
      "\x1b]22;>crosshair\x1b\\",
      "\x1b]22;=pointer\x1b\\",
      "\x1b]22;<\x1b\\",
    ]);
  });
});

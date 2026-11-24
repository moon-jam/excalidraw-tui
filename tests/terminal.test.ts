import { EventEmitter } from "node:events";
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
    terminal.draw({ format: "rgba", ...frame });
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
    terminal.draw({ format: "rgba", layer: "scene", ...frame });
    terminal.draw({ format: "rgba", layer: "controls", ...frame });
    expect(written.join("")).toMatch(/a=T,[^;]*i=1,[^;]*z=-2,/);
    expect(written.join("")).toMatch(/a=T,[^;]*i=2,[^;]*z=-1,/);
    terminal.leave();
  });
});

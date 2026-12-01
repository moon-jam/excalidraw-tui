import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { Interrupted } from "../src/app.ts";
import { look, type Seen, summary } from "../src/doctor.ts";
import { type Capabilities, Terminal } from "../src/terminal.ts";

// What kitty 0.50.0 answers: everything, edits included.
const kitty: Capabilities = {
  graphics: true,
  sharedMemory: true,
  textArea: { width: 640, height: 480 },
  cell: { width: 8, height: 20 },
  backgroundLuminance: 0.1,
  frameEdits: true,
  pixelMouse: true,
  kittyKeyboard: true,
};
const target = { x: 488, y: 76, width: 76, height: 76 };
const sawAll: Seen = {
  layers: true,
  edits: true,
  click: { x: 500, y: 100, target },
  pointer: true,
  clipboard: true,
};
// A window 24 rows high.
const window = { tmux: false, rows: 24 };
const marks = (lines: string[]) => lines.map((line) => line.trim().split(" ")[0]);

describe("the doctor's summary", () => {
  it("names every feature as working in kitty, and says excalidraw-tui runs", () => {
    const { lines, starts } = summary(kitty, sawAll, window);
    expect(starts).toBe(true);
    expect(marks(lines.slice(0, -2)).every((mark) => mark === "ok")).toBe(true);
    expect(lines.at(-1)).toBe("excalidraw-tui runs here.");
  });

  it("names the fallbacks WezTerm gets: temporary files and whole frames", () => {
    const wezterm = { ...kitty, sharedMemory: false, frameEdits: false };
    const { lines } = summary(wezterm, sawAll, window);
    expect(lines).toContain(
      "  fallback shared memory (t=s): not read, so frames go through temporary files",
    );
    expect(lines).toContain(
      "  fallback frame edits (a=f): no answer, so every frame goes out whole",
    );
  });

  it("warns when edits are answered but leave the old pixels, as iTerm2 shows them", () => {
    const { lines } = summary(kitty, { ...sawAll, edits: false }, window);
    expect(lines.find((line) => line.includes("old pixels"))).toMatch(
      /^ {2}missing .*pile up, and excalidraw-tui sends edits since the terminal answered$/,
    );
  });

  it("reports a click the terminal places in other units than its window size", () => {
    const click = { x: 170, y: 30, target };
    const { lines } = summary(kitty, { ...sawAll, click }, window);
    expect(lines).toContain(
      "  missing  a click lands elsewhere: reported at 170,30 for the square at 526,114",
    );
  });

  it("names the cells and legacy keys tmux falls back to", () => {
    const tmux = { ...kitty, pixelMouse: false, kittyKeyboard: false };
    const { lines } = summary(tmux, sawAll, { ...window, tmux: true });
    expect(lines.filter((line) => line.startsWith("  fallback"))).toEqual([
      "  fallback mouse: in cells, so a click lands on the center of its cell",
      "  fallback keyboard: legacy keys, with no releases, so holding Space to pan and input methods do not work",
    ]);
    expect(lines.join("\n")).toContain("through Unicode placeholders (U=1)");
  });

  it("counts a click in cells as on the square up to half a cell off its edge", () => {
    const cells = { ...kitty, pixelMouse: false };
    const nearEdge = { x: target.x - 4, y: target.y + 10, target };
    expect(summary(cells, { ...sawAll, click: nearEdge }, window).lines).toContain(
      "  ok       a click lands where it was made",
    );
  });

  it("says excalidraw-tui does not start without images or pixel sizes", () => {
    expect(summary({ ...kitty, graphics: false }, {}, window).starts).toBe(false);
    const { lines, starts } = summary({ ...kitty, textArea: undefined }, {}, window);
    expect(starts).toBe(false);
    expect(lines).toContain("  unknown  pointer shapes (OSC 22): not checked");
  });
});

describe("what the doctor draws and asks", () => {
  // A terminal on fake streams, 80x24 cells, that answers each numbered question on the status
  // line with what reply() gives for it.
  function fake(reply: (question: number, written: string) => string) {
    const written: string[] = [];
    const input = Object.assign(new EventEmitter(), {
      setRawMode: () => input,
      setEncoding: () => input,
      resume: () => input,
      pause: () => input,
    });
    const output = {
      rows: 24,
      columns: 80,
      write: (text: string) => {
        written.push(text);
        const match = /\[7m (?:(\d)\/5|Paste)/.exec(text);
        if (match) {
          const question = match[1] ? Number(match[1]) : 6;
          setImmediate(() => input.emit("data", reply(question, written.join(""))));
        }
      },
    };
    const terminal = new Terminal(
      input as unknown as typeof process.stdin,
      output as unknown as typeof process.stdout,
      {},
    );
    terminal.enter();
    return { terminal, written };
  }
  const pasteCopied = (written: string) => {
    const copied = /\]52;c;([A-Za-z0-9+/=]*)/.exec(written)?.[1] ?? "";
    return `\x1b[200~${Buffer.from(copied, "base64").toString()}\x1b[201~`;
  };
  // y, n, a click on the square, y, y to copy, and a paste of what was copied.
  const answers = (question: number, written: string) =>
    ["\x1b[121u", "\x1b[110u", "\x1b[<0;501;101M", "\x1b[121u", "\x1b[121u", pasteCopied(written)][
      question - 1
    ] ?? "";

  it("removes the green square as an edit where the terminal edits, and records the answers", async () => {
    const { terminal, written } = fake(answers);
    const seen: Seen = {};
    await look(terminal, kitty, seen, { timeoutMs: 1000 });
    expect(seen).toEqual({ ...sawAll, edits: false });
    const text = written.join("");
    expect(text).toMatch(/a=f,r=1,f=32,X=1,[^;]*i=2,x=152,y=152,s=152,v=152,/);
    expect(text).toContain("\x1b]22;>crosshair");
    terminal.leave();
  });

  it("sends the whole controls image again where the terminal does not edit", async () => {
    const { terminal, written } = fake(answers);
    await look(terminal, { ...kitty, frameEdits: false }, {}, { timeoutMs: 1000 });
    const text = written.join("");
    expect(text).not.toContain("a=f");
    expect(text.match(/a=T,[^;]*i=2,/g)).toHaveLength(3);
    terminal.leave();
  });

  it("leaves a question unanswered on Esc, and copies nothing unless asked", async () => {
    const skipped = fake(() => "\x1b[27u");
    const seen: Seen = {};
    await look(skipped.terminal, kitty, seen, { timeoutMs: 1000 });
    expect(seen).toEqual({});
    expect(skipped.written.join("")).not.toContain("]52;");
    skipped.terminal.leave();
  });

  it("stops on Ctrl+C and keeps the answers given before it", async () => {
    const stopped = fake((question) => (question === 1 ? "\x1b[121u" : "\x1b[99;5u"));
    const seen: Seen = {};
    await expect(look(stopped.terminal, kitty, seen, { timeoutMs: 1000 })).rejects.toBeInstanceOf(
      Interrupted,
    );
    expect(seen).toEqual({ layers: true });
    stopped.terminal.leave();
  });
});

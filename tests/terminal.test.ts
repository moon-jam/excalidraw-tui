import { EventEmitter } from "node:events";
import { existsSync, rmSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { InputEvent } from "../src/input.ts";
import type { SharedMemory } from "../src/shm.ts";
import { Terminal } from "../src/terminal.ts";

// A terminal on fake streams, 80x24 cells, that records what the CLI writes.
function fake(options: { shm?: SharedMemory; tmux?: boolean; x11Pointers?: boolean } = {}) {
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
    options,
  );
  terminal.enter();
  return { terminal, written, input };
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

describe("shared memory frames", () => {
  // Shared memory kept in a map, as kitty sees it: it reads an object and unlinks it.
  function memory() {
    const objects = new Map<string, Buffer>();
    const shm: SharedMemory = {
      write: (name, data) => {
        if (objects.has(name)) throw new Error("EEXIST");
        objects.set(name, Buffer.from(data));
      },
      unlink: (name) => objects.delete(name),
    };
    return { objects, shm };
  }
  const sizes = "\x1b[4;480;640t\x1b[6;20;8t\x1b[?62;c";
  const frame = { layer: "scene" as const, width: 2, height: 1, data: Buffer.from("rgbargba") };
  const named = (written: string[]) =>
    Buffer.from(
      /a=T,[^;]*t=s,[^;]*;([A-Za-z0-9+/=]*)/.exec(written.join(""))?.[1] ?? "",
      "base64",
    ).toString();

  it("are used once the terminal reads the one-pixel probe", async () => {
    const { objects, shm } = memory();
    const { terminal, written, input } = fake({ shm });
    const answer = terminal.query();
    const probe = Buffer.from(
      /i=32,[^;]*t=s[^;]*;([A-Za-z0-9+/=]*)/.exec(written.join(""))?.[1] ?? "",
      "base64",
    );
    expect(objects.get(probe.toString())).toEqual(Buffer.alloc(4));
    input.emit("data", `\x1b_Gi=31;OK\x1b\\\x1b_Gi=32;OK\x1b\\${sizes}`);
    expect(await answer).toMatchObject({ graphics: true, sharedMemory: true });
    expect(objects.size).toBe(0);

    terminal.draw(frame);
    const name = named(written);
    expect(name.length).toBeLessThanOrEqual(31);
    expect(objects.get(name)?.toString()).toBe("rgbargba");
    // An object kitty never read is not left behind for the life of the machine.
    terminal.leave();
    expect(objects.size).toBe(0);
  });

  it("are removed 30 seconds on when kitty left them unread", async () => {
    vi.useFakeTimers({ toFake: ["performance"] });
    try {
      const { objects, shm } = memory();
      const { terminal, written, input } = fake({ shm });
      const answer = terminal.query();
      input.emit("data", `\x1b_Gi=31;OK\x1b\\\x1b_Gi=32;OK\x1b\\\x1b_Gi=33,r=1;OK\x1b\\${sizes}`);
      await answer;
      terminal.draw(frame);
      const first = named(written);
      vi.advanceTimersByTime(29_000);
      terminal.draw(frame);
      expect(objects.has(first)).toBe(true);
      vi.advanceTimersByTime(2_000);
      terminal.draw(frame);
      expect(objects.has(first)).toBe(false);
      expect(objects.size).toBe(2);
      terminal.leave();
    } finally {
      vi.useRealTimers();
    }
  });

  it("give way to files when the terminal cannot read the probe", async () => {
    const { objects, shm } = memory();
    const { terminal, written, input } = fake({ shm });
    const answer = terminal.query();
    input.emit(
      "data",
      `\x1b_Gi=31;OK\x1b\\\x1b_Gi=32;EBADF:Failed to read image file\x1b\\${sizes}`,
    );
    expect(await answer).toMatchObject({ graphics: true, sharedMemory: false });
    terminal.draw(frame);
    expect(written.join("")).toMatch(/a=T,[^;]*t=t,/);
    expect(objects.size).toBe(0);
    terminal.leave();
  });
});

describe("frame edits", () => {
  const sizes = "\x1b[4;480;640t\x1b[6;20;8t\x1b[?62;c";

  it("are used when the terminal answers the edit probe, as kitty and Ghostty do", async () => {
    const { terminal, written, input } = fake();
    const answer = terminal.query();
    expect(written.join("")).toContain("a=f,r=1,i=33");
    input.emit("data", `\x1b_Gi=31;OK\x1b\\\x1b_Gi=33,r=1;OK\x1b\\${sizes}`);
    expect(await answer).toMatchObject({ frameEdits: true });
  });

  it("are not used when the terminal says nothing to it, as WezTerm does", async () => {
    const { terminal, input } = fake();
    const answer = terminal.query();
    input.emit("data", `\x1b_Gi=31;OK\x1b\\${sizes}`);
    expect(await answer).toMatchObject({ frameEdits: false });
  });

  it("give way to whole frames sent one at a time, as the terminal reads them", async () => {
    const { terminal, written, input } = fake();
    const answer = terminal.query();
    input.emit("data", `\x1b_Gi=31;OK\x1b\\${sizes}`);
    await answer;
    const frame = (fill: string) => ({
      layer: "scene" as const,
      width: 2,
      height: 1,
      data: Buffer.from(fill.repeat(8)),
    });
    const sent = () => written.join("").match(/a=T,/g)?.length ?? 0;
    terminal.draw(frame("a"));
    expect(sent()).toBe(1);
    expect(written.join("")).toContain("\x1b[5n");
    // Frames drawn before the terminal answers wait, and only the latest goes out.
    terminal.draw(frame("b"));
    terminal.draw(frame("c"));
    expect(sent()).toBe(1);
    input.emit("data", "\x1b[0n");
    expect(sent()).toBe(2);
    input.emit("data", "\x1b[0n");
    expect(sent()).toBe(2);
    terminal.leave();
  });

  it("go out as soon as they are drawn where the terminal edits", async () => {
    const { terminal, written, input } = fake();
    const answer = terminal.query();
    input.emit("data", `\x1b_Gi=31;OK\x1b\\\x1b_Gi=33,r=1;OK\x1b\\${sizes}`);
    await answer;
    const frame = { layer: "scene" as const, width: 2, height: 1, data: Buffer.from("rgbargba") };
    terminal.draw(frame);
    terminal.draw(frame);
    expect(written.join("").match(/a=T,/g)).toHaveLength(2);
    expect(written.join("")).not.toContain("\x1b[5n");
    terminal.leave();
  });
});

describe("inside tmux", () => {
  // What tmux answers itself for a pane of 80x24 cells of 8x20 pixels. It sends kitty's answers
  // to the graphics probes nowhere, and does not know 1016, SGR mouse coordinates in pixels.
  const tmuxAnswers =
    "\x1b[4;480;640t\x1b[6;20;8t\x1b]11;rgb:0000/0000/0000\x1b\\\x1b[?1016;0$y\x1b[?1;2c";
  // With ESC shown as ^, so the patterns below can name it.
  const unwrapped = (written: string[]) =>
    [
      ...written
        .join("")
        .replaceAll("\x1b", "^")
        .matchAll(/\^Ptmux;((?:\^\^|[^^])*)\^\\/g),
    ].map((m) => (m[1] ?? "").replaceAll("^^", "^"));

  async function started() {
    const { terminal, written, input } = fake({ tmux: true });
    const answer = terminal.query();
    // kitty, outside tmux, reads the probe file and deletes it.
    const probe = unwrapped(written).find((sequence) => sequence.includes("t=t"));
    const path = Buffer.from(/;([A-Za-z0-9+/=]*)\^\\$/.exec(probe ?? "")?.[1] ?? "", "base64");
    rmSync(path.toString());
    input.emit("data", tmuxAnswers);
    return { terminal, written, input, capabilities: await answer };
  }

  it("finds kitty by the probe it removed and wraps kitty's sequences in passthrough", async () => {
    const { terminal, written, capabilities } = await started();
    expect(capabilities).toMatchObject({
      graphics: true,
      cell: { width: 8, height: 20 },
      pixelMouse: false,
      kittyKeyboard: false,
    });
    terminal.pointerAs("crosshair");
    terminal.copy("hi");
    expect(written.join("")).toContain(
      "\x1bPtmux;\x1b\x1b]22;default\x1b\x1b\\\x1b\x1b]22;crosshair\x1b\x1b\\\x1b\\",
    );
    expect(written.join("")).toContain("\x1bPtmux;\x1b\x1b]52;c;aGk=\x1b\x1b\\\x1b\\");
    terminal.leave();
    expect(unwrapped(written).at(-1)).toBe("^_Ga=d,d=I,i=1,q=2;^\\^_Ga=d,d=I,i=2,q=2;^\\");
  });

  it("shows the drawing through placeholders and places the controls over it", async () => {
    const { terminal, written } = await started();
    const frame = { width: 640, height: 460, data: Buffer.alloc(640 * 460 * 4) };
    terminal.draw({ layer: "controls", ...frame });
    expect(unwrapped(written).at(-1)).toMatch(/^\^_Ga=t,[^;]*i=2,/);
    expect(written.join("")).not.toContain("a=p,i=2");
    terminal.draw({ layer: "scene", ...frame });
    const [image, over] = unwrapped(written).slice(-2);
    expect(image).toMatch(/^\^_Ga=T,[^;]*i=1,p=1,U=1,c=80,r=23,/);
    expect(over).toBe("^_Ga=p,i=2,p=2,P=1,Q=1,c=80,r=23,z=-1,q=2;^\\");
    // 23 rows of 80 cells, each row starting with its row number as a diacritic.
    const text = written.join("");
    expect(text.split("\u{10EEEE}")).toHaveLength(80 * 23 + 1);
    // Every cell names its row and column, so a row tmux redraws from the middle still shows.
    expect(text).toContain("\x1b[2;1H\u{10EEEE}\u{030D}\u{0305}\u{10EEEE}\u{030D}\u{030D}");
    terminal.leave();
  });

  it("turns the cells and legacy keys tmux sends into pixels and key presses", async () => {
    const { terminal, input } = await started();
    const events: InputEvent[] = [];
    terminal.onEvent((event) => events.push(event));
    // The left button at cell 10, 5, then r, Ctrl+S, and Escape.
    input.emit("data", "\x1b[<0;10;5Mr\x13\x1b");
    expect(events[0]).toMatchObject({
      kind: "mouse",
      action: "down",
      x: 9 * 8 + 4,
      y: 4 * 20 + 10,
    });
    expect(events.slice(1).map((e) => e.kind === "key" && `${e.action} ${e.key}`)).toEqual([
      "down r",
      "up r",
      "down s",
      "up s",
      "down Escape",
      "up Escape",
    ]);
    expect(events[3]).toMatchObject({ mods: { ctrl: true } });
    terminal.leave();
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
      "\x1b]22;default\x1b\\\x1b]22;crosshair\x1b\\",
      "\x1b]22;default\x1b\\\x1b]22;pointer\x1b\\",
      "\x1b]22;\x1b\\",
    ]);
  });

  it("names shapes as iTerm2 knows them, and the arrow for those it lacks", () => {
    const { terminal, written } = fake({ x11Pointers: true });
    terminal.pointerAs("pointer");
    terminal.pointerAs("move");
    terminal.pointerAs("ew-resize");
    expect(written.filter((text) => text.startsWith("\x1b]22;"))).toEqual([
      "\x1b]22;hand2\x1b\\",
      "\x1b]22;left_ptr\x1b\\",
      "\x1b]22;sb_h_double_arrow\x1b\\",
    ]);
    terminal.leave();
  });
});

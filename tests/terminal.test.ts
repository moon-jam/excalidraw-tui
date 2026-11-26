import { EventEmitter } from "node:events";
import { existsSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { SharedMemory } from "../src/shm.ts";
import { Terminal } from "../src/terminal.ts";

// A terminal on fake streams, 80x24 cells, that records what the CLI writes.
function fake(shm?: SharedMemory) {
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
    shm,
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
    const { terminal, written, input } = fake(shm);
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
      const { terminal, written, input } = fake(shm);
      const answer = terminal.query();
      input.emit("data", `\x1b_Gi=31;OK\x1b\\\x1b_Gi=32;OK\x1b\\${sizes}`);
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
    const { terminal, written, input } = fake(shm);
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

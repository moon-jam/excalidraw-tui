import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { viewportFor } from "../src/app.ts";
import { edit, passthrough, place, statusLine } from "../src/kitty.ts";

describe("graphics protocol", () => {
  const file = { medium: "t", name: "/tmp/tty-graphics-protocol-x.rgba" } as const;

  // Each placement first drops the image with the same id, which iTerm2 would keep beneath it.
  it("sends the temporary file path base64 encoded", () => {
    expect(place(2, file, 80, 23, { width: 8, height: 6 })).toBe(
      `\x1b_Ga=d,d=I,i=2,q=2;\x1b\\\x1b_Ga=T,f=32,s=8,v=6,t=t,i=2,c=80,r=23,z=0,q=2,C=1;${Buffer.from(file.name).toString("base64")}\x1b\\`,
    );
  });

  it("names a shared memory object instead of a file with t=s", () => {
    expect(
      place(1, { medium: "s", name: "/excalidraw-1a2b3c4d-7" }, 80, 23, { width: 8, height: 6 }),
    ).toBe(
      `\x1b_Ga=d,d=I,i=1,q=2;\x1b\\\x1b_Ga=T,f=32,s=8,v=6,t=s,i=1,c=80,r=23,z=0,q=2,C=1;${Buffer.from("/excalidraw-1a2b3c4d-7").toString("base64")}\x1b\\`,
    );
  });

  it("gives the pixel size of a raw RGBA frame", () => {
    expect(place(1, file, 80, 23, { width: 800, height: 600 })).toContain(
      "\x1b_Ga=T,f=32,s=800,v=600,t=t,i=1,c=80,r=23,z=0,q=2,C=1;",
    );
  });

  it("overwrites a rectangle of an image's first frame without blending", () => {
    const rect = { x: 10, y: 5, width: 8, height: 6 };
    expect(edit(1, file, rect)).toContain(
      "\x1b_Ga=f,r=1,f=32,X=1,C=1,t=t,i=1,x=10,y=5,s=8,v=6,q=2;",
    );
  });
});

describe("tmux passthrough", () => {
  it("wraps a sequence for the terminal outside tmux, doubling every ESC in it", () => {
    expect(passthrough("\x1b_Ga=d,d=I,i=1,q=2;\x1b\\")).toBe(
      "\x1bPtmux;\x1b\x1b_Ga=d,d=I,i=1,q=2;\x1b\x1b\\\x1b\\",
    );
  });
});

describe("viewport", () => {
  it("leaves the last row for the status line and renders retina cells at scale 2", () => {
    const capabilities = {
      graphics: true,
      textArea: { width: 2400, height: 1600 },
      cell: { width: 18, height: 40 },
      pixelMouse: true,
    };
    expect(viewportFor(capabilities, 40, 200, undefined)).toEqual({
      width: 1200,
      height: 780,
      scale: 2,
    });
  });

  it("uses the scale the user asked for", () => {
    const capabilities = {
      graphics: true,
      textArea: { width: 1200, height: 800 },
      cell: { width: 9, height: 20 },
      pixelMouse: true,
    };
    expect(viewportFor(capabilities, 40, 200, 1).scale).toBe(1);
  });

  it("spans the cells when the window is wider, as iTerm2's is with its margins", () => {
    const capabilities = {
      graphics: true,
      textArea: { width: 587, height: 412 },
      cell: { width: 7, height: 15 },
      pixelMouse: true,
    };
    expect(viewportFor(capabilities, 25, 80)).toEqual({ width: 560, height: 360, scale: 1 });
  });

  it("gives the mouse cell in CSS pixels where the mouse reports cells, as inside tmux", () => {
    const capabilities = {
      textArea: { width: 2400, height: 1600 },
      cell: { width: 18, height: 40 },
      pixelMouse: false,
    };
    expect(viewportFor(capabilities, 40, 200).mouseCellSize).toBe(20);
  });

  it("refuses a terminal that did not report pixel sizes", () => {
    expect(() => viewportFor({ pixelMouse: true }, 40, 80)).toThrow(/pixels/);
  });
});

describe("text a drawing or file name controls", () => {
  const clipboard = "\x1b]52;c;cHduZWQ=\x07";

  it("reaches the status line with its escape sequences spelled out", () => {
    const line = statusLine(24, `${clipboard}.excalidraw`, 80);
    expect(line).toContain("\\x1b]52;c;cHduZWQ=\\x07.excalidraw");
    expect(line.split("\x1b")).toHaveLength(4);
  });

  it("reaches the terminal from an error quoting a drawing with them spelled out", () => {
    const dir = mkdtempSync(join(tmpdir(), "escape-"));
    const drawing = join(dir, "d.excalidraw");
    writeFileSync(drawing, JSON.stringify({ type: clipboard, elements: [] }));
    let stderr = "";
    try {
      execFileSync("node", ["dist/cli.js", "export", drawing, "--out", join(dir, "d.png")], {
        stdio: "pipe",
      });
    } catch (error) {
      stderr = String((error as { stderr: Buffer }).stderr);
    }
    expect(stderr).toContain("has type \\x1b]52;c;cHduZWQ=\\x07");
    expect(stderr).not.toContain("\x1b");
  });
});

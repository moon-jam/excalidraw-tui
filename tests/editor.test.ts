import { inflateSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ChromeEditor, type Frame } from "../src/editor.ts";
import { InputParser } from "../src/input.ts";
import { readScene } from "../src/scene.ts";

// Drives the real editor in headless Chrome with the bytes kitty would send.
// Needs `npm run build` first; scripts/check.sh does that.
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
let editor: ChromeEditor;

beforeAll(async () => {
  editor = await ChromeEditor.open({
    scene: readScene("tests/fixtures/one-box.excalidraw"),
    viewport: { width: 1000, height: 700, scale: 1 },
    webDir: "dist/web",
    browser: process.env.EXCALIDRAW_TUI_BROWSER,
  });
});
afterAll(() => editor?.close());

async function send(bytes: string) {
  for (const event of new InputParser().feed(bytes)) await editor.input(event);
}

const elements = async () =>
  (
    JSON.parse(await editor.serialize()).elements as {
      type: string;
      width: number;
      height: number;
      text?: string;
      isDeleted: boolean;
    }[]
  ).filter((e) => !e.isDeleted);

describe("editor", () => {
  it("loads the drawing from the file", async () => {
    expect((await elements()).map((e) => e.type)).toEqual(["rectangle"]);
  });

  it("draws a rectangle from a key press and a mouse drag", async () => {
    await send("\x1b[114u\x1b[114;1:3u");
    await send("\x1b[<0;601;401M\x1b[<32;701;461M\x1b[<32;801;521M\x1b[<0;801;521m");
    await send("\x1b[27u\x1b[27;1:3u");
    const boxes = (await elements()).filter((e) => e.type === "rectangle");
    expect(boxes).toHaveLength(2);
    expect(boxes[1]).toMatchObject({ width: 200, height: 120 });
  });

  it("types text the US keyboard layout does not have", async () => {
    await send("\x1b[116u\x1b[116;1:3u\x1b[<0;301;501M\x1b[<0;301;501m");
    await send("\x1b[104u\x1b[104;1:3u\x1b[105u\x1b[105;1:3u");
    await send("\x1b[20013u\x1b[20013;1:3u");
    await send("\x1b[27u\x1b[27;1:3u");
    const texts = (await elements()).filter((e) => e.type === "text").map((e) => e.text);
    expect(texts).toEqual(["hi中"]);
  });

  it("types capital letters and symbols with Shift held", async () => {
    await send("\x1b[116u\x1b[116;1:3u\x1b[<0;301;601M\x1b[<0;301;601m");
    await send("\x1b[57441;2u\x1b[97;2;65u\x1b[97;2:3u\x1b[49;2;33u\x1b[49;2:3u\x1b[57441;1:3u");
    await send("\x1b[98u\x1b[98;1:3u\x1b[27u\x1b[27;1:3u");
    const texts = (await elements()).filter((e) => e.type === "text").map((e) => e.text);
    expect(texts).toContain("A!b");
  });

  it("types into a shape after a double-click", async () => {
    // The rectangle drawn above spans 600..800 x 400..520.
    await send("\x1b[<0;701;461M\x1b[<0;701;461m\x1b[<0;701;461M\x1b[<0;701;461m");
    await send("\x1b[111u\x1b[111;1:3u\x1b[107u\x1b[107;1:3u\x1b[27u\x1b[27;1:3u");
    const all = await elements();
    const label = all.find((e) => e.type === "text" && e.text === "ok") as
      | { containerId?: string }
      | undefined;
    expect(label?.containerId).toBeTruthy();
  });

  it("streams PNG frames when the page repaints", async () => {
    const frame = new Promise<Frame>((resolve) => editor.onFrame(resolve));
    await send("\x1b[<32;101;101M");
    expect((await frame).data.subarray(0, 4)).toEqual(PNG);
  });

  it("cannot reach anything beyond 127.0.0.1", async () => {
    const page = (editor as unknown as { page: import("playwright-core").Page }).page;
    // A CORS error or a missing network would fail differently; this code means our block.
    const failed = page.waitForEvent("requestfailed", (r) =>
      r.url().startsWith("https://example.com"),
    );
    await page.evaluate(() => {
      document.body.appendChild(Object.assign(new Image(), { src: "https://example.com/x.png" }));
    });
    expect((await failed).failure()?.errorText).toMatch(/^net::ERR_BLOCKED_BY_CLIENT/);
  });

  it("labels toolbar tools with their letter shortcuts", async () => {
    const page = (editor as unknown as { page: import("playwright-core").Page }).page;
    const label = await page
      .locator('label:has([data-testid="toolbar-rectangle"]) .ToolIcon__keybinding')
      .textContent();
    expect(label).toBe("R");
  });

  it("exports the same PNG every time", async () => {
    const first = await editor.exportPng(2);
    expect(first.subarray(0, 4)).toEqual(PNG);
    expect((await editor.exportPng(2)).equals(first)).toBe(true);
  });
});

describe("frames on a retina terminal", () => {
  it("settle at the terminal's pixel size, not the page's CSS size", async () => {
    const retina = await ChromeEditor.open({
      scene: null,
      viewport: { width: 400, height: 300, scale: 2 },
      webDir: "dist/web",
      browser: process.env.EXCALIDRAW_TUI_BROWSER,
    });
    try {
      const sizes: number[][] = [];
      await new Promise<void>((resolve) =>
        retina.onFrame(({ data }) => {
          sizes.push([data.readUInt32BE(16), data.readUInt32BE(20)]);
          if (sizes.at(-1)?.[0] === 800) resolve();
        }),
      );
      // Frames drawn while the page repaints are CSS size; the last one is sharp.
      expect(sizes.at(-1)).toEqual([800, 600]);
    } finally {
      await retina.close();
    }
  });
});

// The first pixel of an 8-bit RGBA PNG. Every row filter leaves pixel (0, 0) unchanged.
function firstPixel(png: Buffer): number[] {
  const chunks: Buffer[] = [];
  for (let at = 8; at < png.length; ) {
    const length = png.readUInt32BE(at);
    if (png.toString("ascii", at + 4, at + 8) === "IDAT")
      chunks.push(png.subarray(at + 8, at + 8 + length));
    at += length + 12;
  }
  return [...inflateSync(Buffer.concat(chunks)).subarray(1, 5)];
}

describe("the terminal view", () => {
  it("draws no background but saves the drawing's own", async () => {
    const view = await ChromeEditor.open({
      scene: readScene("tests/fixtures/one-box.excalidraw"),
      viewport: { width: 400, height: 300, scale: 1 },
      webDir: "dist/web",
      browser: process.env.EXCALIDRAW_TUI_BROWSER,
      transparent: true,
      theme: "dark",
    });
    try {
      const { data: frame } = await new Promise<Frame>((resolve) => view.onFrame(resolve));
      expect(frame[25]).toBe(6); // color type RGBA
      expect(firstPixel(frame)[3]).toBe(0);
      expect(JSON.parse(await view.serialize()).appState.viewBackgroundColor).toBe("#ffffff");
    } finally {
      await view.close();
    }
  });
});

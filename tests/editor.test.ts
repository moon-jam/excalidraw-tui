import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { DOMWindow } from "jsdom";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  domCode,
  domKey,
  Editor,
  type Frame,
  keyMods,
  type Viewport,
  wrappedIndex,
} from "../src/editor.ts";
import { decodeMods, InputParser } from "../src/input.ts";
import { readScene, type Scene, writeScene } from "../src/scene.ts";
import { Screen } from "./screen.ts";

// Drives Excalidraw in jsdom with the bytes kitty would send. Needs `npm run build` first;
// scripts/check.sh does that.
let editor: Editor;
// Excalidraw takes Cmd on macOS and Ctrl elsewhere, as in a browser on this machine.
const command = process.platform === "darwin" ? 9 : 5;

const open = (scene: Scene | null, viewport: Viewport = { width: 1000, height: 700, scale: 1 }) =>
  Editor.open({ scene, viewport, webDir: "dist/web", transparent: true });

beforeAll(async () => {
  editor = await open(readScene("tests/fixtures/one-box.excalidraw"));
});
afterAll(() => editor?.close());

async function send(bytes: string) {
  for (const event of new InputParser().feed(bytes)) await editor.input(event);
}

// The bytes kitty sends: a key's press and release, a left click, a pointer move, a wheel turn
// down, and ? (Shift and /).
const key = (code: number) => `\x1b[${code}u\x1b[${code};1:3u`;
const at = (x: number, y: number, button = 0) =>
  `\x1b[<${button};${x + 1};${y + 1}M\x1b[<${button};${x + 1};${y + 1}m`;
const hover = (x: number, y: number) => `\x1b[<35;${x + 1};${y + 1}M`;
const wheel = (x: number, y: number) => `\x1b[<65;${x + 1};${y + 1}M`;
const question = "\x1b[63;2u\x1b[63;2:3u";

type Shape = { type: string; x: number; y: number; width: number; height: number };
const elements = async (): Promise<Shape[]> =>
  (JSON.parse(await editor.serialize()).elements as (Shape & { isDeleted: boolean })[]).filter(
    (e) => !e.isDeleted,
  );

describe("editor", () => {
  it("loads the drawing from the file", async () => {
    expect((await elements()).map((e) => e.type)).toEqual(["rectangle"]);
  });

  it("draws a rectangle from a key press and a mouse drag", async () => {
    await send("\x1b[114u\x1b[114;1:3u");
    await send("\x1b[<0;601;401M\x1b[<32;701;461M\x1b[<32;801;521M\x1b[<0;801;521m");
    const boxes = (await elements()).filter((e) => e.type === "rectangle");
    expect(boxes).toHaveLength(2);
    expect(boxes[1]).toMatchObject({ width: 200, height: 120 });
  });

  it("moves the selected rectangle with a drag", async () => {
    const before = (await elements())[1];
    await send("\x1b[<0;701;461M\x1b[<32;731;481M\x1b[<32;751;501M\x1b[<0;751;501m");
    const after = (await elements())[1];
    expect([after?.x, after?.y]).toEqual([(before?.x ?? 0) + 50, (before?.y ?? 0) + 40]);
  });

  it("undoes the move and redoes it", async () => {
    const moved = (await elements())[1];
    await send(`\x1b[122;${command}u\x1b[122;${command}:3u`);
    expect((await elements())[1]?.x).toBe((moved?.x ?? 0) - 50);
    await send(`\x1b[122;${command + 1}u\x1b[122;${command + 1}:3u`);
    expect((await elements())[1]?.x).toBe(moved?.x);
  });

  it("pans with the wheel and zooms with Ctrl and the wheel", async () => {
    const draw = async () => {
      await send("\x1b[114u\x1b[114;1:3u\x1b[<0;351;501M\x1b[<32;401;551M\x1b[<32;451;601M");
      await send("\x1b[<0;451;601m");
      return (await elements()).at(-1);
    };
    const first = await draw();
    await send("\x1b[<65;351;501M\x1b[<65;351;501M");
    const panned = await draw();
    expect((panned?.y ?? 0) - (first?.y ?? 0)).toBe(120);
    await send("\x1b[<80;351;501M\x1b[<80;351;501M");
    const zoomed = await draw();
    expect(zoomed?.width).toBeLessThan(100);
  });

  it("deletes the selected shape", async () => {
    const count = (await elements()).length;
    await send("\x1b[3~\x1b[3;1:3~");
    expect(await elements()).toHaveLength(count - 1);
  });

  it("types capital letters and symbols with Shift held", async () => {
    const window = (editor as unknown as { window: DOMWindow }).window;
    const keys: string[] = [];
    const record = (event: KeyboardEvent) =>
      keys.push(`${event.key} ${event.code} ${event.shiftKey}`);
    window.document.addEventListener("keydown", record);
    await send("\x1b[57441;2u\x1b[97;2;65u\x1b[97;2:3u\x1b[49;2;33u\x1b[49;2:3u\x1b[57441;1:3u");
    window.document.removeEventListener("keydown", record);
    expect(keys).toEqual(["Shift ShiftLeft true", "A KeyA true", "! Digit1 true"]);
  });

  it("cannot reach the network", async () => {
    let requests = 0;
    const server = createServer((_request, response) => {
      requests += 1;
      response.end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/x`;
    try {
      const window = (editor as unknown as { window: DOMWindow }).window;
      expect(() => new window.XMLHttpRequest()).toThrow(/blocked/);
      expect(() => new window.WebSocket(url.replace("http", "ws"))).toThrow(/blocked/);
      expect("fetch" in window).toBe(false);
      const { document } = window;
      document.body.append(
        Object.assign(document.createElement("img"), { src: url }),
        Object.assign(document.createElement("link"), { rel: "stylesheet", href: url }),
        Object.assign(document.createElement("script"), { src: url }),
        Object.assign(document.createElement("iframe"), { src: url }),
      );
      const image = new window.Image();
      const failed = new Promise((resolve) => {
        image.onerror = resolve;
      });
      image.src = url;
      await failed;
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(requests).toBe(0);
    } finally {
      server.close();
    }
  });
});

describe("shapes and gestures", () => {
  let view: Editor;
  beforeAll(async () => {
    // Wide enough that the shapes stay clear of the properties panel on the left.
    view = await open(null, { width: 1200, height: 700, scale: 1 });
  });
  afterAll(() => view?.close());
  const drive = async (bytes: string) => {
    for (const event of new InputParser().feed(bytes)) await view.input(event);
  };
  const shapes = async () =>
    (JSON.parse(await view.serialize()).elements as (Shape & { isDeleted: boolean })[])
      .filter((e) => !e.isDeleted)
      .map((e) => `${e.type} ${Math.round(e.x)},${Math.round(e.y)} ${e.width}x${e.height}`);
  const esc = key(27);
  const drag = (x0: number, y0: number, x1: number, y1: number) =>
    `\x1b[<0;${x0 + 1};${y0 + 1}M\x1b[<32;${(x0 + x1) / 2 + 1};${(y0 + y1) / 2 + 1}M` +
    `\x1b[<32;${x1 + 1};${y1 + 1}M\x1b[<0;${x1 + 1};${y1 + 1}m`;

  it("draws diamonds, ellipses, arrows, and lines", async () => {
    // d, o, a, l
    for (const [index, code] of [100, 111, 97, 108].entries()) {
      await drive(key(code) + drag(300 + 150 * index, 100, 380 + 150 * index, 180) + esc);
    }
    expect(await shapes()).toEqual([
      "diamond 300,100 80x80",
      "ellipse 450,100 80x80",
      "arrow 600,100 80x80",
      "line 750,100 80x80",
    ]);
  });

  it("resizes a shape from its corner handle", async () => {
    await drive(esc + key(114) + drag(300, 300, 500, 400));
    await drive(drag(504, 404, 544, 444));
    expect((await shapes()).at(-1)).toBe("rectangle 300,300 240x140");
  });

  it("pans with Space held and with the hand tool", async () => {
    await drive(`${esc}\x1b[32u${drag(800, 500, 850, 560)}\x1b[32;1:3u`);
    await drive(key(114) + drag(300, 300, 500, 400));
    expect((await shapes()).at(-1)).toBe("rectangle 250,240 200x100");
    await drive(esc + key(104) + drag(800, 500, 820, 530) + key(118));
    await drive(key(114) + drag(300, 300, 500, 400));
    expect((await shapes()).at(-1)).toBe("rectangle 230,210 200x100");
  });

  it("erases the shapes the eraser crosses", async () => {
    // The view moved by 70, 90, so the diamond and ellipse now sit on screen row 190..270.
    const moves = Array.from({ length: 40 }, (_, i) => `\x1b[<32;${251 + i * 10};231M`).join("");
    await drive(`${esc}${key(101)}\x1b[<0;251;231M${moves}\x1b[<0;651;231m`);
    expect((await shapes()).filter((s) => /^(diamond|ellipse)/.test(s))).toEqual([]);
    expect(await shapes()).toHaveLength(5);
  });
});

describe("frames", () => {
  it("are raw RGBA at the terminal's pixel size, with no background", async () => {
    const retina = await open(null, { width: 400, height: 300, scale: 2 });
    try {
      const frame = await new Promise<Frame>((resolve) => retina.onFrame(resolve));
      expect(frame).toMatchObject({ width: 800, height: 600 });
      expect(frame.data.length).toBe(800 * 600 * 4);
      expect(frame.data[3]).toBe(0);
    } finally {
      await retina.close();
    }
  });

  it("are sent only when the picture changes", async () => {
    const view = await open(null);
    try {
      let count = 0;
      await view.onFrame(() => {
        count += 1;
      });
      const sent = count;
      const send = async (bytes: string) => {
        for (const event of new InputParser().feed(bytes)) await view.input(event);
      };
      // Hovering empty paper draws nothing. A key Excalidraw ignores draws nothing either.
      await send(hover(10, 10) + hover(600, 400) + key(121));
      expect(count).toBe(sent);
      await send("\x1b[114u\x1b[114;1:3u\x1b[<0;301;151M\x1b[<32;351;201M");
      expect(count).toBeGreaterThan(sent);
    } finally {
      await view.close();
    }
  });

  it("carry only the changed part of the drawing while dragging, and no controls", async () => {
    const view = await open(null, { width: 800, height: 600, scale: 2 });
    try {
      const frames: Frame[] = [];
      await view.onFrame((frame) => frames.push(frame));
      const send = async (bytes: string) => {
        for (const event of new InputParser().feed(bytes)) await view.input(event);
      };
      await send("\x1b[114u\x1b[114;1:3u\x1b[<0;801;601M\x1b[<32;851;641M");
      frames.length = 0;
      await send("\x1b[<32;901;681M\x1b[<32;951;721M");
      expect(frames.length).toBeGreaterThan(0);
      for (const frame of frames) {
        expect(frame).toMatchObject({ layer: "scene" });
        if (!frame.rect) throw new Error("expected a partial frame");
        expect(frame.rect.width * frame.rect.height).toBeLessThan((1600 * 1200) / 10);
        expect(frame.data.length).toBe(frame.rect.width * frame.rect.height * 4);
      }
    } finally {
      await view.close();
    }
  });

  it("send whole frames of both layers after a resize, even at the same size", async () => {
    const view = await open(null, { width: 400, height: 300, scale: 1 });
    try {
      const frames: Frame[] = [];
      await view.onFrame((frame) => frames.push(frame));
      frames.length = 0;
      await view.resize({ width: 400, height: 300, scale: 1 });
      const whole = frames.filter((frame) => !frame.rect);
      expect(whole.map((frame) => frame.layer).sort()).toEqual(["controls", "scene"]);
    } finally {
      await view.close();
    }
  });

  it("follow a resize", async () => {
    const view = await open(null, { width: 400, height: 300, scale: 1 });
    try {
      const sizes: number[][] = [];
      await view.onFrame((frame) => {
        sizes.push([frame.width, frame.height]);
      });
      await view.resize({ width: 500, height: 200, scale: 2 });
      expect(sizes.at(-1)).toEqual([1000, 400]);
    } finally {
      await view.close();
    }
  });
});

describe("saving", () => {
  it("writes the drawing's own background, not the terminal view's", async () => {
    const scene = readScene("tests/fixtures/one-box.excalidraw");
    scene.appState = { viewBackgroundColor: "#ffc9c9" };
    const view = await open(scene);
    try {
      const path = join(mkdtempSync(join(tmpdir(), "editor-")), "d.excalidraw");
      writeScene(path, await view.serialize());
      const saved = readScene(path);
      expect(saved.appState?.viewBackgroundColor).toBe("#ffc9c9");
      expect(saved.elements).toHaveLength(1);
    } finally {
      await view.close();
    }
  });
});

describe("frames for the controls", () => {
  it("carry only what changed, and leave the drawing alone", async () => {
    const view = await open(readScene("tests/fixtures/one-box.excalidraw"));
    const frames: Frame[] = [];
    await view.onFrame((frame) => frames.push(frame));
    const framesFrom = async (bytes: string) => {
      frames.length = 0;
      for (const event of new InputParser().feed(bytes)) await view.input(event);
      return frames.map((frame) => `${frame.layer}${frame.rect ? " part" : " whole"}`);
    };
    expect(await framesFrom(hover(535, 35))).toEqual(["controls part"]);
    await framesFrom(question);
    expect(await framesFrom(wheel(500, 350))).toEqual(["controls part"]);
    view.close();
  });
});

describe("the compiled code cache", () => {
  it("is replaced when it is damaged, and excalidraw-tui still runs", () => {
    const home = mkdtempSync(join(tmpdir(), "cache-"));
    const cache = join(home, "excalidraw-tui", "main.js.v8");
    mkdirSync(dirname(cache), { recursive: true });
    writeFileSync(cache, "not V8 code");
    const out = join(home, "d.png");
    execFileSync(
      "node",
      ["dist/cli.js", "export", "tests/fixtures/one-box.excalidraw", "--out", out],
      {
        env: { ...process.env, XDG_CACHE_HOME: home },
      },
    );
    expect(statSync(out).size).toBeGreaterThan(0);
    expect(statSync(cache).size).toBeGreaterThan(100_000);
  });
});

describe("export", () => {
  it("writes the same PNG every time, at the scale asked for, on the drawing's background", async () => {
    const dir = mkdtempSync(join(tmpdir(), "export-"));
    const exportTo = (name: string) => {
      const out = join(dir, name);
      execFileSync("node", [
        "dist/cli.js",
        "export",
        "tests/fixtures/one-box.excalidraw",
        "--out",
        out,
        "--scale",
        "2",
      ]);
      return readFileSync(out);
    };
    const [first, second] = [exportTo("a.png"), exportTo("b.png")];
    expect(first.equals(second)).toBe(true);
    // The 160x80 box with Excalidraw's 10 pixel export padding, at scale 2.
    expect([first.readUInt32BE(16), first.readUInt32BE(20)]).toEqual([360, 200]);
    const { loadImage, createCanvas } = await import("@napi-rs/canvas");
    const image = await loadImage(first);
    const context = createCanvas(image.width, image.height).getContext("2d");
    context.drawImage(image, 0, 0);
    expect([...context.getImageData(0, 0, 1, 1).data]).toEqual([255, 255, 255, 255]);
  });

  it("draws a drawing's images from data URLs and never reads a path a drawing names", async () => {
    const { loadImage, createCanvas } = await import("@napi-rs/canvas");
    const red = createCanvas(8, 8);
    const redContext = red.getContext("2d");
    redContext.fillStyle = "#ff0000";
    redContext.fillRect(0, 0, 8, 8);
    const box = readScene("tests/fixtures/one-box.excalidraw").elements[0] as object;
    const image = (id: string, x: number) => ({
      ...box,
      id,
      type: "image",
      x,
      y: 0,
      width: 100,
      height: 100,
      fileId: id,
      status: "saved",
      scale: [1, 1],
    });
    const file = (id: string, dataURL: string) => ({
      id,
      mimeType: "image/png",
      dataURL,
      created: 1,
    });
    const dir = mkdtempSync(join(tmpdir(), "export-"));
    const pathImage = join(dir, "secret.png");
    writeFileSync(pathImage, red.toBuffer("image/png"));
    const input = join(dir, "images.excalidraw");
    writeScene(
      input,
      JSON.stringify({
        type: "excalidraw",
        elements: [image("data", 0), image("path", 200)],
        files: {
          data: file("data", red.toDataURL("image/png")),
          path: file("path", pathImage),
        },
      }),
    );
    const out = join(dir, "images.png");
    execFileSync("node", ["dist/cli.js", "export", input, "--out", out], { timeout: 20_000 });
    const png = await loadImage(readFileSync(out));
    const context = createCanvas(png.width, png.height).getContext("2d");
    context.drawImage(png, 0, 0);
    const at = (x: number) => [...context.getImageData(x, 60, 1, 1).data];
    // Export padding is 10 pixels: the data URL image fills x 10-110, the path one x 210-310.
    expect(at(60)).toEqual([255, 0, 0, 255]);
    expect(at(260)).not.toEqual([255, 0, 0, 255]);
  });
});

describe("keys as the page sees them", () => {
  const mods = (value: number) => decodeMods(value);

  it("names the character a key types", () => {
    expect(domKey({ key: "a", text: "A", mods: mods(2) })).toBe("A");
    expect(domKey({ key: "z", text: "", mods: mods(6) })).toBe("Z");
    expect(domKey({ key: "z", text: "", mods: mods(5) })).toBe("z");
    expect(domKey({ key: "Space", text: " ", mods: mods(1) })).toBe(" ");
    expect(domKey({ key: "ArrowLeft", text: "", mods: mods(1) })).toBe("ArrowLeft");
  });

  it("names the physical key on a US layout", () => {
    expect(["a", "1", "Space", "=", "Shift", "Enter", "é"].map(domCode)).toEqual([
      "KeyA",
      "Digit1",
      "Space",
      "Equal",
      "ShiftLeft",
      "Enter",
      "",
    ]);
  });

  it("reports a modifier key's own state after the key", () => {
    expect(keyMods({ action: "down", key: "Shift", mods: mods(1) }).shift).toBe(true);
    expect(keyMods({ action: "up", key: "Shift", mods: mods(2) }).shift).toBe(false);
  });
});

// The pixel at x, y of a raw RGBA frame.
const pixel = (frame: Frame, x: number, y: number) => {
  const at = (y * frame.width + x) * 4;
  return [...frame.data.subarray(at, at + 4)];
};
// Pixels with any ink in the rectangle from x0, y0 to x1, y1.
const ink = (frame: Frame, x0: number, y0: number, x1: number, y1: number) => {
  let count = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (pixel(frame, x, y)[3]) count++;
  return count;
};
// What the screen shows now, partial updates and controls included.
const latestFrame = async (view: Editor) => {
  const screen = new Screen();
  await view.onFrame((frame) => screen.apply(frame));
  return () => screen.frame();
};

describe("freehand drawing", () => {
  it("shows the stroke while drawing and saves it", async () => {
    const view = await open(null, { width: 800, height: 300, scale: 1 });
    try {
      const frame = await latestFrame(view);
      const drive = async (bytes: string) => {
        for (const event of new InputParser().feed(bytes)) await view.input(event);
      };
      expect(ink(frame(), 400, 100, 600, 200)).toBe(0);
      // p, then a press and moves along a diagonal from 400,100 to 600,200.
      const moves = Array.from({ length: 20 }, (_, i) => {
        const step = i + 1;
        return `\x1b[<32;${401 + step * 10};${101 + step * 5}M`;
      }).join("");
      await drive(`\x1b[112u\x1b[112;1:3u\x1b[<0;401;101M${moves}`);
      // The stroke is on screen before the button comes up.
      expect(ink(frame(), 490, 140, 510, 160)).toBeGreaterThan(20);
      await drive("\x1b[<0;601;201m");
      const saved = JSON.parse(await view.serialize()).elements as {
        type: string;
        points: number[][];
      }[];
      expect(saved.map((e) => e.type)).toEqual(["freedraw"]);
      expect(saved[0]?.points.at(-1)).toEqual([200, 100]);
    } finally {
      await view.close();
    }
  });
});

// Excalidraw's own controls, drawn into the frame. Each test finds a control by Excalidraw's
// HTML (a data-testid or title), asks where the frame shows it, and clicks there with the
// bytes kitty sends, so the click goes through the same hit-testing as a user's.
describe("Excalidraw's controls", () => {
  const viewport = { width: 1200, height: 1000, scale: 1 };
  let view: Editor;
  let frame: () => Frame;
  let copied: string[];
  beforeAll(async () => {
    view = await open(readScene("tests/fixtures/one-box.excalidraw"), viewport);
    frame = await latestFrame(view);
    copied = [];
    view.onClipboard((text) => copied.push(text));
  });
  afterAll(() => view?.close());
  const internals = () =>
    view as unknown as {
      window: DOMWindow;
      overlay: {
        boxOf(
          element: Element,
        ): { x: number; y: number; width: number; height: number } | undefined;
      };
    };
  const drive = async (bytes: string) => {
    for (const event of new InputParser().feed(bytes)) await view.input(event);
  };
  const where = (selector: string) => {
    const element = internals().window.document.querySelector(selector);
    if (!element) throw new Error(`Excalidraw has no ${selector}`);
    const { overlay } = internals();
    const label = element.closest("label");
    const box = overlay.boxOf(element) ?? (label ? overlay.boxOf(label) : undefined);
    if (!box) throw new Error(`${selector} is not drawn`);
    return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
  };
  const click = async (selector: string) => {
    const { x, y } = where(selector);
    await drive(at(x, y));
  };
  type Saved = Shape & {
    id: string;
    strokeColor: string;
    backgroundColor: string;
    fillStyle: string;
    strokeWidth: number;
    strokeStyle: string;
    roughness: number;
    roundness: unknown;
    opacity: number;
    groupIds: string[];
    endArrowhead: string | null;
    fontFamily: number;
    fontSize: number;
    textAlign: string;
    text: string;
  };
  const saved = async () =>
    (JSON.parse(await view.serialize()).elements as (Saved & { isDeleted: boolean })[]).filter(
      (e) => !e.isDeleted,
    );
  const esc = key(27);
  // The box from the fixture, centered in the 1200x1000 view: 520..680 x 460..540.
  const selectBox = () => drive(`${esc}${at(600, 500)}`);

  it("names the pointer shape a browser would show", async () => {
    await drive(`${esc}${hover(900, 700)}`);
    expect(view.pointerShape()).toBe("default");
    await drive(key(114));
    expect(view.pointerShape()).toBe("crosshair");
    const rectangle = where('[data-testid="toolbar-rectangle"]');
    await drive(hover(rectangle.x, rectangle.y));
    expect(view.pointerShape()).toBe("pointer");
    await drive(`${key(104)}${hover(900, 700)}`);
    expect(view.pointerShape()).toBe("grab");
    await drive(`${key(118)}${esc}`);
  });

  it("draws the toolbar, and picks a tool from a click on it", async () => {
    // The toolbar is a white island centered at the top.
    expect(pixel(frame(), 600, 18)).toEqual([255, 255, 255, 255]);
    await click('[data-testid="toolbar-ellipse"]');
    await drive("\x1b[<0;901;201M\x1b[<32;951;251M\x1b[<32;1001;301M\x1b[<0;1001;301m");
    expect((await saved()).at(-1)?.type).toBe("ellipse");
    // The active tool's button gets Excalidraw's selected color.
    await click('[data-testid="toolbar-diamond"]');
    const diamond = where('[data-testid="toolbar-diamond"]');
    expect(pixel(frame(), diamond.x - 14, diamond.y - 14)).toEqual([224, 223, 255, 255]);
    await drive(esc + esc);
  });

  it("takes a click right after drawing as a first click, not a double-click", async () => {
    await click('[data-testid="toolbar-rectangle"]');
    await drive(
      `\x1b[<0;801;651M\x1b[<32;851;701M\x1b[<32;901;751M\x1b[<0;901;751m${at(800, 650)}`,
    );
    expect(internals().window.tui?.editingText()).toBeNull();
    expect((await saved()).map((e) => e.type)).not.toContain("text");
    await drive(esc);
  });

  it("writes on a shape from a double-click", async () => {
    await drive(esc + at(600, 500) + at(600, 500));
    expect(internals().window.tui?.editingText()?.element.containerId).toBeTruthy();
    await drive(esc + esc);
  });

  it("keeps the tool after drawing when the lock is on", async () => {
    await click('[data-testid="toolbar-lock"]');
    await drive(key(114));
    const count = (await saved()).length;
    for (const x of [900, 1000]) {
      await drive(`\x1b[<0;${x + 1};601M\x1b[<32;${x + 31};631M\x1b[<32;${x + 61};661M`);
      await drive(`\x1b[<0;${x + 61};661m`);
    }
    expect((await saved()).slice(count).map((e) => e.type)).toEqual(["rectangle", "rectangle"]);
    await click('[data-testid="toolbar-lock"]');
    await drive(esc + esc);
  });

  it("changes the selected shape's style from the properties panel", async () => {
    await selectBox();
    await click('[data-testid="color-top-pick-#e03131"]');
    await click('[data-testid="color-top-pick-#ffec99"]');
    await click('[data-testid="fill-hachure"]');
    await click('[data-testid="strokeWidth-extraBold"]');
    await click('[title="Dashed"]');
    await click('[title="Architect"]');
    await click('[title="Sharp"]');
    expect((await saved())[0]).toMatchObject({
      strokeColor: "#e03131",
      backgroundColor: "#ffec99",
      fillStyle: "hachure",
      strokeWidth: 4,
      strokeStyle: "dashed",
      roughness: 0,
      roundness: null,
    });
  });

  it("sets opacity from a click on the slider", async () => {
    await selectBox();
    const slider = where('[data-testid="opacity"]');
    // The middle of the track is 50%.
    await drive(at(slider.x + 2, slider.y));
    expect((await saved())[0]?.opacity).toBe(50);
  });

  it("undoes and redoes a change with the buttons at the bottom", async () => {
    await selectBox();
    await click('[data-testid="color-top-pick-#2f9e44"]');
    expect((await saved())[0]?.strokeColor).toBe("#2f9e44");
    await click('[data-testid="button-undo"]');
    expect((await saved())[0]?.strokeColor).toBe("#e03131");
    await click('[data-testid="button-redo"]');
    expect((await saved())[0]?.strokeColor).toBe("#2f9e44");
  });

  it("reorders, duplicates, and deletes from the panel", async () => {
    await selectBox();
    await click('[title^="Bring to front"]');
    expect((await saved()).at(-1)?.id).toBe("box");
    await click('[title^="Send to back"]');
    expect((await saved())[0]?.id).toBe("box");
    const count = (await saved()).length;
    await click('[aria-label="Duplicate"]');
    expect(await saved()).toHaveLength(count + 1);
    await click('[aria-label="Delete"]');
    expect(await saved()).toHaveLength(count);
  });

  it("zooms with the buttons at the bottom left", async () => {
    const level = () =>
      internals().window.document.querySelector(".reset-zoom-button")?.textContent;
    await click(".zoom-in-button");
    expect(level()).toBe("110%");
    await click(".zoom-out-button");
    await click(".zoom-out-button");
    expect(level()).toBe("90%");
    await click(".reset-zoom-button");
    expect(level()).toBe("100%");
  });

  it("picks a color from the full palette and from a typed hex code", async () => {
    await selectBox();
    await click('[aria-label="Stroke"]');
    await click('[data-testid="color-blue"]');
    expect((await saved())[0]?.strokeColor).toBe("#1971c2");
    // The picker stays open after a pick, as on excalidraw.com.
    await click("input.color-picker-input");
    const all = `\x1b[97;${command}u\x1b[97;${command}:3u`;
    await drive(`${all}${[..."e8590c"].map((c) => key(c.codePointAt(0) ?? 0)).join("")}`);
    expect((await saved())[0]?.strokeColor).toBe("#e8590c");
    await drive(esc);
  });

  it("picks a color from the canvas with the eye dropper", async () => {
    await selectBox();
    // A solid, opaque #ffc9c9 fill under the middle of the box.
    await click('[data-testid="fill-solid"]');
    await click('[data-testid="color-top-pick-#ffc9c9"]');
    const slider = where('[data-testid="opacity"]');
    await drive(at(slider.x + 90, slider.y));
    await click('[aria-label="Stroke"]');
    await click(".excalidraw-eye-dropper-trigger");
    await drive(at(600, 500));
    expect((await saved())[0]?.strokeColor).toBe("#ffc9c9");
    await drive(esc);
  });

  it("sets an arrow's arrowheads from the picker", async () => {
    await drive(
      `${esc}${key(97)}\x1b[<0;801;801M\x1b[<32;901;851M\x1b[<32;1001;901M\x1b[<0;1001;901m`,
    );
    await click('[aria-label="arrowhead_end"]');
    await click('.picker [aria-label="Triangle"]');
    expect((await saved()).at(-1)?.endArrowhead).toBe("triangle");
  });

  it("sets a text's font, size, and alignment", async () => {
    const typed = [..."Hi"].map((c) => key(c.codePointAt(0) ?? 0)).join("");
    await drive(`${esc}${esc}${key(116)}${at(900, 300)}${typed}${esc}`);
    await click('[data-testid="fontSize-large"]');
    await click('[data-testid="align-horizontal-center"]');
    await click('[data-testid="font-family-show-fonts"]');
    const nunito = [...internals().window.document.querySelectorAll(".dropdown-menu-item")].find(
      (item) => item.textContent?.includes("Nunito"),
    );
    if (!nunito) throw new Error("the font list has no Nunito");
    const box = internals().overlay.boxOf(nunito);
    await drive(at(Math.round((box?.x ?? 0) + 40), Math.round((box?.y ?? 0) + 16)));
    expect((await saved()).at(-1)).toMatchObject({
      text: "Hi",
      fontSize: 28,
      textAlign: "center",
      fontFamily: 6,
    });
  });

  it("shows Excalidraw's help on ?, scrolls it, and closes it on a click beside it", async () => {
    const document = internals().window.document;
    await drive(question);
    expect(document.querySelector(".HelpDialog")).not.toBeNull();
    const row = [...document.querySelectorAll(".HelpDialog__shortcut")].at(-1);
    if (!row) throw new Error("the help dialog has no shortcuts");
    const top = () => internals().overlay.boxOf(row)?.y ?? Number.NaN;
    const before = top();
    expect(before).toBeGreaterThan(viewport.height);
    await drive(wheel(600, 500).repeat(40));
    expect(top()).toBeLessThan(before);
    await drive(at(10, 10));
    expect(document.querySelector(".HelpDialog")).toBeNull();
  });

  it("opens the context menu on a right-click and runs its items", async () => {
    await selectBox();
    const count = (await saved()).length;
    const menu = (testId: string) => `.context-menu [data-testid="${testId}"] button`;
    await drive(at(600, 500, 2));
    await click(menu("duplicateSelection"));
    expect(await saved()).toHaveLength(count + 1);
    await drive(at(600, 500, 2));
    await click(menu("copy"));
    expect(JSON.parse(copied.at(-1) ?? "{}").type).toBe("excalidraw/clipboard");
    await drive(at(900, 800, 2));
    await click(menu("paste"));
    expect(await saved()).toHaveLength(count + 2);
    await drive(at(900, 800, 2));
    await click(menu("selectAll"));
    await drive(at(600, 500, 2));
    await click(menu("group"));
    expect(new Set((await saved()).map((e) => e.groupIds.length))).toEqual(new Set([1]));
    await drive(at(600, 500, 2));
    await click(menu("ungroup"));
    expect(new Set((await saved()).map((e) => e.groupIds.length))).toEqual(new Set([0]));
    await drive(at(600, 500, 2));
    await click(menu("deleteSelectedElements"));
    expect(await saved()).toHaveLength(0);
  });
});

describe("the clipboard", () => {
  it("copies shapes with the copy shortcut, and pastes them from a terminal paste", async () => {
    const [from, to] = await Promise.all([
      open(readScene("tests/fixtures/one-box.excalidraw")),
      open(null),
    ]);
    try {
      const copied: string[] = [];
      from.onClipboard((text) => copied.push(text));
      const drive = async (view: Editor, bytes: string) => {
        for (const event of new InputParser().feed(bytes)) await view.input(event);
      };
      // Select all and copy, with no click first.
      await drive(
        from,
        `\x1b[97;${command}u\x1b[97;${command}:3u\x1b[99;${command}u\x1b[99;${command}:3u`,
      );
      expect(JSON.parse(copied.at(-1) ?? "{}").type).toBe("excalidraw/clipboard");
      // The same text pasted through the terminal, as from excalidraw.com, adds the box.
      await drive(to, `${hover(500, 350)}\x1b[200~${copied.at(-1)}\x1b[201~`);
      const pasted = JSON.parse(await to.serialize()).elements as { type: string }[];
      expect(pasted.map((e) => e.type)).toEqual(["rectangle"]);
    } finally {
      await Promise.all([from.close(), to.close()]);
    }
  });
});

describe("the properties panel in a short view", () => {
  it("scrolls with the wheel to the controls below its edge", async () => {
    const view = await open(readScene("tests/fixtures/one-box.excalidraw"), {
      width: 1000,
      height: 600,
      scale: 1,
    });
    try {
      await latestFrame(view);
      const { window, overlay } = view as unknown as {
        window: DOMWindow;
        overlay: { elementAt(x: number, y: number): Element | undefined };
      };
      const drive = async (bytes: string) => {
        for (const event of new InputParser().feed(bytes)) await view.input(event);
      };
      await drive("\x1b[<0;501;301M\x1b[<0;501;301m");
      // The panel ends at 600 - 166 + 76 = 510, so the Actions row is out of view.
      const remove = window.document.querySelector('[aria-label="Delete"]');
      const shown = () =>
        Array.from({ length: 30 }, (_, row) => overlay.elementAt(84, 76 + row * 15)).includes(
          remove ?? undefined,
        );
      expect(shown()).toBe(false);
      for (let turn = 0; turn < 10; turn++) await drive("\x1b[<65;101;301M");
      expect(shown()).toBe(true);
    } finally {
      await view.close();
    }
  });
});

describe("text editing", () => {
  let view: Editor;
  let frame: () => Frame;
  beforeAll(async () => {
    view = await open(null, { width: 900, height: 400, scale: 1 });
    frame = await latestFrame(view);
  });
  afterAll(() => view?.close());
  const drive = async (bytes: string) => {
    for (const event of new InputParser().feed(bytes)) await view.input(event);
  };
  const typed = (text: string) => [...text].map((c) => key(c.codePointAt(0) ?? 0)).join("");
  const texts = async () =>
    (
      JSON.parse(await view.serialize()).elements as {
        type: string;
        text: string;
        containerId: string | null;
        id: string;
        isDeleted: boolean;
      }[]
    ).filter((e) => e.type === "text" && !e.isDeleted);
  const esc = key(27);

  it("types with the text tool, IME text included, and shows the text while editing", async () => {
    expect(ink(frame(), 400, 90, 500, 130)).toBe(0);
    // t, a click, Shift+h, i, Space, then 中文 committed by an input method, which kitty
    // reports as text with key code 0.
    await drive(
      `${key(116)}${at(400, 100)}\x1b[57441;2u\x1b[104;2;72u\x1b[104;2:3u\x1b[57441;1:3u`,
    );
    await drive(`${typed("i ")}\x1b[0;;20013:25991u`);
    // Both the Latin letters and the Chinese characters are on screen before editing ends.
    expect(ink(frame(), 400, 95, 425, 130)).toBeGreaterThan(30);
    expect(ink(frame(), 435, 95, 470, 130)).toBeGreaterThan(30);
    await drive(esc);
    expect((await texts()).map((t) => t.text)).toEqual(["Hi 中文"]);
  });

  it("places the caret on a click, selects on a drag, and selects a word on a double-click", async () => {
    await drive(`${key(116)}${at(400, 300)}${typed("hello world")}`);
    const window = (view as unknown as { window: DOMWindow }).window;
    const element = window.tui?.editingText()?.element;
    if (!element) throw new Error("no text is being edited");
    const [left, right, middle] = [
      element.x + 1,
      element.x + element.width - 1,
      element.y + element.height / 2,
    ];
    // Each edit has a textarea of its own, so read the focused one.
    const selection = () => {
      const area = window.document.activeElement as HTMLTextAreaElement;
      return [area.selectionStart, area.selectionEnd];
    };
    const press = (x: number, end: "M" | "m" = "M", button = 0) =>
      `\x1b[<${button};${Math.round(x) + 1};${Math.round(middle) + 1}${end}`;
    await drive(`${hover(10, 10)}${press(left)}${press(left, "m")}`);
    expect(selection()).toEqual([0, 0]);
    await drive(
      `${hover(10, 10)}${press(left)}${press((left + right) / 2, "M", 32)}${press(right, "M", 32)}${press(right, "m")}`,
    );
    expect(selection()).toEqual([0, 11]);
    // Twice on "world": the second click of a double-click selects the word.
    const world = element.x + element.width * 0.8;
    await drive(
      `${hover(10, 10)}${press(world)}${press(world, "m")}${press(world)}${press(world, "m")}`,
    );
    expect(selection()).toEqual([6, 11]);
    expect(window.tui?.editingText()).not.toBeNull();
    await drive(esc + esc);
    // Chinese from an input method: a click between the second and third characters.
    await drive(`${key(116)}${at(400, 150)}\x1b[0;;20013:25991:23383u`);
    const chinese = window.tui?.editingText()?.element;
    if (!chinese) throw new Error("no text is being edited");
    const x = Math.round(chinese.x + (chinese.width * 2) / 3) + 1;
    const y = Math.round(chinese.y + chinese.height / 2) + 1;
    await drive(`${hover(10, 10)}\x1b[<0;${x};${y}M\x1b[<0;${x};${y}m`);
    expect(selection()).toEqual([2, 2]);
    await drive(esc);
  });

  it("edits with Backspace, the arrows, Shift to select, End, and Enter", async () => {
    const commandEnter = `\x1b[13;${process.platform === "darwin" ? 9 : 5}u`;
    await drive(`${key(116)}${at(400, 200)}${typed("abcd")}${key(127)}`);
    // Left twice, then Shift+Right selects "b", and X replaces it.
    await drive("\x1b[D\x1b[D\x1b[1;2C");
    await drive(`${typed("X")}\x1b[F${key(13)}${typed("2")}${commandEnter}`);
    expect((await texts()).map((t) => t.text)).toContain("aXc\n2");
  });

  it("types a label into a shape after a double-click", async () => {
    await drive(
      `${esc}${key(114)}\x1b[<0;601;101M\x1b[<32;701;151M\x1b[<32;801;201M\x1b[<0;801;201m`,
    );
    await drive(`${esc}${at(700, 150)}${at(700, 150)}${typed("ok")}${esc}`);
    const shapes = JSON.parse(await view.serialize()).elements as { type: string; id: string }[];
    const box = shapes.find((e) => e.type === "rectangle");
    expect((await texts()).find((t) => t.text === "ok")?.containerId).toBe(box?.id);
  });

  it("types what an input method commits on Enter, not a new line", async () => {
    // As kitty sends a Zhuyin commit: key releases while composing, then Enter with the text.
    await drive(`${key(116)}${at(600, 250)}\x1b[12555;1:3u\x1b[711;1:3u\x1b[32;1:3u`);
    await drive(`\x1b[13;1:2;20320:22909:19990:30028u\x1b[13;1:3u${esc}`);
    expect((await texts()).map((t) => t.text)).toContain("你好世界");
  });

  it("says where the caret is while editing, for kitty's input method preedit", async () => {
    await drive(`${key(116)}${at(600, 400)}${typed("Hi")}`);
    const caret = view.caret();
    // Right of the click, after "Hi", within the line's height (the view is at scale 1).
    expect(caret?.x).toBeGreaterThan(605);
    expect(caret?.x).toBeLessThan(660);
    expect(caret?.y).toBeGreaterThan(395);
    expect(caret?.y).toBeLessThan(430);
    await drive(esc);
    expect(view.caret()).toBeUndefined();
  });

  it("acts on a shortcut whose press an input method swallowed, and on no other key", async () => {
    const rectangles = async () =>
      (
        JSON.parse(await view.serialize()).elements as { type: string; isDeleted: boolean }[]
      ).filter((e) => e.type === "rectangle" && !e.isDeleted).length;
    const before = await rectangles();
    const textsBefore = (await texts()).length;
    const swipe = "\x1b[<0;601;101M\x1b[<32;651;121M\x1b[<32;701;141M\x1b[<0;701;141m";
    // While editing, the input method's r is part of composing: no letter, no tool.
    await drive(`${esc}${key(116)}${at(600, 150)}\x1b[114;1:3u${esc}`);
    expect((await texts()).length).toBe(textsBefore);
    await drive(swipe);
    expect(await rectangles()).toBe(before);
    // Nor does it pick the rectangle tool otherwise, as in a browser.
    await drive(`${esc}\x1b[114;1:3u${swipe}`);
    expect(await rectangles()).toBe(before);
    // A shortcut does act: undo, as Cmd+Z or Ctrl+Z, with only its release.
    await drive(`${esc}${key(114)}${swipe}`);
    expect(await rectangles()).toBe(before + 1);
    await drive(`${esc}\x1b[122;${command}:3u`);
    expect(await rectangles()).toBe(before);
  });

  it("types keys the US layout does not have, and Shift's capitals and symbols", async () => {
    // 中 as a key event of its own, as kitty sends a key from another layout.
    await drive(`${key(116)}${at(600, 250)}${typed("hi")}\x1b[20013u\x1b[20013;1:3u${esc}`);
    // Shift+a gives "A" and Shift+1 gives "!", which kitty reports as the key plus its text.
    await drive(`${key(116)}${at(600, 330)}\x1b[57441;2u\x1b[97;2;65u\x1b[97;2:3u`);
    await drive(`\x1b[49;2;33u\x1b[49;2:3u\x1b[57441;1:3u${typed("b")}${esc}`);
    expect((await texts()).map((t) => t.text)).toEqual(expect.arrayContaining(["hi中", "A!b"]));
  });

  it("pastes into the text being edited, and pastes a new text element otherwise", async () => {
    await drive(`${key(116)}${at(400, 300)}\x1b[200~pasted\x1b[201~${esc}`);
    expect((await texts()).map((t) => t.text)).toContain("pasted");
    await drive(`${esc}${hover(700, 330)}\x1b[200~free text\x1b[201~`);
    expect((await texts()).map((t) => t.text)).toContain("free text");
  });
});

describe("text positions under wrapping", () => {
  it("map from the textarea's value to the wrapped text", () => {
    // Excalidraw wraps "hello world" in a narrow box as "hello\nworld", replacing the space,
    // or as "hello \nworld", adding a break; a long word breaks without a space.
    expect(wrappedIndex("hello world", "hello\nworld", 7)).toBe(7);
    expect(wrappedIndex("hello world", "hello \nworld", 7)).toBe(8);
    expect(wrappedIndex("abcdef", "abc\ndef", 5)).toBe(6);
    expect(wrappedIndex("a\nb", "a\nb", 3)).toBe(3);
  });
});

describe("dark frames", () => {
  it("apply Excalidraw's dark theme filter to the drawing", async () => {
    // The box's fill, #a5d8ff, covers the middle of a 400x300 view. invert(93%)
    // hue-rotate(180deg), the filter Excalidraw's dark theme puts on its canvases, turns it
    // into about 21, 65, 99.
    const scene = readScene("tests/fixtures/one-box.excalidraw");
    const views = await Promise.all(
      (["light", "dark"] as const).map((theme) =>
        Editor.open({
          scene,
          viewport: { width: 400, height: 300, scale: 1 },
          webDir: "dist/web",
          transparent: true,
          theme,
        }),
      ),
    );
    try {
      const [light, dark] = await Promise.all(views.map(latestFrame));
      expect(pixel(light?.() as Frame, 200, 150)).toEqual([165, 216, 255, 255]);
      const filtered = pixel(dark?.() as Frame, 200, 150);
      for (const [index, value] of [21, 65, 99, 255].entries()) {
        expect(Math.abs((filtered[index] ?? 0) - value)).toBeLessThanOrEqual(2);
      }
      expect(pixel(dark?.() as Frame, 0, 0)[3]).toBe(0);
    } finally {
      await Promise.all(views.map((view) => view.close()));
    }
  });
});

describe("whole frames", () => {
  it("send each changed drawing whole, for a terminal that cannot edit part of an image", async () => {
    const view = await Editor.open({
      scene: null,
      viewport: { width: 800, height: 500, scale: 1 },
      webDir: "dist/web",
      transparent: true,
      wholeFrames: true,
    });
    try {
      const frames: Frame[] = [];
      await view.onFrame((frame) => frames.push(frame));
      for (const event of new InputParser().feed(
        "\x1b[114u\x1b[114;1:3u\x1b[<0;401;201M\x1b[<32;481;261M\x1b[<0;481;261m",
      )) {
        await view.input(event);
      }
      expect(frames.length).toBeGreaterThan(2);
      expect(frames.every((frame) => frame.rect === undefined)).toBe(true);
    } finally {
      await view.close();
    }
  });
});

describe("a frame scale", () => {
  it("draws frames at that many pixels per CSS pixel, and reads the mouse by the scale", async () => {
    const view = await Editor.open({
      scene: null,
      viewport: { width: 800, height: 500, scale: 2, frameScale: 1 },
      webDir: "dist/web",
      transparent: true,
    });
    try {
      const frames: Frame[] = [];
      await view.onFrame((frame) => frames.push(frame));
      // A rectangle from CSS 400,200 to 480,260, in terminal pixels at scale 2.
      for (const event of new InputParser().feed(
        "\x1b[114u\x1b[114;1:3u\x1b[<0;801;401M\x1b[<32;961;521M\x1b[<0;961;521m",
      )) {
        await view.input(event);
      }
      expect(frames.every((frame) => frame.width === 800 && frame.height === 500)).toBe(true);
      const [box] = JSON.parse(await view.serialize()).elements;
      expect([box.x, box.y, box.width, box.height]).toEqual([400, 200, 80, 60]);
    } finally {
      await view.close();
    }
  });
});

describe("a frame rate cap", () => {
  it("draws a change after a pause at once, at most that many a second, and the last move", async () => {
    const capped = await Editor.open({
      scene: null,
      viewport: { width: 800, height: 500, scale: 1 },
      webDir: "dist/web",
      transparent: true,
      maxFps: 20,
    });
    try {
      let frames = 0;
      await capped.onFrame((frame) => {
        if (frame.layer === "scene") frames++;
      });
      const input = async (bytes: string) => {
        for (const event of new InputParser().feed(bytes)) await capped.input(event);
      };
      await input("\x1b[114u\x1b[114;1:3u\x1b[<0;401;201M");
      await new Promise((resolve) => setTimeout(resolve, 100));
      frames = 0;
      const started = performance.now();
      await input("\x1b[<32;405;203M");
      expect(frames).toBe(1);
      for (let i = 2; i <= 40; i++) await input(`\x1b[<32;${401 + i * 4};${201 + i * 2}M`);
      await input("\x1b[<0;561;281m");
      await new Promise((resolve) => setTimeout(resolve, 200));
      const seconds = (performance.now() - started) / 1000;
      expect(frames).toBeGreaterThan(0);
      expect(frames).toBeLessThanOrEqual(Math.ceil(seconds * 20) + 1);
      const [box] = JSON.parse(await capped.serialize()).elements;
      expect([box.width, box.height]).toEqual([160, 80]);
    } finally {
      await capped.close();
    }
  });
});

describe("the caret", () => {
  it("sits at the end of the typed text, not inside it", async () => {
    const scale = 2;
    const fresh = await Editor.open({
      scene: null,
      viewport: { width: 800, height: 500, scale },
      webDir: "dist/web",
      transparent: true,
    });
    try {
      const screen = await latestFrame(fresh);
      const shot = screen;
      const type = async (bytes: string) => {
        for (const event of new InputParser().feed(bytes)) await fresh.input(event);
        await new Promise((resolve) => setTimeout(resolve, 150));
      };
      await type("\x1b[114u\x1b[114;1:3u\x1b[<0;601;501M\x1b[<32;1201;701M\x1b[<0;1201;701m");
      await type(
        "\x1b[27u\x1b[27;1:3u\x1b[<0;901;601M\x1b[<0;901;601m\x1b[<0;901;601M\x1b[<0;901;601m",
      );
      await type([..."test"].map((c) => `\x1b[${c.codePointAt(0)}u`).join(""));
      const { data: editing, width } = shot();
      await type("\x1b[27u\x1b[27;1:3u");
      const { data: finished } = shot();
      // Pixels that change when editing ends are the caret; the rest is the label's text.
      const caret: number[] = [];
      const ink: number[] = [];
      for (let y = 560; y < 640; y++) {
        for (let x = 700; x < 1100; x++) {
          const at = (y * width + x) * 4;
          if (editing[at + 3] !== finished[at + 3]) caret.push(x);
          if ((finished[at + 3] ?? 0) > 128) ink.push(x);
        }
      }
      const caretX = caret.reduce((sum, x) => sum + x, 0) / caret.length;
      const offset = (caretX - Math.max(...ink)) / scale;
      expect(offset).toBeGreaterThan(-0.5);
      expect(offset).toBeLessThan(3);
    } finally {
      await fresh.close();
    }
  });
});

describe("a mouse that reports cells", () => {
  it("catches the resize edges and handles within half a cell, and draws the same", async () => {
    const scene = readScene("tests/fixtures/one-box.excalidraw");
    const cell = 23;
    const cases: Record<string, [number, number]> = {
      "inside the right edge": [674, 500],
      "outside the right edge": [690, 500],
      "inside the bottom edge": [600, 534],
      "outside the bottom edge": [600, 551],
      "past the bottom right handle": [690, 548],
      "past the top right handle": [691, 448],
      "farther out": [700, 500],
      middle: [640, 500],
    };
    const shapes: Record<string, string>[] = [];
    const drawn: Buffer[] = [];
    for (const mouseCellSize of [undefined, cell]) {
      const view = await Editor.open({
        scene,
        viewport: { width: 1200, height: 1000, scale: 1, mouseCellSize },
        webDir: "dist/web",
        transparent: true,
      });
      const frame = await latestFrame(view);
      const drive = async (bytes: string) => {
        for (const event of new InputParser().feed(bytes)) await view.input(event);
      };
      await drive(`${key(27)}${at(600, 500)}`);
      drawn.push(frame().data);
      const seen: Record<string, string> = {};
      for (const [name, [x, y]] of Object.entries(cases)) {
        await drive(hover(x, y));
        seen[name] = view.pointerShape();
      }
      shapes.push(seen);
      view.close();
    }
    expect(shapes).toEqual([
      {
        "inside the right edge": "move",
        "outside the right edge": "default",
        "inside the bottom edge": "move",
        "outside the bottom edge": "default",
        "past the bottom right handle": "default",
        "past the top right handle": "default",
        "farther out": "default",
        middle: "move",
      },
      {
        "inside the right edge": "ew-resize",
        "outside the right edge": "ew-resize",
        "inside the bottom edge": "ns-resize",
        "outside the bottom edge": "ns-resize",
        "past the bottom right handle": "nwse-resize",
        "past the top right handle": "nesw-resize",
        "farther out": "default",
        middle: "move",
      },
    ]);
    expect(drawn[1]).toEqual(drawn[0]);
  });

  it("leaves a cell to drag a short text just typed", async () => {
    const view = await open(null, { width: 1200, height: 1000, scale: 1, mouseCellSize: 20 });
    const parser = new InputParser();
    parser.cell = { width: 9, height: 20 };
    const drive = async (bytes: string) => {
      for (const event of parser.feed(bytes)) await view.input(event);
    };
    const press = (column: number, row: number) =>
      `\x1b[<0;${column};${row}M\x1b[<0;${column};${row}m`;
    await drive(`${key(116)}${press(51, 21)}`);
    await view.input({ kind: "text", text: "hello", paste: false });
    await drive(key(27));
    const [typed] = JSON.parse(await view.serialize()).elements as Shape[];
    // The text's top sits on the clicked cell's center, so the cell below holds its lower half.
    await drive(`\x1b[<0;53;22M\x1b[<32;58;22M\x1b[<0;58;22m`);
    const [moved] = JSON.parse(await view.serialize()).elements as Shape[];
    expect(moved?.x).toBe((typed?.x ?? 0) + 45);
    view.close();
  });

  it("takes a new cell size on resize", async () => {
    const viewport = { width: 1200, height: 1000, scale: 1 };
    const view = await open(readScene("tests/fixtures/one-box.excalidraw"), viewport);
    const drive = async (bytes: string) => {
      for (const event of new InputParser().feed(bytes)) await view.input(event);
    };
    await drive(`${key(27)}${at(600, 500)}${hover(690, 500)}`);
    const before = view.pointerShape();
    await view.resize({ ...viewport, mouseCellSize: 23 });
    await drive(hover(691, 500));
    expect([before, view.pointerShape()]).toEqual(["default", "ew-resize"]);
    view.close();
  });
});

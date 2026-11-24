import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DOMWindow } from "jsdom";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Frame } from "../src/editor.ts";
import { decodeMods, InputParser } from "../src/input.ts";
import { domCode, domKey, keyMods, NativeEditor, wrappedIndex } from "../src/native.ts";
import { readScene, type Scene, writeScene } from "../src/scene.ts";
import { routeEvent } from "../src/toolbar.ts";

// Drives Excalidraw in jsdom with the bytes kitty would send, as tests/editor.test.ts does
// for Chrome. Needs `npm run build` first; scripts/check.sh does that.
let editor: NativeEditor;
// Excalidraw takes Cmd on macOS and Ctrl elsewhere, as in a browser on this machine.
const command = process.platform === "darwin" ? 9 : 5;

const open = (scene: Scene | null, viewport = { width: 1000, height: 700, scale: 1 }) =>
  NativeEditor.open({ scene, viewport, webDir: "dist/web", transparent: true });

beforeAll(async () => {
  editor = await open(readScene("tests/fixtures/one-box.excalidraw"));
});
afterAll(() => editor?.close());

async function send(bytes: string) {
  for (const event of new InputParser().feed(bytes)) await editor.input(event);
}

type Element = { type: string; x: number; y: number; width: number; height: number };
const elements = async (): Promise<Element[]> =>
  (JSON.parse(await editor.serialize()).elements as (Element & { isDeleted: boolean })[]).filter(
    (e) => !e.isDeleted,
  );

describe("native editor", () => {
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
      await send("\x1b[114u\x1b[114;1:3u\x1b[<0;101;501M\x1b[<32;151;551M\x1b[<32;201;601M");
      await send("\x1b[<0;201;601m");
      return (await elements()).at(-1);
    };
    const first = await draw();
    await send("\x1b[<65;101;501M\x1b[<65;101;501M");
    const panned = await draw();
    expect((panned?.y ?? 0) - (first?.y ?? 0)).toBe(120);
    await send("\x1b[<80;101;501M\x1b[<80;101;501M");
    const zoomed = await draw();
    expect(zoomed?.width).toBeLessThan(100);
  });

  it("deletes the selected shape", async () => {
    const count = (await elements()).length;
    await send("\x1b[3~\x1b[3;1:3~");
    expect(await elements()).toHaveLength(count - 1);
  });

  it("picks a tool from a click on the toolbar row", async () => {
    // A press on the first row at column 16, inside " R rectangle ", with 10x20 cells.
    const cell = { width: 10, height: 20 };
    for (const event of new InputParser().feed("\x1b[<0;151;11M\x1b[<0;151;11m")) {
      const routed = routeEvent(event, cell);
      if ("tool" in routed && routed.tool) await editor.tools.select(routed.tool);
    }
    expect(await editor.tools.active()).toBe("rectangle");
    await send("\x1b[27u\x1b[27;1:3u\x1b[118u\x1b[118;1:3u");
    expect(await editor.tools.active()).toBe("selection");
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
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(requests).toBe(0);
    } finally {
      server.close();
    }
  });
});

describe("native shapes and gestures", () => {
  let view: NativeEditor;
  beforeAll(async () => {
    view = await open(null);
  });
  afterAll(() => view?.close());
  const drive = async (bytes: string) => {
    for (const event of new InputParser().feed(bytes)) await view.input(event);
  };
  const shapes = async () =>
    (JSON.parse(await view.serialize()).elements as (Element & { isDeleted: boolean })[])
      .filter((e) => !e.isDeleted)
      .map((e) => `${e.type} ${Math.round(e.x)},${Math.round(e.y)} ${e.width}x${e.height}`);
  const key = (code: number) => `\x1b[${code}u\x1b[${code};1:3u`;
  const esc = key(27);
  const drag = (x0: number, y0: number, x1: number, y1: number) =>
    `\x1b[<0;${x0 + 1};${y0 + 1}M\x1b[<32;${(x0 + x1) / 2 + 1};${(y0 + y1) / 2 + 1}M` +
    `\x1b[<32;${x1 + 1};${y1 + 1}M\x1b[<0;${x1 + 1};${y1 + 1}m`;

  it("draws diamonds, ellipses, arrows, and lines", async () => {
    // d, o, a, l
    for (const [index, code] of [100, 111, 97, 108].entries()) {
      await drive(key(code) + drag(100 + 150 * index, 100, 180 + 150 * index, 180) + esc);
    }
    expect(await shapes()).toEqual([
      "diamond 100,100 80x80",
      "ellipse 250,100 80x80",
      "arrow 400,100 80x80",
      "line 550,100 80x80",
    ]);
  });

  it("resizes a shape from its corner handle", async () => {
    await drive(esc + key(114) + drag(100, 300, 300, 400));
    await drive(drag(304, 404, 344, 444));
    expect((await shapes()).at(-1)).toBe("rectangle 100,300 240x140");
  });

  it("pans with Space held and with the hand tool", async () => {
    await drive(`${esc}\x1b[32u${drag(600, 500, 650, 560)}\x1b[32;1:3u`);
    await drive(key(114) + drag(100, 300, 300, 400));
    expect((await shapes()).at(-1)).toBe("rectangle 50,240 200x100");
    await drive(esc + key(104) + drag(600, 500, 620, 530) + key(118));
    await drive(key(114) + drag(100, 300, 300, 400));
    expect((await shapes()).at(-1)).toBe("rectangle 30,210 200x100");
  });

  it("erases the shapes the eraser crosses", async () => {
    // The view moved by 70, 90, so the diamond and ellipse now sit on screen row 210..290.
    const moves = Array.from({ length: 40 }, (_, i) => `\x1b[<32;${1 + i * 10};231M`).join("");
    await drive(`${esc}${key(101)}\x1b[<0;1;231M${moves}\x1b[<0;401;231m`);
    expect((await shapes()).filter((s) => /^(diamond|ellipse)/.test(s))).toEqual([]);
    expect(await shapes()).toHaveLength(5);
  });
});

describe("native frames", () => {
  it("are raw RGBA at the terminal's pixel size, with no background", async () => {
    const retina = await open(null, { width: 400, height: 300, scale: 2 });
    try {
      const frame = await new Promise<Frame>((resolve) => retina.onFrame(resolve));
      expect(frame).toMatchObject({ format: "rgba", width: 800, height: 600 });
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
      // Hovering draws nothing, and a click on empty paper redraws the same picture.
      await send("\x1b[<35;11;11M\x1b[<0;501;301M\x1b[<0;501;301m");
      expect(count).toBe(sent);
      await send("\x1b[114u\x1b[114;1:3u\x1b[<0;301;101M\x1b[<32;351;151M");
      expect(count).toBeGreaterThan(sent);
    } finally {
      await view.close();
    }
  });

  it("follow a resize", async () => {
    const view = await open(null, { width: 400, height: 300, scale: 1 });
    try {
      const sizes: number[][] = [];
      await view.onFrame((frame) => {
        if (frame.format === "rgba") sizes.push([frame.width, frame.height]);
      });
      await view.resize({ width: 500, height: 200, scale: 2 });
      expect(sizes.at(-1)).toEqual([1000, 400]);
    } finally {
      await view.close();
    }
  });
});

describe("saving from the native editor", () => {
  it("writes the drawing's own background, not the terminal view's", async () => {
    const scene = readScene("tests/fixtures/one-box.excalidraw");
    scene.appState = { viewBackgroundColor: "#ffc9c9" };
    const view = await open(scene);
    try {
      const path = join(mkdtempSync(join(tmpdir(), "native-")), "d.excalidraw");
      writeScene(path, await view.serialize());
      const saved = readScene(path);
      expect(saved.appState?.viewBackgroundColor).toBe("#ffc9c9");
      expect(saved.elements).toHaveLength(1);
    } finally {
      await view.close();
    }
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
  if (frame.format !== "rgba") throw new Error("expected a raw frame");
  const at = (y * frame.width + x) * 4;
  return [...frame.data.subarray(at, at + 4)];
};
// Pixels with any ink in the rectangle from x0, y0 to x1, y1.
const ink = (frame: Frame, x0: number, y0: number, x1: number, y1: number) => {
  let count = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (pixel(frame, x, y)[3]) count++;
  return count;
};
const latestFrame = async (view: NativeEditor) => {
  const frames: Frame[] = [];
  await view.onFrame((frame) => frames.push(frame));
  return () => {
    const frame = frames.at(-1);
    if (!frame) throw new Error("no frame yet");
    return frame;
  };
};

describe("freehand drawing", () => {
  it("shows the stroke while drawing and saves it", async () => {
    const view = await open(null, { width: 400, height: 300, scale: 1 });
    try {
      const frame = await latestFrame(view);
      const drive = async (bytes: string) => {
        for (const event of new InputParser().feed(bytes)) await view.input(event);
      };
      expect(ink(frame(), 100, 100, 300, 200)).toBe(0);
      // p, then a press and moves along a diagonal from 100,100 to 300,200.
      const moves = Array.from({ length: 20 }, (_, i) => {
        const step = i + 1;
        return `\x1b[<32;${101 + step * 10};${101 + step * 5}M`;
      }).join("");
      await drive(`\x1b[112u\x1b[112;1:3u\x1b[<0;101;101M${moves}`);
      // The stroke is on screen before the button comes up.
      expect(ink(frame(), 190, 140, 210, 160)).toBeGreaterThan(20);
      await drive("\x1b[<0;301;201m");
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

describe("text editing", () => {
  let view: NativeEditor;
  let frame: () => Frame;
  beforeAll(async () => {
    view = await open(null, { width: 600, height: 400, scale: 1 });
    frame = await latestFrame(view);
  });
  afterAll(() => view?.close());
  const drive = async (bytes: string) => {
    for (const event of new InputParser().feed(bytes)) await view.input(event);
  };
  const key = (code: number) => `\x1b[${code}u\x1b[${code};1:3u`;
  const typed = (text: string) => [...text].map((c) => key(c.codePointAt(0) ?? 0)).join("");
  const click = (x: number, y: number) => `\x1b[<0;${x + 1};${y + 1}M\x1b[<0;${x + 1};${y + 1}m`;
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
    expect(ink(frame(), 100, 90, 200, 130)).toBe(0);
    // t, a click, Shift+h, i, Space, then 中文 committed by an input method.
    await drive(
      `${key(116)}${click(100, 100)}\x1b[57441;2u\x1b[104;2;72u\x1b[104;2:3u\x1b[57441;1:3u`,
    );
    await drive(`${typed("i ")}中文`);
    // Both the Latin letters and the Chinese characters are on screen before editing ends.
    expect(ink(frame(), 100, 95, 125, 130)).toBeGreaterThan(30);
    expect(ink(frame(), 135, 95, 170, 130)).toBeGreaterThan(30);
    await drive(esc);
    expect((await texts()).map((t) => t.text)).toEqual(["Hi 中文"]);
  });

  it("edits with Backspace, the arrows, Shift to select, End, and Enter", async () => {
    const commandEnter = `\x1b[13;${process.platform === "darwin" ? 9 : 5}u`;
    await drive(`${key(116)}${click(100, 200)}${typed("abcd")}${key(127)}`);
    // Left twice, then Shift+Right selects "b", and X replaces it.
    await drive("\x1b[D\x1b[D\x1b[1;2C");
    await drive(`${typed("X")}\x1b[F${key(13)}${typed("2")}${commandEnter}`);
    expect((await texts()).map((t) => t.text)).toContain("aXc\n2");
  });

  it("types a label into a shape after a double-click", async () => {
    await drive(
      `${esc}${key(114)}\x1b[<0;301;101M\x1b[<32;401;151M\x1b[<32;501;201M\x1b[<0;501;201m`,
    );
    await drive(`${esc}${click(400, 150)}${click(400, 150)}${typed("ok")}${esc}`);
    const shapes = JSON.parse(await view.serialize()).elements as { type: string; id: string }[];
    const box = shapes.find((e) => e.type === "rectangle");
    expect((await texts()).find((t) => t.text === "ok")?.containerId).toBe(box?.id);
  });

  it("pastes into the text being edited, and pastes a new text element otherwise", async () => {
    await drive(`${key(116)}${click(100, 300)}\x1b[200~pasted\x1b[201~${esc}`);
    expect((await texts()).map((t) => t.text)).toContain("pasted");
    await drive(`${esc}\x1b[<35;401;331M\x1b[200~free text\x1b[201~`);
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
        NativeEditor.open({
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

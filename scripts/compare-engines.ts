// Compare what the native editor draws with what Chrome draws, pixel by pixel, for the same
// drawings and the same clicks. A drawing case compares the canvas area; a control case
// compares each control both engines draw, wherever each engine puts it. For each row it
// writes Chrome's crop, the native crop, and a diff side by side to .scratch/compare/, and
// prints the share of pixels that differ by more than TOLERANCE in any channel, and the share
// of those that are not on an edge in either picture.
//   npm run build && node scripts/compare-engines.ts [part of a case name]
import { mkdirSync, writeFileSync } from "node:fs";
import { type Canvas, createCanvas, ImageData, loadImage } from "@napi-rs/canvas";
import { ChromeEditor, type Viewport } from "../src/editor.ts";
import { InputParser } from "../src/input.ts";
import { NativeEditor } from "../src/native.ts";
import { readScene } from "../src/scene.ts";
import { Screen } from "../tests/screen.ts";

const VIEW: Viewport = { width: 1200, height: 800, scale: 2 };
// Right of the properties panel, under the toolbar's hint, above the zoom buttons, in CSS
// pixels. The fixtures are smaller than this, and Excalidraw centers them in the view.
const CANVAS = { x: 240, y: 100, width: 944, height: 636 };
const TOLERANCE = 8;
const OUT = ".scratch/compare";

type Rect = { x: number; y: number; width: number; height: number };
// A control found by selector in both engines: the element itself, the tool button around a
// toolbar input, or the island around a popover's content. height cuts it to its top part.
type Region = { name: string; selector: string; pick?: "tool" | "island"; height?: number };
type Case = {
  name: string;
  scene: string;
  theme: "light" | "dark";
  // Steps of terminal bytes, at scale 2, sent to both editors.
  steps: string[];
  regions: Region[] | "canvas";
};

const at = (x: number, y: number, button = 0) =>
  `\x1b[<${button};${x * 2 + 1};${y * 2 + 1}M\x1b[<${button};${x * 2 + 1};${y * 2 + 1}m`;
const key = (code: number) => `\x1b[${code}u\x1b[${code};1:3u`;
const BOX = "tests/fixtures/one-box.excalidraw";
const TOOLS = ["lock", "hand", "selection", "rectangle", "diamond", "ellipse", "arrow", "line"]
  .concat(["freedraw", "text", "eraser"])
  .map(
    (tool): Region => ({
      name: "toolbar buttons",
      selector: `[data-testid="toolbar-${tool}"]`,
      pick: "tool",
    }),
  );

const CASES: Case[] = [];
for (const theme of ["light", "dark"] as const) {
  for (const fixture of ["shapes", "arrows", "text", "freedraw"]) {
    const scene = `tests/fixtures/compare/${fixture}.excalidraw`;
    CASES.push({ name: `${fixture}-${theme}`, scene, theme, steps: [], regions: "canvas" });
  }
  CASES.push(
    // A click on the box, centered in the view, shows the properties panel.
    {
      name: `controls-${theme}`,
      scene: BOX,
      theme,
      steps: [at(590, 390)],
      regions: [
        ...TOOLS,
        { name: "properties panel", selector: ".App-menu__left" },
        { name: "zoom buttons", selector: ".zoom-actions" },
        { name: "undo buttons", selector: ".undo-redo-buttons" },
      ],
    },
    {
      // The menu's first rows, above the items the native menu leaves out.
      name: `menu-${theme}`,
      scene: BOX,
      theme,
      steps: [at(590, 390, 2)],
      regions: [{ name: "context menu", selector: ".context-menu", height: 130 }],
    },
    {
      name: `colors-${theme}`,
      scene: BOX,
      theme,
      steps: [at(590, 390), at(191, 124)],
      regions: [{ name: "color picker", selector: ".color-picker-content", pick: "island" }],
    },
    {
      name: `arrowheads-${theme}`,
      scene: BOX,
      theme,
      steps: [
        key(97),
        `\x1b[<0;801;201M\x1b[<32;1001;301M\x1b[<32;1201;401M\x1b[<0;1201;401m`,
        at(84, 476),
      ],
      regions: [{ name: "arrowhead picker", selector: ".picker" }],
    },
  );
}

type Pictures = { chrome: Canvas; native: Canvas; pairs: [string, Rect, Rect][] };

async function pictures(test: Case): Promise<Pictures> {
  const pairs: [string, Rect, Rect][] = [];
  const chromeRects: Rect[] = [];
  const options = {
    scene: readScene(test.scene),
    viewport: VIEW,
    webDir: "dist/web",
    transparent: true,
    theme: test.theme,
  };
  const background = test.theme === "dark" ? "#121212" : "#ffffff";
  const chrome = await ChromeEditor.open(options);
  let chromePicture: Canvas;
  try {
    const page = (chrome as unknown as { page: import("playwright-core").Page }).page;
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(500);
    for (const step of test.steps) {
      for (const event of new InputParser().feed(step)) await chrome.input(event);
      await page.waitForTimeout(400);
    }
    chromePicture = onBackground(await loadImage(await chrome.screenshot()), background);
    for (const region of test.regions === "canvas" ? [] : test.regions) {
      const rect = await page.evaluate(
        ([selector, pick]) => {
          let element = document.querySelectorAll(selector ?? "")[0];
          if (pick === "tool")
            element = element?.closest("label")?.querySelector(".ToolIcon__icon") ?? element;
          if (pick === "island") element = element?.closest(".Island") ?? element;
          const r = element?.getBoundingClientRect();
          return r && { x: r.x, y: r.y, width: r.width, height: r.height };
        },
        [region.selector, region.pick],
      );
      if (!rect) throw new Error(`Chrome shows no ${region.selector} in ${test.name}`);
      chromeRects.push(rect);
    }
  } finally {
    await chrome.close();
  }
  const native = await NativeEditor.open(options);
  try {
    // The drawing and the controls arrive as separate images and partial updates; compose
    // them as kitty does.
    const screen = new Screen();
    await native.onFrame((frame) => screen.apply(frame));
    for (const step of test.steps) {
      for (const event of new InputParser().feed(step)) await native.input(event);
    }
    const frame = screen.frame();
    const { window, overlay } = native as unknown as {
      window: import("jsdom").DOMWindow;
      overlay: { boxOf(element: Element): Rect | undefined };
    };
    for (const [index, region] of (test.regions === "canvas" ? [] : test.regions).entries()) {
      const element = window.document.querySelector(region.selector);
      const target = region.pick === "tool" ? element?.closest("label") : element;
      const box = target ? overlay.boxOf(target) : undefined;
      const chromeRect = chromeRects[index];
      if (!box || !chromeRect) throw new Error(`the native editor shows no ${region.selector}`);
      const height = (rect: Rect) => ({
        ...rect,
        height: Math.min(rect.height, region.height ?? rect.height),
      });
      pairs.push([region.name, height(chromeRect), height(box)]);
    }
    if (test.regions === "canvas") pairs.push(["canvas area", CANVAS, CANVAS]);
    if (frame.format !== "rgba") throw new Error("the native editor sent no frame");
    const raw = createCanvas(frame.width, frame.height);
    const pixels = new Uint8ClampedArray(
      frame.data.buffer,
      frame.data.byteOffset,
      frame.data.length,
    );
    raw.getContext("2d").putImageData(new ImageData(pixels, frame.width, frame.height), 0, 0);
    return { chrome: chromePicture, native: onBackground(raw, background), pairs };
  } finally {
    await native.close();
  }
}

function onBackground(image: { width: number; height: number }, color: string): Canvas {
  const canvas = createCanvas(image.width, image.height);
  const context = canvas.getContext("2d");
  context.fillStyle = color;
  context.fillRect(0, 0, image.width, image.height);
  context.drawImage(image as Canvas, 0, 0);
  return canvas;
}

type Result = { share: number; offEdge: number; diff: Canvas };

// The share of pixels in the region that differ by more than TOLERANCE in a channel, and the
// share of those that are not on an edge in either picture, where anti-aliasing cannot explain
// them.
function compare(
  a: Canvas,
  b: Canvas,
  region: { x: number; y: number; width: number; height: number },
): Result {
  const { x, y, width, height } = region;
  const first = a.getContext("2d").getImageData(x, y, width, height).data;
  const second = b.getContext("2d").getImageData(x, y, width, height).data;
  const diff = createCanvas(width, height);
  const out = diff.getContext("2d").createImageData(width, height);
  const luma = (data: Uint8ClampedArray, at: number) =>
    0.299 * (data[at] ?? 0) + 0.587 * (data[at + 1] ?? 0) + 0.114 * (data[at + 2] ?? 0);
  // An edge: some channel spans more than 16 levels within two pixels.
  const edge = (data: Uint8ClampedArray, px: number, py: number) => {
    for (let channel = 0; channel < 3; channel++) {
      let low = 255;
      let high = 0;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const nx = Math.min(width - 1, Math.max(0, px + dx));
          const ny = Math.min(height - 1, Math.max(0, py + dy));
          const value = data[(ny * width + nx) * 4 + channel] ?? 0;
          low = Math.min(low, value);
          high = Math.max(high, value);
        }
      }
      if (high - low > 16) return true;
    }
    return false;
  };
  let differing = 0;
  let offEdge = 0;
  for (let py = 0; py < height; py++) {
    for (let px = 0; px < width; px++) {
      const at = (py * width + px) * 4;
      const delta = Math.max(
        Math.abs((first[at] ?? 0) - (second[at] ?? 0)),
        Math.abs((first[at + 1] ?? 0) - (second[at + 1] ?? 0)),
        Math.abs((first[at + 2] ?? 0) - (second[at + 2] ?? 0)),
      );
      const gray = 255 - Math.round((255 - luma(first, at)) / 4);
      out.data.set([gray, gray, gray, 255], at);
      if (delta <= TOLERANCE) continue;
      differing++;
      const onEdge = edge(first, px, py) || edge(second, px, py);
      if (!onEdge) offEdge++;
      out.data.set(onEdge ? [255, 140, 0, 255] : [255, 0, 0, 255], at);
    }
  }
  diff.getContext("2d").putImageData(out, 0, 0);
  const total = width * height;
  return { share: differing / total, offEdge: offEdge / total, diff };
}

function sideBySide(
  pictures: Canvas[],
  region: { x: number; y: number; width: number; height: number },
): Canvas {
  const canvas = createCanvas(region.width * pictures.length, region.height);
  const context = canvas.getContext("2d");
  for (const [index, picture] of pictures.entries()) {
    context.drawImage(
      picture,
      region.x,
      region.y,
      region.width,
      region.height,
      index * region.width,
      0,
      region.width,
      region.height,
    );
  }
  return canvas;
}

// The pixels of rect, in CSS pixels, from a picture at VIEW.scale, as a canvas of its own.
function cut(picture: Canvas, rect: Rect, width: number, height: number): Canvas {
  const s = VIEW.scale;
  const canvas = createCanvas(width, height);
  canvas
    .getContext("2d")
    .drawImage(
      picture,
      Math.round(rect.x * s),
      Math.round(rect.y * s),
      width,
      height,
      0,
      0,
      width,
      height,
    );
  return canvas;
}

mkdirSync(OUT, { recursive: true });
const filter = process.argv[2] ?? "";
const percent = (share: number) => `${(share * 100).toFixed(3)}%`;
console.log(`case             row                differ (> ${TOLERANCE}/255)  off edges`);
for (const test of CASES.filter((candidate) => candidate.name.includes(filter))) {
  const { chrome, native, pairs } = await pictures(test);
  const rows = new Map<
    string,
    { total: number; differing: number; offEdge: number; images: Canvas[] }
  >();
  for (const [name, chromeRect, nativeRect] of pairs) {
    const width = Math.round(Math.min(chromeRect.width, nativeRect.width) * VIEW.scale);
    const height = Math.round(Math.min(chromeRect.height, nativeRect.height) * VIEW.scale);
    const [a, b] = [cut(chrome, chromeRect, width, height), cut(native, nativeRect, width, height)];
    const result = compare(a, b, { x: 0, y: 0, width, height });
    const row = rows.get(name) ?? { total: 0, differing: 0, offEdge: 0, images: [] };
    row.total += width * height;
    row.differing += result.share * width * height;
    row.offEdge += result.offEdge * width * height;
    row.images.push(sideBySide([a, b, result.diff], { x: 0, y: 0, width, height }));
    rows.set(name, row);
  }
  for (const [name, row] of rows) {
    const file = `${OUT}/${test.name}-${name.replaceAll(" ", "-")}.png`;
    const width = Math.max(...row.images.map((image) => image.width));
    const height = row.images.reduce((sum, image) => sum + image.height, 0);
    const sheet = createCanvas(width, height);
    let y = 0;
    for (const image of row.images) {
      sheet.getContext("2d").drawImage(image, 0, y);
      y += image.height;
    }
    writeFileSync(file, sheet.toBuffer("image/png"));
    const shares = `${percent(row.differing / row.total).padStart(18)}${percent(row.offEdge / row.total).padStart(11)}`;
    console.log(`${test.name.padEnd(17)}${name.padEnd(19)}${shares}  ${file}`);
  }
}

// Compare what the native editor draws with what Chrome draws, pixel by pixel, for the same
// drawings and the same clicks. For each case it writes the Chrome picture, the native picture,
// a diff, and the three side by side to .scratch/compare/, and prints the share of pixels that
// differ by more than TOLERANCE in any channel, over the canvas area or the whole view.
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

type Case = {
  name: string;
  scene: string;
  theme: "light" | "dark";
  // Steps of terminal bytes, at scale 2, sent to both editors.
  steps: string[];
  region: "canvas" | "view";
};

const at = (x: number, y: number, button = 0) =>
  `\x1b[<${button};${x * 2 + 1};${y * 2 + 1}M\x1b[<${button};${x * 2 + 1};${y * 2 + 1}m`;
const key = (code: number) => `\x1b[${code}u\x1b[${code};1:3u`;
const BOX = "tests/fixtures/one-box.excalidraw";

const CASES: Case[] = [];
for (const theme of ["light", "dark"] as const) {
  for (const fixture of ["shapes", "arrows", "text", "freedraw"]) {
    const scene = `tests/fixtures/compare/${fixture}.excalidraw`;
    CASES.push({ name: `${fixture}-${theme}`, scene, theme, steps: [], region: "canvas" });
  }
  CASES.push(
    { name: `ui-idle-${theme}`, scene: BOX, theme, steps: [], region: "view" },
    // A click on the box, centered in the view, shows the properties panel.
    { name: `ui-panel-${theme}`, scene: BOX, theme, steps: [at(590, 390)], region: "view" },
    { name: `ui-menu-${theme}`, scene: BOX, theme, steps: [at(590, 390, 2)], region: "view" },
    {
      name: `ui-colors-${theme}`,
      scene: BOX,
      theme,
      steps: [at(590, 390), at(191, 124)],
      region: "view",
    },
    {
      name: `ui-arrowheads-${theme}`,
      scene: BOX,
      theme,
      steps: [
        key(97),
        `\x1b[<0;801;201M\x1b[<32;1001;301M\x1b[<32;1201;401M\x1b[<0;1201;401m`,
        at(84, 476),
      ],
      region: "view",
    },
  );
}

async function pictures(test: Case): Promise<[Canvas, Canvas]> {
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
    if (frame.format !== "rgba") throw new Error("the native editor sent no frame");
    const raw = createCanvas(frame.width, frame.height);
    const pixels = new Uint8ClampedArray(
      frame.data.buffer,
      frame.data.byteOffset,
      frame.data.length,
    );
    raw.getContext("2d").putImageData(new ImageData(pixels, frame.width, frame.height), 0, 0);
    return [chromePicture, onBackground(raw, background)];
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

mkdirSync(OUT, { recursive: true });
const filter = process.argv[2] ?? "";
const percent = (share: number) => `${(share * 100).toFixed(3)}%`;
console.log(`case                  region  differ (> ${TOLERANCE}/255)  off edges`);
for (const test of CASES.filter((candidate) => candidate.name.includes(filter))) {
  const [chrome, native] = await pictures(test);
  const s = VIEW.scale;
  const region =
    test.region === "canvas"
      ? { x: CANVAS.x * s, y: CANVAS.y * s, width: CANVAS.width * s, height: CANVAS.height * s }
      : { x: 0, y: 0, width: chrome.width, height: chrome.height };
  const result = compare(chrome, native, region);
  const whole = { x: 0, y: 0, width: region.width, height: region.height };
  writeFileSync(
    `${OUT}/${test.name}-chrome.png`,
    sideBySide([chrome], region).toBuffer("image/png"),
  );
  writeFileSync(
    `${OUT}/${test.name}-native.png`,
    sideBySide([native], region).toBuffer("image/png"),
  );
  writeFileSync(`${OUT}/${test.name}-diff.png`, result.diff.toBuffer("image/png"));
  const triple = sideBySide(
    [sideBySide([chrome], region), sideBySide([native], region), result.diff],
    whole,
  );
  writeFileSync(`${OUT}/${test.name}-sbs.png`, triple.toBuffer("image/png"));
  console.log(
    `${test.name.padEnd(22)}${test.region.padEnd(8)}${percent(result.share).padStart(18)}${percent(result.offEdge).padStart(11)}`,
  );
}

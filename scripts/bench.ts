// The first frame, a drag's latency and frame rate, CPU, and memory, for a retina kitty window
// of 133x40 cells. Run `npm run build` first, then `node scripts/bench.ts` or
// `bun scripts/bench.ts`, with `--max-fps N` to cap the frame rate as the CLI does. Writing frames to kitty is left out. Mouse positions are that
// window's pixels, twice the CSS pixels, and stay clear of the properties panel.
import { cpus } from "node:os";
import { parseArgs } from "node:util";
import { Editor } from "../src/editor.ts";
import { type InputEvent, InputParser, takeNext } from "../src/input.ts";
import { readScene } from "../src/scene.ts";

const viewport = { width: 1197, height: 780, scale: 2 };
const maxFps =
  Number(parseArgs({ options: { "max-fps": { type: "string" } } }).values["max-fps"]) || undefined;
const RATE = 120;
const events = (bytes: string) => new InputParser().feed(bytes);
const at = (button: number, x: number, y: number, end: "M" | "m" = "M") =>
  events(`\x1b[<${button};${x + 1};${y + 1}${end}`);
const MB = 1048576;

let phase = "open";
const memory: Record<string, { peak: number; last: number; sum: number; count: number }> = {};
const sample = () => {
  const rss = process.memoryUsage().rss / MB;
  const entry = memory[phase] ?? { peak: 0, last: 0, sum: 0, count: 0 };
  memory[phase] = entry;
  entry.peak = Math.max(entry.peak, rss);
  entry.last = rss;
  entry.sum += rss;
  entry.count++;
};
const sampler = setInterval(sample, 10);

const started = performance.now();
const editor = await Editor.open({
  scene: readScene("tests/fixtures/one-box.excalidraw"),
  viewport,
  webDir: "dist/web",
  transparent: true,
  theme: "dark",
  maxFps,
});
let frames = 0;
let onScene = () => {};
await editor.onFrame((frame) => {
  if (frame.layer !== "scene") return;
  frames++;
  onScene();
});
const firstFrame = performance.now() - started;
const send = async (list: InputEvent[]) => {
  for (const event of list) await editor.input(event);
};

phase = "drag";
await send([...events("\x1b[114u\x1b[114;1:3u"), ...at(0, 900, 500)]);
const latencies: number[] = [];
let missed = 0;
for (let i = 1; i <= 120; i++) {
  const [move] = at(32, 900 + i * 6, 500 + i * 3);
  const framed = new Promise<boolean>((resolve) => {
    onScene = () => resolve(true);
    setTimeout(() => resolve(false), 1000);
  });
  const sent = performance.now();
  if (move) await editor.input(move);
  if (await framed) latencies.push(performance.now() - sent);
  else missed++;
}
onScene = () => {};
await send(at(0, 1620, 860, "m"));

// Moves arrive at RATE a second, as from a trackpad. As in the CLI, a move that a newer one
// has overtaken is dropped.
await send([...events("\x1b[114u\x1b[114;1:3u"), ...at(0, 1400, 300)]);
const queue: InputEvent[] = [];
let sentMoves = 0;
const feeder = setInterval(() => {
  sentMoves++;
  queue.push(...at(32, 1400 + (sentMoves % 300) * 2, 300 + (sentMoves % 150) * 2));
}, 1000 / RATE);
frames = 0;
const cpu = process.cpuUsage();
const paced = performance.now();
while (performance.now() - paced < 5000) {
  const event = takeNext(queue);
  if (event) await editor.input(event);
  else await new Promise((resolve) => setTimeout(resolve, 1));
}
clearInterval(feeder);
const seconds = (performance.now() - paced) / 1000;
const used = process.cpuUsage(cpu);
const pacedFrames = frames;
await send(at(0, 1800, 600, "m"));

phase = "idle";
await new Promise((resolve) => setTimeout(resolve, 2000));
sample();
clearInterval(sampler);
await editor.close();

latencies.sort((a, b) => a - b);
const percentile = (p: number) => latencies[Math.floor((latencies.length - 1) * p)] ?? 0;
const ms = (value: number) => `${value.toFixed(1)} ms`;
const runtime =
  "Bun" in globalThis ? `bun ${process.versions.bun}` : `node ${process.versions.node}`;
const mem = (name: string) => Math.round(memory[name]?.peak ?? 0);
const average = (name: string) => Math.round((memory[name]?.sum ?? 0) / (memory[name]?.count || 1));
console.log(
  [
    `${runtime}, ${process.platform} ${process.arch}, ${cpus()[0]?.model ?? "unknown CPU"}`,
    `view ${viewport.width * viewport.scale}x${viewport.height * viewport.scale} pixels${maxFps ? `, at most ${maxFps} frames/s` : ""}`,
    `first frame           ${Math.round(firstFrame)} ms`,
    `drag, move to frame   median ${ms(percentile(0.5))}, p90 ${ms(percentile(0.9))}, ${missed} of 120 moves drew no frame`,
    `drag at ${RATE} moves/s  ${Math.round(pacedFrames / seconds)} frames/s, ${Math.round(((used.user + used.system) / 1e6 / seconds) * 100)}% of one core`,
    `memory                open ${mem("open")} MB, drag average ${average("drag")} MB, drag peak ${mem("drag")} MB, idle after ${Math.round(memory.idle?.last ?? 0)} MB`,
  ].join("\n"),
);
process.exit(0);

// The drags scripts/bench.ts makes, in a real Chrome tab on excalidraw.com driven through the
// Chrome DevTools Protocol, with the physical footprint of that Chrome's processes sampled every
// 0.3 s: the number Chrome's task manager shows. RSS would count the Chromium framework once per
// process. macOS only, since it runs /Applications/Google Chrome.app and macOS's footprint
// tool. Run `node scripts/bench-chrome.mjs` from the repository.
import { execFile, execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const profile = mkdtempSync(join(tmpdir(), "bench-chrome-"));
const port = 9333;
const chrome = spawn(
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  [
    `--user-data-dir=${profile}`,
    `--remote-debugging-port=${port}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-extensions",
    "about:blank",
  ],
  { stdio: "ignore" },
);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let targets;
for (let i = 0; i < 100 && !targets; i++) {
  await sleep(100);
  targets = await fetch(`http://127.0.0.1:${port}/json`).then(
    (r) => r.json(),
    () => undefined,
  );
}
const socket = new WebSocket(targets.find((t) => t.type === "page").webSocketDebuggerUrl);
await new Promise((resolve) => socket.addEventListener("open", resolve, { once: true }));
let lastId = 0;
const replies = new Map();
socket.addEventListener("message", (event) => {
  const message = JSON.parse(event.data);
  replies.get(message.id)?.(message);
  replies.delete(message.id);
});
const cdp = (method, params = {}) =>
  new Promise((resolve) => {
    const id = ++lastId;
    replies.set(id, resolve);
    socket.send(JSON.stringify({ id, method, params }));
  });
const evaluate = async (expression) =>
  (await cdp("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result
    ?.result?.value;

let dragging = false;
const memory = { peak: 0, sum: 0, samples: 0, tab: 0, last: 0 };
let reading = false;
const sampler = setInterval(() => {
  if (reading) return;
  const rows = execFileSync("ps", ["-axo", "pid=,args="], { encoding: "utf8" })
    .split("\n")
    .filter((row) => row.includes(profile));
  const pid = (row) => row.trim().split(/\s+/)[0];
  const renderers = new Set(rows.filter((row) => row.includes("--type=renderer")).map(pid));
  if (!rows.length) return;
  reading = true;
  execFile(
    "footprint",
    rows.map(pid).flatMap((p) => ["-p", p]),
    (_error, out = "") => {
      reading = false;
      let total = 0;
      let tab = 0;
      for (const [, id, value, unit] of out.matchAll(
        /\[(\d+)\]: \S+\s+Footprint: ([\d.]+) (KB|MB|GB)/g,
      )) {
        const mb = Number(value) * { KB: 1 / 1024, MB: 1, GB: 1024 }[unit];
        total += mb;
        if (renderers.has(id)) tab = Math.max(tab, mb);
      }
      if (!total) return;
      memory.last = total;
      if (!dragging) return;
      memory.peak = Math.max(memory.peak, total);
      memory.tab = Math.max(memory.tab, tab);
      memory.sum += total;
      memory.samples++;
    },
  );
}, 300);

const drawing = JSON.parse(readFileSync("tests/fixtures/one-box.excalidraw", "utf8"));
await cdp("Page.navigate", { url: "https://excalidraw.com/" });
await sleep(4000);
await evaluate(
  `localStorage.setItem("excalidraw", ${JSON.stringify(JSON.stringify(drawing.elements))}); localStorage.setItem("excalidraw-state", JSON.stringify({ theme: "dark" }))`,
);
await cdp("Page.reload");
for (
  let i = 0;
  i < 200 && !(await evaluate(`!!document.querySelector("canvas.interactive")`));
  i++
) {
  await sleep(50);
}
// The size scripts/bench.ts uses, whatever size a window manager gives the window.
await cdp("Emulation.setDeviceMetricsOverride", {
  width: 1197,
  height: 780,
  deviceScaleFactor: 2,
  mobile: false,
});
await sleep(1500);

const mouse = (type, x, y) =>
  cdp("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: 1, clickCount: 1 });
const key = async (text, code) => {
  await cdp("Input.dispatchKeyEvent", { type: "keyDown", key: text, code, text });
  await cdp("Input.dispatchKeyEvent", { type: "keyUp", key: text, code });
};
const frame = () =>
  evaluate("new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))");

dragging = true;
await key("r", "KeyR");
await mouse("mousePressed", 450, 250);
for (let i = 1; i <= 120; i++) {
  await mouse("mouseMoved", 450 + i * 3, 250 + i * 1.5);
  await frame();
}
await mouse("mouseReleased", 810, 430);
await key("r", "KeyR");
await mouse("mousePressed", 700, 150);
const started = Date.now();
for (let n = 1; Date.now() - started < 5000; n++) {
  await mouse("mouseMoved", 700 + (n % 300), 150 + (n % 150));
  await sleep(1000 / 120);
}
await mouse("mouseReleased", 900, 300);
dragging = false;
await sleep(2000);
clearInterval(sampler);

const view = await evaluate("[innerWidth, innerHeight, devicePixelRatio].join('x')");
console.log(
  [
    `Chrome ${(await cdp("Browser.getVersion")).result.product}, excalidraw.com, view ${view} (CSS pixels x pixel ratio)`,
    `footprint of all its processes while dragging: average ${Math.round(memory.sum / memory.samples)} MB, peak ${Math.round(memory.peak)} MB (the tab alone peaked at ${Math.round(memory.tab)} MB)`,
    `footprint 2 seconds after the drag: ${Math.round(memory.last)} MB`,
  ].join("\n"),
);
socket.close();
chrome.kill();
await sleep(500);
rmSync(profile, { recursive: true, force: true });
process.exit(0);

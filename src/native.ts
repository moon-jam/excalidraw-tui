import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { setFlagsFromString } from "node:v8";
import type { DOMWindow } from "jsdom";
import type { Editor, EditorOptions, Frame, Tools, Viewport } from "./editor.ts";
import { countPress, type InputEvent, type Mods, type Press } from "./input.ts";

const WHEEL_STEP = 60;
// The 2D context methods that change pixels. A call to any of them means a new frame.
const PAINT = [
  "clearRect",
  "fillRect",
  "strokeRect",
  "fill",
  "stroke",
  "drawImage",
  "fillText",
  "strokeText",
  "putImageData",
] as const;
const BUTTONS = {
  left: { button: 0, bit: 1 },
  middle: { button: 1, bit: 4 },
  right: { button: 2, bit: 2 },
};

// The real Excalidraw editor running in this process: the page bundle from web/main.tsx runs
// in a jsdom window, and node-canvas draws its canvases. Input arrives as DOM events, and
// frames are the canvases' pixels, so no browser and no PNG encoding is involved.
export class NativeEditor implements Editor {
  private window: DOMWindow;
  private scheduler: Scheduler;
  private size: Viewport;
  private dark: boolean;
  // Not watched for paint, since compositing is not a change.
  private composite: CanvasRenderingContext2D;
  private frameListener?: (frame: Frame) => void;
  private lastPixels?: Buffer;
  private dirty = true;
  private flushQueued = false;
  private buttons = 0;
  private lastPress: Press = { button: "", x: 0, y: 0, at: 0, count: 0 };

  private constructor(page: Page) {
    this.window = page.window;
    this.scheduler = page.scheduler;
    this.size = page.size;
    this.dark = page.dark;
    this.composite = page.composite;
    page.onPaint(() => {
      this.dirty = true;
      this.queueFlush();
    });
  }

  static async open(options: EditorOptions): Promise<NativeEditor> {
    const page = await openPage(options);
    const started = Date.now();
    while (!page.window.tui) {
      if (Date.now() - started > 30_000) {
        page.window.close();
        throw new Error("Excalidraw did not start in the --native editor.");
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const editor = new NativeEditor(page);
    await editor.settle();
    return editor;
  }

  latestDrag = true;
  tools: Tools = {
    active: async () => this.window.tui?.activeTool() ?? "selection",
    select: async (type) => {
      this.window.tui?.setTool(type);
      await this.settle();
    },
  };

  async serialize(): Promise<string> {
    const json = this.window.tui?.serialize();
    if (!json) throw new Error("The editor is gone, so there is nothing to save.");
    return json;
  }

  async version(): Promise<number> {
    return this.window.tui?.version() ?? 0;
  }

  async onFrame(listener: (frame: Frame) => void): Promise<void> {
    this.frameListener = listener;
    this.lastPixels = undefined;
    this.dirty = true;
    this.queueFlush();
    await this.settle();
  }

  async resize(viewport: Viewport): Promise<void> {
    Object.assign(this.size, viewport);
    this.window.dispatchEvent(new this.window.Event("resize"));
    await this.settle();
  }

  async input(event: InputEvent): Promise<void> {
    switch (event.kind) {
      case "mouse":
        this.mouse(event);
        break;
      case "wheel":
        this.canvas().dispatchEvent(
          new this.window.WheelEvent("wheel", {
            ...this.pointer(event),
            deltaX: event.dx * WHEEL_STEP,
            deltaY: event.dy * WHEEL_STEP,
          }),
        );
        break;
      case "key":
        this.key(event);
        break;
      // shortcut: pastes and IME text are dropped, since this editor has no text editing yet.
      case "text":
      case "report":
        return;
    }
    await this.settle();
  }

  onDisconnect(_listener: () => void): void {
    // Excalidraw runs in this process, so there is no other process to lose.
  }

  async close(): Promise<void> {
    this.frameListener = undefined;
    this.scheduler.stop();
    this.window.close();
  }

  // Wait until React and Excalidraw have nothing left to run right away and the frame for
  // what they drew has gone out.
  private async settle(): Promise<void> {
    do await new Promise((resolve) => setImmediate(resolve));
    while (this.scheduler.busy() || this.flushQueued);
  }

  private queueFlush(): void {
    if (this.flushQueued) return;
    this.flushQueued = true;
    const tick = () => {
      if (this.scheduler.busy()) return void setImmediate(tick);
      this.flushQueued = false;
      this.flush();
    };
    setImmediate(tick);
  }

  // Draw Excalidraw's canvases onto one, bottom first, and send the pixels if they changed.
  private flush(): void {
    if (!this.dirty || !this.frameListener) return;
    this.dirty = false;
    const layers = [...this.window.document.querySelectorAll("canvas.excalidraw__canvas")];
    const { width, height } = layers[0] as HTMLCanvasElement;
    if (!width || !height) return;
    const context = this.composite;
    if (context.canvas.width !== width || context.canvas.height !== height) {
      Object.assign(context.canvas, { width, height });
    }
    context.clearRect(0, 0, width, height);
    for (const layer of layers) context.drawImage(layer as HTMLCanvasElement, 0, 0);
    const { data } = context.getImageData(0, 0, width, height);
    const pixels = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    if (this.dark) darken(pixels);
    if (this.lastPixels?.equals(pixels)) return;
    this.lastPixels = pixels;
    this.frameListener({
      format: "rgba",
      data: pixels,
      width,
      height,
    });
  }

  private canvas(): HTMLCanvasElement {
    const canvas = this.window.document.querySelector<HTMLCanvasElement>("canvas.interactive");
    if (!canvas) throw new Error("The --native editor has no canvas.");
    return canvas;
  }

  // Event fields shared by pointer, mouse, and wheel events at a terminal pixel position.
  private pointer(event: { x: number; y: number; mods: Mods }) {
    const x = event.x / this.size.scale;
    const y = event.y / this.size.scale;
    return {
      ...modifierFlags(event.mods),
      bubbles: true,
      cancelable: true,
      composed: true,
      clientX: x,
      clientY: y,
      screenX: x,
      screenY: y,
      buttons: this.buttons,
    };
  }

  // Send what a browser sends for a mouse action: pointer events, then mouse events, then a
  // click and, for a second click in place, a dblclick.
  private mouse(event: Extract<InputEvent, { kind: "mouse" }>): void {
    const canvas = this.canvas();
    const { PointerEvent, MouseEvent } = this.window;
    const pointer = { pointerId: 1, pointerType: "mouse", isPrimary: true };
    if (event.action === "move") {
      const init = { ...this.pointer(event), ...pointer, pressure: this.buttons ? 0.5 : 0 };
      canvas.dispatchEvent(new PointerEvent("pointermove", init));
      canvas.dispatchEvent(new MouseEvent("mousemove", init));
      return;
    }
    const { button, bit } = BUTTONS[event.button];
    if (event.action === "down") {
      this.lastPress = countPress(this.lastPress, event, Date.now(), 5 * this.size.scale);
      this.buttons |= bit;
    } else {
      this.buttons &= ~bit;
    }
    const init = { ...this.pointer(event), ...pointer, button, pressure: this.buttons ? 0.5 : 0 };
    const detail = this.lastPress.count;
    canvas.dispatchEvent(new PointerEvent(`pointer${event.action}`, init));
    canvas.dispatchEvent(new MouseEvent(`mouse${event.action}`, { ...init, detail }));
    if (event.action === "down") return;
    canvas.dispatchEvent(new MouseEvent("click", { ...init, detail }));
    if (detail === 2) canvas.dispatchEvent(new MouseEvent("dblclick", { ...init, detail }));
  }

  private key(event: Extract<InputEvent, { kind: "key" }>): void {
    const { document, KeyboardEvent } = this.window;
    const target = document.activeElement ?? document.body;
    target.dispatchEvent(
      new KeyboardEvent(event.action === "down" ? "keydown" : "keyup", {
        ...modifierFlags(keyMods(event)),
        key: domKey(event),
        code: domCode(event.key),
        repeat: event.repeat ?? false,
        bubbles: true,
        cancelable: true,
        composed: true,
      }),
    );
  }
}

function modifierFlags(mods: Mods) {
  return { shiftKey: mods.shift, ctrlKey: mods.ctrl, altKey: mods.alt, metaKey: mods.meta };
}

const MODIFIER_FLAGS: Record<string, keyof Mods> = {
  Shift: "shift",
  Control: "ctrl",
  Alt: "alt",
  Meta: "meta",
};

// A modifier key's own event carries the state before it; a browser reports the state after.
export function keyMods(event: { action: "down" | "up"; key: string; mods: Mods }): Mods {
  const flag = MODIFIER_FLAGS[event.key];
  return flag ? { ...event.mods, [flag]: event.action === "down" } : event.mods;
}

// KeyboardEvent.key: the character the key types, so Shift+a is "A" and Shift+1 is "!".
// kitty reports the unshifted key plus the text it typed, and no text with Ctrl, Alt, or
// Command held or on release.
export function domKey(event: { key: string; text: string; mods: Mods }): string {
  if (event.key === "Space") return " ";
  if ([...event.key].length !== 1) return event.key;
  const commanding = event.mods.ctrl || event.mods.alt || event.mods.meta;
  if (!commanding && [...event.text].length === 1) return event.text;
  return event.mods.shift ? event.key.toUpperCase() : event.key;
}

const CODES: Record<string, string> = {
  Space: "Space",
  Shift: "ShiftLeft",
  Control: "ControlLeft",
  Alt: "AltLeft",
  Meta: "MetaLeft",
  "-": "Minus",
  "=": "Equal",
  "[": "BracketLeft",
  "]": "BracketRight",
  "\\": "Backslash",
  ";": "Semicolon",
  "'": "Quote",
  ",": "Comma",
  ".": "Period",
  "/": "Slash",
  "`": "Backquote",
};

// KeyboardEvent.code: the physical key on a US layout. kitty reports the unshifted key.
export function domCode(key: string): string {
  if (/^[a-z]$/i.test(key)) return `Key${key.toUpperCase()}`;
  if (/^[0-9]$/.test(key)) return `Digit${key}`;
  if (CODES[key]) return CODES[key];
  return [...key].length === 1 ? "" : key;
}

// Excalidraw's dark theme is the CSS filter invert(93%) hue-rotate(180deg) on its canvases.
// node-canvas has no filters, so apply the same color matrix to the frame, in sRGB as
// Chrome does. invert(a) maps c to a + (1 - 2a) c, and the hue-rotate rows each sum to 1.
const HUE_180 = [
  [-0.574, 1.43, 0.144],
  [0.426, 0.43, 0.144],
  [0.426, 1.43, -0.856],
] as const;
const ZEROS = Buffer.alloc(4096);
// Changes the pixels in place and returns them.
export function darken(rgba: Buffer): Buffer {
  const pixels = new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, rgba.byteLength);
  const words = new Uint32Array(rgba.buffer, rgba.byteOffset, rgba.byteLength / 4);
  const [[rr, rg, rb], [gr, gg, gb], [br, bg, bb]] = HUE_180;
  for (let start = 0; start < rgba.length; start += ZEROS.length) {
    const end = Math.min(start + ZEROS.length, rgba.length);
    // Most of a drawing is transparent, so skip blocks of it with one memcmp.
    if (ZEROS.compare(rgba, start, end, 0, end - start) === 0) continue;
    for (let i = start / 4; i < end / 4; i++) {
      if (words[i] === 0) continue;
      const at = i * 4;
      const r = pixels[at] ?? 0;
      const g = pixels[at + 1] ?? 0;
      const b = pixels[at + 2] ?? 0;
      pixels[at] = 237.15 - 0.86 * (rr * r + rg * g + rb * b);
      pixels[at + 1] = 237.15 - 0.86 * (gr * r + gg * g + gb * b);
      pixels[at + 2] = 237.15 - 0.86 * (br * r + bg * g + bb * b);
    }
  }
  return rgba;
}

type Page = {
  window: DOMWindow;
  scheduler: Scheduler;
  size: Viewport;
  dark: boolean;
  composite: CanvasRenderingContext2D;
  onPaint(listener: () => void): void;
};

let fontsRegistered = false;

async function openPage(options: EditorOptions): Promise<Page> {
  let jsdom: typeof import("jsdom");
  let canvas: typeof import("canvas");
  try {
    [jsdom, canvas] = await Promise.all([import("jsdom"), import("canvas")]);
  } catch (error) {
    throw new Error(
      `The --native editor needs the jsdom and canvas packages (${(error as Error).message.split("\n")[0]}). ` +
        "Reinstall excalidraw-tui, or run without --native.",
    );
  }
  // Each frame reads a new pixel buffer of width x height x 4 bytes, outside V8's heap. By
  // default V8 runs a full garbage collection after every 64 MB of such memory, which here
  // means every few frames, and marking Excalidraw's heap took more CPU than drawing.
  // Counting that memory in V8's global heap limit halved the CPU time of a drag.
  setFlagsFromString("--external-memory-accounted-in-global-limit");
  // node-canvas only finds fonts registered before its first canvas, and once per process.
  if (!fontsRegistered) {
    fontsRegistered = true;
    const dir = join(options.webDir, "ttf");
    for (const file of readdirSync(dir).filter((f) => f.endsWith(".ttf"))) {
      canvas.registerFont(join(dir, file), { family: basename(file, ".ttf") });
    }
  }
  const dom = new jsdom.JSDOM('<!doctype html><body style="margin: 0"><div id="root"></div>', {
    url: "http://localhost/",
    pretendToBeVisual: true,
    // The page bundle runs through window.eval, and no <script> in the page runs or loads.
    runScripts: "outside-only",
    // Excalidraw's console output would draw over the editor.
    virtualConsole: new jsdom.VirtualConsole(),
  });
  const window = dom.window;
  const size = { ...options.viewport };
  const scheduler = new Scheduler(window);
  stubBrowser(window, size);
  const composite = window.document.createElement("canvas").getContext("2d");
  if (!composite) throw new Error("node-canvas did not create a canvas.");
  const paintListeners: (() => void)[] = [];
  watchPaint(window, () => {
    for (const listener of paintListeners) listener();
  });
  Object.assign(window, {
    __scene: options.scene,
    __view: { transparent: options.transparent ?? false, theme: options.theme ?? "light" },
  });
  window.eval(readFileSync(join(options.webDir, "main.js"), "utf8"));
  return {
    window,
    scheduler,
    size,
    dark: options.theme === "dark",
    composite,
    onPaint: (listener) => paintListeners.push(listener),
  };
}

// Call onPaint whenever a canvas created from now on changes pixels.
function watchPaint(window: DOMWindow, onPaint: () => void): void {
  const prototype = window.HTMLCanvasElement.prototype;
  const getContext = prototype.getContext;
  const watched = new WeakSet<object>();
  prototype.getContext = function (this: HTMLCanvasElement, ...args: unknown[]) {
    const context = (getContext as (...a: unknown[]) => Record<string, unknown> | null).apply(
      this,
      args,
    );
    if (context && !watched.has(context)) {
      watched.add(context);
      for (const name of PAINT) {
        const paint = context[name] as (...a: unknown[]) => unknown;
        context[name] = function (this: unknown, ...a: unknown[]) {
          onPaint();
          return paint.apply(this, a);
        };
      }
    }
    return context;
  } as typeof getContext;
}

// What a browser has and jsdom does not, so Excalidraw runs as it does in Chrome.
function stubBrowser(window: DOMWindow, size: Viewport): void {
  const define = (target: object, values: Record<string, () => unknown>) => {
    for (const [name, get] of Object.entries(values)) {
      Object.defineProperty(target, name, { get, configurable: true });
    }
  };
  // jsdom has no layout: every element fills the editor.
  window.HTMLElement.prototype.getBoundingClientRect = () => {
    const { width, height } = size;
    return { x: 0, y: 0, left: 0, top: 0, right: width, bottom: height, width, height } as DOMRect;
  };
  define(window.HTMLElement.prototype, {
    offsetWidth: () => size.width,
    clientWidth: () => size.width,
    offsetHeight: () => size.height,
    clientHeight: () => size.height,
  });
  define(window, {
    innerWidth: () => size.width,
    innerHeight: () => size.height,
    devicePixelRatio: () => size.scale,
  });
  // Excalidraw picks Cmd or Ctrl for its shortcuts from the platform, as in Chrome.
  const platform = { darwin: "MacIntel", win32: "Win32" }[process.platform as string] ?? "Linux";
  define(window.navigator, { platform: () => platform });
  const media = { matches: false, addListener() {}, removeListener() {} };
  Object.assign(window, {
    matchMedia: (query: string) => ({ ...media, media: query, ...noListeners }),
    ResizeObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
    // Fonts come from registerFont, so a FontFace only has to say it loaded.
    FontFace: class {
      family: string;
      status = "loaded";
      constructor(family: string) {
        this.family = family;
      }
      load() {
        return Promise.resolve(this);
      }
    },
    // shortcut: freedraw strokes are Path2D objects, which node-canvas cannot draw, so they
    // stay invisible. Upgrade with a canvas library that has Path2D.
    Path2D: class {
      addPath() {}
      moveTo() {}
      lineTo() {}
      bezierCurveTo() {}
      quadraticCurveTo() {}
      closePath() {}
      rect() {}
      roundRect() {}
      arc() {}
      ellipse() {}
    },
    // Nothing leaves the machine. jsdom has no fetch and loads no images, styles, scripts,
    // or frames unless asked; these are the two ways left to reach the network.
    XMLHttpRequest: blocked("XMLHttpRequest"),
    WebSocket: blocked("WebSocket"),
  });
  Object.defineProperty(window.document, "fonts", {
    value: {
      ...noListeners,
      add() {},
      delete() {},
      has: () => true,
      check: () => true,
      load: () => Promise.resolve([]),
      ready: Promise.resolve(),
      [Symbol.iterator]: function* () {},
    },
  });
}

const noListeners = { addEventListener() {}, removeEventListener() {} };

function blocked(name: string) {
  return class {
    constructor() {
      throw new Error(`${name} is blocked: the editor does not use the network.`);
    }
  };
}

// requestAnimationFrame and setImmediate for the page. A frame runs as soon as something
// asks for one, not on a 60 Hz clock, so a mouse move is drawn without waiting. A request
// made while frame callbacks run waits 16 ms instead, as in a browser, so an animation
// that asks for every frame does not spin. React's scheduler uses setImmediate when the
// page has it, which runs sooner than jsdom's setTimeout.
class Scheduler {
  private callbacks = new Map<number, (time: number) => void>();
  private nextId = 1;
  private immediate?: NodeJS.Immediate;
  private timer?: NodeJS.Timeout;
  private inFrame = false;
  private stopped = false;
  private tasks = new Set<NodeJS.Immediate>();

  constructor(window: DOMWindow) {
    Object.assign(window, {
      requestAnimationFrame: (callback: (time: number) => void) => this.request(callback),
      cancelAnimationFrame: (id: number) => this.callbacks.delete(id),
      setImmediate: (callback: (...args: unknown[]) => void, ...args: unknown[]) => {
        const task = setImmediate(() => {
          this.tasks.delete(task);
          if (!this.stopped) report(() => callback(...args));
        });
        this.tasks.add(task);
        return task;
      },
      clearImmediate: (task: NodeJS.Immediate) => {
        this.tasks.delete(task);
        clearImmediate(task);
      },
    });
  }

  // Work is waiting that runs without a delay.
  busy(): boolean {
    return this.tasks.size > 0 || this.immediate !== undefined;
  }

  stop(): void {
    this.stopped = true;
    clearImmediate(this.immediate);
    clearTimeout(this.timer);
    for (const task of this.tasks) clearImmediate(task);
    this.tasks.clear();
    this.callbacks.clear();
  }

  private request(callback: (time: number) => void): number {
    const id = this.nextId++;
    this.callbacks.set(id, callback);
    if (this.stopped) return id;
    if (this.inFrame) this.timer ??= setTimeout(this.runFrame, 16);
    else this.immediate ??= setImmediate(this.runFrame);
    return id;
  }

  private runFrame = (): void => {
    clearImmediate(this.immediate);
    clearTimeout(this.timer);
    this.immediate = undefined;
    this.timer = undefined;
    const callbacks = [...this.callbacks.values()];
    this.callbacks.clear();
    const time = performance.now();
    this.inFrame = true;
    for (const callback of callbacks) report(() => callback(time));
    this.inFrame = false;
  };
}

// As in a browser, an error in one callback does not stop the next.
function report(run: () => void): void {
  try {
    run();
  } catch {}
}

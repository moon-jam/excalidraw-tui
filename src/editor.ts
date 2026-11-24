import { type Browser, type CDPSession, chromium, type Page } from "playwright-core";
import type { Rect } from "./frames.ts";
import { countPress, type InputEvent, type Mods, type Press } from "./input.ts";
import type { Scene } from "./scene.ts";
import { serve } from "./server.ts";

// Size of the editor page in CSS pixels. scale is the device pixel ratio, so frames come
// out at width * scale by height * scale, matching the terminal's pixels.
export type Viewport = { width: number; height: number; scale: number };

export type EditorOptions = {
  scene: Scene | null;
  viewport: Viewport;
  webDir: string;
  browser?: string;
  // Draw no background, so kitty shows the terminal's own background behind the drawing.
  transparent?: boolean;
  theme?: "light" | "dark";
};

// A picture of the editor for the terminal: a PNG, or raw 8-bit RGBA with straight alpha.
// A raw frame is one of two kitty images: the drawing, and the controls above it. With rect,
// data holds only that rectangle of the image, to overwrite in the image kitty already has.
export type Frame =
  | { format: "png"; data: Buffer }
  | {
      format: "rgba";
      layer: "scene" | "controls";
      width: number;
      height: number;
      rect?: Rect;
      data: Buffer;
    };

// What app.ts needs from an editor, whichever engine runs Excalidraw.
export interface Editor {
  input(event: InputEvent): Promise<void>;
  // The listener gets a frame each time the editor's picture changes.
  onFrame(listener: (frame: Frame) => void): Promise<void>;
  resize(viewport: Viewport): Promise<void>;
  serialize(): Promise<string>;
  // Excalidraw's scene version, which changes with every edit.
  version(): Promise<number>;
  onDisconnect(listener: () => void): void;
  // The listener gets the text each time Excalidraw copies, for the system clipboard.
  onClipboard?(listener: (text: string) => void): void;
  // Where the text caret is in the frame's pixels, while text is being edited.
  caret?(): { x: number; y: number } | undefined;
  close(): Promise<void>;
  // Set when a drag only needs its latest position: each move costs the editor a frame, and
  // Excalidraw handles one drag move per animation frame anyway; see takeNext().
  latestDrag?: boolean;
}

const MODIFIERS: [keyof Mods, string][] = [
  ["shift", "Shift"],
  ["ctrl", "Control"],
  ["alt", "Alt"],
  ["meta", "Meta"],
];
const MODIFIER_KEYS = new Set(MODIFIERS.map(([, key]) => key));
const WHEEL_STEP = 60;
const SETTLE_MS = 120;

// A headless Chrome running the real Excalidraw editor. The terminal side sends it input
// events and draws the frames it produces.
export class ChromeEditor implements Editor {
  private held = new Set<string>();
  private lastDown: Press = { button: "", x: 0, y: 0, at: 0, count: 0 };
  private screencast?: CDPSession;
  private frameListener?: (frame: Frame) => void;

  private browser: Browser;
  private page: Page;
  private cdp: CDPSession;
  private viewport: Viewport;
  private stopServer: () => void;

  private constructor(
    browser: Browser,
    page: Page,
    cdp: CDPSession,
    viewport: Viewport,
    stopServer: () => void,
  ) {
    this.browser = browser;
    this.page = page;
    this.cdp = cdp;
    this.viewport = viewport;
    this.stopServer = stopServer;
  }

  static async open(options: EditorOptions): Promise<ChromeEditor> {
    const server = await serve(options.webDir);
    let browser: Browser;
    try {
      // The CLI restores the terminal on signals, so Playwright must not exit on them first.
      const signals = { handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false };
      // Headless Chrome paces frames at 60 Hz, and a full-resolution screenshot waits about
      // three of them. Without the frame limit it takes about 36 ms instead of 50 ms.
      const args = ["--disable-gpu-vsync", "--disable-frame-rate-limit"];
      browser = await chromium.launch(
        options.browser
          ? { executablePath: options.browser, headless: true, args, ...signals }
          : { channel: "chrome", headless: true, args, ...signals },
      );
    } catch (error) {
      server.close();
      throw new Error(
        `Could not start Chrome (${(error as Error).message.split("\n")[0]}). ` +
          "Install Google Chrome, or pass --browser with the path to a Chromium-based browser.",
      );
    }
    try {
      return await ChromeEditor.load(browser, server, options);
    } catch (error) {
      await browser.close().catch(() => {});
      server.close();
      throw error;
    }
  }

  private static async load(
    browser: Browser,
    server: { url: string; close(): void },
    options: EditorOptions,
  ): Promise<ChromeEditor> {
    const { width, height, scale } = options.viewport;
    const context = await browser.newContext({
      viewport: { width, height },
      deviceScaleFactor: scale,
    });
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    // Nothing leaves the machine: a drawing can embed a YouTube video or link elsewhere.
    await context.route("**/*", (route) =>
      route.request().url().startsWith(server.url)
        ? route.continue()
        : route.abort("blockedbyclient"),
    );
    const page = await context.newPage();
    await page.addInitScript(
      ({ scene, view }) => {
        Object.assign(window, { __scene: scene, __view: view });
      },
      {
        scene: options.scene,
        view: { transparent: options.transparent ?? false, theme: options.theme ?? "light" },
      },
    );
    // Playwright's screenshot waits for animations and fonts each time and takes about
    // three times as long, so capture through CDP and make the page background
    // transparent once instead of per screenshot.
    const cdp = await context.newCDPSession(page);
    if (options.transparent) {
      await cdp.send("Emulation.setDefaultBackgroundColorOverride", {
        color: { r: 0, g: 0, b: 0, a: 0 },
      });
    }
    await page.goto(server.url);
    await page.waitForFunction(() => window.tui !== undefined, null, { timeout: 30_000 });
    return new ChromeEditor(browser, page, cdp, options.viewport, server.close);
  }

  async serialize(): Promise<string> {
    const json = await this.page.evaluate(() => window.tui?.serialize());
    if (!json) throw new Error("The editor page is gone, so there is nothing to save.");
    return json;
  }

  async version(): Promise<number> {
    return this.page.evaluate(() => window.tui?.version() ?? 0);
  }

  async exportPng(scale: number): Promise<Buffer> {
    const base64 = await this.page.evaluate((s) => window.tui?.exportPng(s) ?? "", scale);
    return Buffer.from(base64, "base64");
  }

  async screenshot(): Promise<Buffer> {
    return this.captureAt(this.viewport.scale);
  }

  // Stream a PNG for every repaint. Chrome only sends frames when the page changes.
  async onFrame(listener: (frame: Frame) => void): Promise<void> {
    this.frameListener = listener;
    await this.startScreencast();
  }

  async resize(viewport: Viewport): Promise<void> {
    this.viewport = viewport;
    await this.page.setViewportSize({ width: viewport.width, height: viewport.height });
    if (this.frameListener) await this.startScreencast();
  }

  async input(event: InputEvent): Promise<void> {
    const { mouse, keyboard } = this.page;
    const { scale } = this.viewport;
    switch (event.kind) {
      case "mouse":
        await this.holdModifiers(event.mods);
        if (event.action === "move") {
          if (event.drag) this.draggedAt = Date.now();
          return mouse.move(event.x / scale, event.y / scale);
        }
        await mouse.move(event.x / scale, event.y / scale);
        if (event.action === "up")
          return mouse.up({ button: event.button, clickCount: this.lastDown.count });
        return mouse.down({ button: event.button, clickCount: this.clickCount(event) });
      case "wheel":
        await this.holdModifiers(event.mods);
        await mouse.move(event.x / scale, event.y / scale);
        return mouse.wheel(event.dx * WHEEL_STEP, event.dy * WHEEL_STEP);
      case "key":
        return this.key(event);
      case "text":
        return keyboard.insertText(event.text);
      case "report":
        return;
    }
  }

  onDisconnect(listener: () => void): void {
    this.browser.on("disconnected", listener);
  }

  async close(): Promise<void> {
    // Stop frames first, so none reaches a terminal that has already been restored.
    this.frameListener = undefined;
    clearTimeout(this.settleTimer);
    await this.browser.close().catch(() => {});
    this.stopServer();
  }

  private clickCount(event: { button: string; x: number; y: number }): number {
    this.lastDown = countPress(this.lastDown, event, Date.now(), 5 * this.viewport.scale);
    return this.lastDown.count;
  }

  private async key(event: Extract<InputEvent, { kind: "key" }>): Promise<void> {
    const { keyboard } = this.page;
    if (MODIFIER_KEYS.has(event.key)) {
      // A modifier key's own event carries the state before it, so apply the change here.
      const mods = { ...event.mods };
      const entry = MODIFIERS.find(([, key]) => key === event.key);
      if (entry) mods[entry[0]] = event.action === "down";
      return this.holdModifiers(mods);
    }
    await this.holdModifiers(event.mods);
    // Playwright knows the US layout. Other characters (é, 中) go in as text.
    const typed = event.text || event.key;
    const commanding = event.mods.ctrl || event.mods.alt || event.mods.meta;
    if ([...event.key].length === 1 && !/^[\x20-\x7e]$/.test(event.key) && !commanding) {
      if (event.action === "down") await keyboard.insertText(typed);
      return;
    }
    // kitty reports the unshifted key plus the text it produces. Playwright does not apply a
    // held Shift to "a", so press the produced text ("A", "!") when there is one.
    if (event.action === "up") return keyboard.up(event.key);
    const produced = !commanding && [...event.text].length === 1 ? event.text : event.key;
    return keyboard.down(produced);
  }

  private async holdModifiers(mods: Mods): Promise<void> {
    for (const [flag, key] of MODIFIERS) {
      if (mods[flag] && !this.held.has(key)) {
        await this.page.keyboard.down(key);
        this.held.add(key);
      } else if (!mods[flag] && this.held.has(key)) {
        await this.page.keyboard.up(key);
        this.held.delete(key);
      }
    }
  }

  // Chrome sends a screencast frame for every repaint, at the page's CSS size. On a retina
  // screen that is half the terminal's pixels, and a full-resolution PNG takes Chrome about
  // 50 ms to encode. So while the mouse drags, draw the screencast frames directly (blurry
  // but smooth) and capture one sharp frame once the drag stops; otherwise capture every
  // repaint at full resolution. A screenshot repaints the page too, so frames identical to
  // the last one are dropped, or the two would loop.
  private async startScreencast(): Promise<void> {
    if (this.screencast) await this.screencast.detach().catch(() => {});
    const session = await this.page.context().newCDPSession(this.page);
    this.screencast = session;
    let last = "";
    session.on("Page.screencastFrame", ({ data, sessionId }) => {
      session.send("Page.screencastFrameAck", { sessionId }).catch(() => {});
      if (data === last) return;
      last = data;
      this.generation += 1;
      clearTimeout(this.settleTimer);
      const dragging = Date.now() - this.draggedAt < SETTLE_MS;
      if (this.viewport.scale <= 1 || dragging) {
        this.frameListener?.({ format: "png", data: Buffer.from(data, "base64") });
        if (this.viewport.scale > 1)
          this.settleTimer = setTimeout(() => void this.sharpen(), SETTLE_MS);
      } else {
        void this.sharpen();
      }
    });
    const { width, height } = this.viewport;
    await session.send("Page.startScreencast", {
      format: "png",
      maxWidth: width,
      maxHeight: height,
    });
  }

  private generation = 0;
  private draggedAt = 0;
  private settleTimer?: NodeJS.Timeout;
  private sharpening = false;
  private repaintedWhileSharpening = false;

  // Capture at full resolution. Repaints during a capture merge into one more capture.
  private async sharpen(): Promise<void> {
    if (this.sharpening) {
      this.repaintedWhileSharpening = true;
      return;
    }
    this.sharpening = true;
    try {
      do {
        this.repaintedWhileSharpening = false;
        const generation = this.generation;
        const png = await this.captureAt(this.viewport.scale).catch(() => undefined);
        // Drop it if a drag frame newer than this capture is already on screen.
        const dragging = Date.now() - this.draggedAt < SETTLE_MS;
        if (png && !(dragging && generation !== this.generation))
          this.frameListener?.({ format: "png", data: png });
      } while (this.repaintedWhileSharpening);
    } finally {
      this.sharpening = false;
    }
  }

  private async captureAt(scale: number): Promise<Buffer> {
    const { width, height } = this.viewport;
    const { data } = await this.cdp.send("Page.captureScreenshot", {
      format: "png",
      clip: { x: 0, y: 0, width, height, scale },
    });
    return Buffer.from(data, "base64");
  }
}

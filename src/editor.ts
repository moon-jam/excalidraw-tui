import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setFlagsFromString } from "node:v8";
import { Script } from "node:vm";
import type { DOMWindow } from "jsdom";
import { cacheDir } from "./cache.ts";
import { expandFont, loadGlyphs, registerFonts } from "./fonts.ts";
import { changedRect, crop, type Rect } from "./frames.ts";
import { countPress, type InputEvent, type Mods, type Press } from "./input.ts";
import type { Scene } from "./scene.ts";
import { Overlay } from "./ui.ts";

// Node 22's V8 lacks the flag that counts frame buffers in its heap limit, so there a drag takes
// more CPU; see "Memory" in docs/architecture.md.
export const countsFrameMemory = Number(process.versions.node.split(".")[0]) >= 24;

// Size of the editor page in CSS pixels. scale is terminal pixels per CSS pixel, which mouse
// positions are divided by, and the device pixel ratio, so frames come out at width * scale by
// height * scale, matching the terminal's pixels; frameScale, where set, is the device pixel
// ratio instead, for frames the terminal stretches over the same cells.
export type Viewport = {
  width: number;
  height: number;
  scale: number;
  frameScale?: number;
  mouseCellSize?: number;
};

type EditorOptions = {
  scene: Scene | null;
  viewport: Viewport;
  webDir: string;
  transparent?: boolean;
  theme?: "light" | "dark";
  // Frames a second at most; without it, a frame follows every change.
  maxFps?: number;
  // Send every changed frame whole, for a terminal that cannot overwrite part of an image.
  wholeFrames?: boolean;
};

type Layer = "scene" | "controls";

// Raw 8-bit RGBA with straight alpha, as kitty's f=32 takes it.
export type Frame = {
  layer: Layer;
  width: number;
  height: number;
  rect?: Rect;
  data: Buffer;
};

const WHEEL_STEP = 60;
// How far, in CSS pixels, a second press may land from the first and still double-click.
const SLOP = 5;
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

export class Editor {
  private window: DOMWindow;
  private scheduler: Scheduler;
  private size: Viewport;
  // Not watched for paint, since compositing is not a change.
  private composite: CanvasRenderingContext2D;
  private dark: boolean;
  private frameListener?: (frame: Frame) => void;
  private sent: Partial<Record<Layer, { pixels: Buffer; width: number; height: number }>> = {};
  private sceneDirty = true;
  private flushQueued = false;
  // With --max-fps, the time between drawings sent, and when the last one went out.
  private interval: number;
  private sceneSent = Number.NEGATIVE_INFINITY;
  private sceneTimer?: NodeJS.Timeout;
  private wholeFrames: boolean;
  private buttons = 0;
  private lastPress: Press = { button: "", x: 0, y: 0, at: 0, count: 0 };
  private overlay: Overlay;
  private clipboard: Clipboard;
  // The element a press went to, which gets the moves and the release until the button comes
  // up, as with pointer capture.
  private pressed?: Element;
  private caretAt?: { x: number; y: number };
  // A press on the text being edited, until its release, with the index a drag selects from.
  private textPress?: { anchor?: number };
  private pointerAt?: { x: number; y: number };

  private constructor(page: Page, maxFps?: number, wholeFrames = false) {
    this.interval = maxFps ? 1000 / maxFps : 0;
    this.wholeFrames = wholeFrames;
    this.window = page.window;
    this.scheduler = page.scheduler;
    this.size = page.size;
    this.composite = page.composite;
    this.dark = page.dark;
    this.overlay = page.overlay;
    this.clipboard = page.clipboard;
    page.onPaint(() => this.repaintScene());
    // Excalidraw's controls are HTML, so a change to the HTML is a change to the picture.
    new this.window.MutationObserver(() => {
      this.overlay.invalidate();
      this.queueFlush();
    }).observe(this.window.document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    });
  }

  static async open(options: EditorOptions): Promise<Editor> {
    const page = await openPage(options);
    const started = Date.now();
    while (!page.window.tui) {
      if (Date.now() - started > 30_000) {
        page.window.close();
        throw new Error("Excalidraw did not start.");
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const editor = new Editor(page, options.maxFps, options.wholeFrames);
    await editor.settle();
    page.saveCode();
    return editor;
  }

  async serialize(): Promise<string> {
    const json = this.window.tui?.serialize();
    if (!json) throw new Error("The editor is gone, so there is nothing to save.");
    return json;
  }

  async version(): Promise<number> {
    return this.window.tui?.version() ?? 0;
  }

  async exportPng(scale: number): Promise<Buffer> {
    const png = await this.window.tui?.exportPng(scale);
    if (!png) throw new Error("The editor is gone, so there is nothing to export.");
    return Buffer.from(png);
  }

  async onFrame(listener: (frame: Frame) => void): Promise<void> {
    this.frameListener = listener;
    this.sent = {};
    this.sceneDirty = true;
    this.queueFlush();
    await this.settle();
  }

  async resize(viewport: Viewport): Promise<void> {
    Object.assign(this.size, viewport);
    Object.assign(this.window, { __mouseCellSize: viewport.mouseCellSize ?? 0 });
    // The terminal cleared its images, so the next frames must be whole ones.
    this.sent = {};
    this.overlay.forgetPainted();
    this.window.dispatchEvent(new this.window.Event("resize"));
    // Send the frames even when the size did not change and nothing repaints.
    this.sceneDirty = true;
    this.queueFlush();
    await this.settle();
  }

  async input(event: InputEvent): Promise<void> {
    switch (event.kind) {
      case "mouse":
        this.mouse(event);
        break;
      case "wheel": {
        const { x, y } = this.css(event);
        if (this.overlay.scroll(x, y, event.dy * WHEEL_STEP)) {
          this.queueFlush();
          break;
        }
        this.canvas().dispatchEvent(
          new this.window.WheelEvent("wheel", {
            ...this.pointer(event),
            deltaX: event.dx * WHEEL_STEP,
            deltaY: event.dy * WHEEL_STEP,
          }),
        );
        break;
      }
      case "key":
        this.key(event);
        break;
      case "text":
        this.text(event);
        break;
      case "report":
        return;
    }
    await this.settle();
  }

  caret(): { x: number; y: number } | undefined {
    return this.caretAt;
  }

  onClipboard(listener: (text: string) => void): void {
    this.clipboard.onCopy = listener;
  }

  async close(): Promise<void> {
    this.frameListener = undefined;
    clearTimeout(this.sceneTimer);
    this.scheduler.stop();
    this.window.close();
  }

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

  private flush(): void {
    if (!this.frameListener) return;
    if (this.sceneDirty) {
      // A change after a pause goes out at once; changes closer together wait for the next
      // slot, where the latest of them goes out, since composing a drawing costs most.
      const wait = this.sceneSent + this.interval - performance.now();
      if (wait <= 0) this.sendScene();
      else
        this.sceneTimer ??= setTimeout(() => {
          this.sceneTimer = undefined;
          this.queueFlush();
        }, wait);
    }
    const controls = this.overlay.render(this.size.frameScale ?? this.size.scale);
    if (controls) {
      const { data } = controls
        .getContext("2d")
        .getImageData(0, 0, controls.width, controls.height);
      const pixels = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
      this.send("controls", pixels, controls.width, controls.height);
    }
  }

  private sendScene(): void {
    this.sceneDirty = false;
    this.sceneSent = performance.now();
    const layers = [...this.window.document.querySelectorAll("canvas.excalidraw__canvas")];
    const { width = 0, height = 0 } = (layers[0] as HTMLCanvasElement | undefined) ?? {};
    if (!width || !height) return;
    const scene = this.composite;
    if (scene.canvas.width !== width || scene.canvas.height !== height) {
      Object.assign(scene.canvas, { width, height });
    }
    // The bottom layer replaces what was there, which saves clearing and blending it.
    for (const [index, layer] of layers.entries()) {
      scene.globalCompositeOperation = index === 0 ? "copy" : "source-over";
      scene.drawImage(layer as HTMLCanvasElement, 0, 0);
    }
    scene.globalCompositeOperation = "source-over";
    this.drawCaretAndSelection(scene);
    const { data } = scene.getImageData(0, 0, width, height);
    const pixels = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    // Excalidraw's dark theme is a CSS filter on its canvases, which jsdom does not apply.
    // Skia's ctx.filter took about 35 ms a frame, so darken() applies the same color matrix,
    // to the changed rectangle only: the whole frame took 13% of the CPU while dragging.
    this.send("scene", pixels, width, height, this.dark ? darken : undefined);
  }

  // Writing a whole 2394x1560 layer took about 10 ms, and a drag, a hover, or a scroll usually
  // changes a fraction of it, so only the changed rectangle goes to kitty.
  private send(
    layer: Layer,
    pixels: Buffer,
    width: number,
    height: number,
    finish?: (rgba: Buffer) => Buffer,
  ): void {
    const last = this.sent[layer];
    this.sent[layer] = { pixels, width, height };
    const whole = () => {
      const data = finish ? finish(Buffer.from(pixels)) : pixels;
      this.frameListener?.({ layer, data, width, height });
    };
    if (!last || last.width !== width || last.height !== height) {
      whole();
      return;
    }
    const rect = changedRect(last.pixels, pixels, width, height);
    if (!rect) return;
    if (this.wholeFrames) {
      whole();
      return;
    }
    const data = crop(pixels, width, rect);
    this.frameListener?.({ layer, data: finish ? finish(data) : data, width, height, rect });
  }

  private canvas(): HTMLCanvasElement {
    const canvas = this.window.document.querySelector<HTMLCanvasElement>("canvas.interactive");
    if (!canvas) throw new Error("The editor has no canvas.");
    return canvas;
  }

  private css(event: { x: number; y: number }) {
    return { x: event.x / this.size.scale, y: event.y / this.size.scale };
  }

  private pointer(event: { x: number; y: number; mods: Mods }) {
    const { x, y } = this.css(event);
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

  // A right press opens the context menu, as on macOS.
  private mouse(event: Extract<InputEvent, { kind: "mouse" }>): void {
    const canvas = this.canvas();
    const { PointerEvent, MouseEvent } = this.window;
    const at = this.css(event);
    this.pointerAt = at;
    // While the eye dropper picks a color, Excalidraw's backdrop over everything takes the mouse.
    const backdrop = this.window.document.querySelector(".excalidraw-eye-dropper-backdrop");
    const over = backdrop ?? this.overlay.elementAt(at.x, at.y) ?? canvas;
    const target = this.pressed ?? over;
    const pointer = { pointerId: 1, pointerType: "mouse", isPrimary: true };
    if (event.action === "move") {
      // As in a browser, moving away, as a drag does, makes the next press a first click.
      const { x, y } = this.lastPress;
      if (Math.abs(at.x - x) > SLOP || Math.abs(at.y - y) > SLOP) this.lastPress.count = 0;
      if (this.overlay.hover(at.x, at.y)) this.queueFlush();
      if (this.textPress) {
        this.selectTo(at);
        return;
      }
      const init = { ...this.pointer(event), ...pointer, pressure: this.buttons ? 0.5 : 0 };
      target.dispatchEvent(new PointerEvent("pointermove", init));
      target.dispatchEvent(new MouseEvent("mousemove", init));
      if (this.buttons) this.slide(target, at.x);
      return;
    }
    const { button, bit } = BUTTONS[event.button];
    if (event.action === "down") {
      this.lastPress = countPress(
        this.lastPress,
        { ...at, button: event.button },
        Date.now(),
        SLOP,
      );
      if (event.button === "left" && this.pressText(at)) return;
      this.buttons |= bit;
      this.pressed = target;
    } else if (this.textPress) {
      this.textPress = undefined;
      return;
    } else {
      this.buttons &= ~bit;
      if (!this.buttons) this.pressed = undefined;
    }
    const init = { ...this.pointer(event), ...pointer, button, pressure: this.buttons ? 0.5 : 0 };
    const detail = this.lastPress.count;
    target.dispatchEvent(new PointerEvent(`pointer${event.action}`, init));
    const mouse = new MouseEvent(`mouse${event.action}`, { ...init, detail, cancelable: true });
    target.dispatchEvent(mouse);
    if (event.action === "down") {
      if (!mouse.defaultPrevented) this.moveFocus(target);
      this.slide(target, at.x);
      if (event.button === "right") {
        this.overlay.menuAt = at;
        target.dispatchEvent(new MouseEvent("contextmenu", { ...init, detail }));
      }
      return;
    }
    if (target !== over) return;
    target.dispatchEvent(new MouseEvent("click", { ...init, detail }));
    if (detail === 2) target.dispatchEvent(new MouseEvent("dblclick", { ...init, detail }));
  }

  // A press moves the focus as in a browser, to the nearest focusable element at or around
  // the press: a text input such as the color picker's hex code, a button, or for the canvas
  // Excalidraw's container, which Excalidraw's copy and paste handlers ask to have focus.
  private moveFocus(target: Element): void {
    const focusable = target.closest("input, textarea, button, select, [tabindex]");
    if (
      focusable instanceof this.window.HTMLElement &&
      focusable !== this.window.document.activeElement
    ) {
      focusable.focus();
    }
  }

  // A press or drag on a range input (the opacity slider) sets its value from the pointer, as a
  // browser does, with the input event React listens for.
  private slide(target: Element, x: number): void {
    if (!(target instanceof this.window.HTMLInputElement) || target.type !== "range") return;
    const box = this.overlay.boxOf(target);
    if (!box) return;
    const [min, max, step] = [target.min, target.max, target.step].map(Number) as [
      number,
      number,
      number,
    ];
    const share = Math.min(1, Math.max(0, (x - box.x - 8) / (box.width - 16)));
    const value = min + Math.round((share * (max - min)) / (step || 1)) * (step || 1);
    if (Number(target.value) === value) return;
    // React keeps its own copy of an input's value, so set it the way the browser does.
    const setter = Object.getOwnPropertyDescriptor(
      this.window.HTMLInputElement.prototype,
      "value",
    )?.set;
    setter?.call(target, `${value}`);
    target.dispatchEvent(new this.window.Event("input", { bubbles: true }));
    target.dispatchEvent(new this.window.Event("change", { bubbles: true }));
  }

  private key(event: Extract<InputEvent, { kind: "key" }>): void {
    const { document, KeyboardEvent } = this.window;
    const target = document.activeElement ?? document.body;
    const mods = keyMods(event);
    if (event.swallowed) {
      // An input method took the press and kitty sent only the release. A Ctrl or Cmd shortcut
      // still acts, as in a browser, so press it first; any other key was the input method's.
      if (!(mods.ctrl || mods.meta)) return;
      this.key({ ...event, action: "down", text: "", swallowed: undefined });
    }
    const key = domKey(event);
    const unhandled = target.dispatchEvent(
      new KeyboardEvent(event.action === "down" ? "keydown" : "keyup", {
        ...modifierFlags(mods),
        key,
        code: domCode(event.key),
        repeat: event.repeat ?? false,
        bubbles: true,
        cancelable: true,
        composed: true,
      }),
    );
    if (event.action !== "down" || !unhandled) return;
    if (this.editable(target)) {
      editText(target, key, mods);
      this.repaintScene();
      return;
    }
    // A browser turns the copy, cut, and paste shortcuts into clipboard events, which
    // Excalidraw listens for. Pastes read this editor's clipboard; see stubBrowser().
    const command = process.platform === "darwin" ? mods.meta : mods.ctrl;
    const action = { c: "copy", x: "cut", v: "paste" }[key.toLowerCase()];
    if (command && action) {
      const data = new this.window.DataTransfer();
      if (action === "paste") data.setData("text/plain", this.clipboard.text);
      const init = { clipboardData: data, bubbles: true, cancelable: true };
      target.dispatchEvent(new this.window.ClipboardEvent(action, init));
    }
  }

  private editable(element: Element): element is HTMLTextAreaElement | HTMLInputElement {
    const { HTMLTextAreaElement, HTMLInputElement } = this.window;
    return (
      element instanceof HTMLTextAreaElement ||
      (element instanceof HTMLInputElement && ["text", "search"].includes(element.type))
    );
  }

  private text(event: Extract<InputEvent, { kind: "text" }>): void {
    const { document } = this.window;
    const area = document.activeElement;
    const paste = () => {
      const data = new this.window.DataTransfer();
      data.setData("text/plain", event.text);
      const init = { clipboardData: data, bubbles: true, cancelable: true };
      return (area ?? document).dispatchEvent(new this.window.ClipboardEvent("paste", init));
    };
    if (area && this.editable(area)) {
      if (!event.paste || paste()) {
        replaceText(area, event.text, event.paste ? "insertFromPaste" : "insertText");
        this.repaintScene();
      }
    } else if (event.paste) {
      paste();
    }
  }

  private repaintScene(): void {
    this.sceneDirty = true;
    this.queueFlush();
  }

  // The CSS cursor a browser would show under the pointer. Excalidraw sets the canvas's, and
  // custom image cursors, such as the eraser's, fall back to the keyword after them.
  pointerShape(): string {
    const at = this.pointerAt;
    if (!at) return "default";
    if (this.textIndexAt(at, false) !== undefined) return "text";
    const element = this.overlay.elementAt(at.x, at.y);
    if (element) {
      if (element.matches("textarea, input:not([type]), input[type=text], input[type=search]"))
        return "text";
      return element.closest(
        "button, label, a, [role=button], [role=menuitem], input[type=radio], input[type=checkbox]",
      )
        ? "pointer"
        : "default";
    }
    const css = this.canvas().style.cursor.split(",").at(-1)?.trim() ?? "";
    return css === "" || css === "auto" ? "default" : css;
  }

  // In a browser these go to the textarea over the text being edited, not to Excalidraw: a press
  // places the caret, a drag selects, and a double-click selects a word.
  private pressText(at: { x: number; y: number }): boolean {
    const area = this.window.document.activeElement;
    const index = this.textIndexAt(at, false);
    if (!(area instanceof this.window.HTMLTextAreaElement) || index === undefined) return false;
    if (this.lastPress.count === 2) {
      area.setSelectionRange(...wordAround(area.value, index));
      this.textPress = {};
    } else {
      area.setSelectionRange(index, index);
      this.textPress = { anchor: index };
    }
    this.repaintScene();
    return true;
  }

  private selectTo(at: { x: number; y: number }): void {
    const area = this.window.document.activeElement;
    const index = this.textIndexAt(at, true);
    const anchor = this.textPress?.anchor;
    if (
      !(area instanceof this.window.HTMLTextAreaElement) ||
      index === undefined ||
      anchor === undefined
    )
      return;
    area.setSelectionRange(
      Math.min(anchor, index),
      Math.max(anchor, index),
      index < anchor ? "backward" : "forward",
    );
    this.repaintScene();
  }

  // The textarea index nearest a point in CSS pixels on the text being edited. Outside the
  // text's box it is undefined, or with clamp the nearest index on its edge, as a drag selects.
  private textIndexAt(at: { x: number; y: number }, clamp: boolean): number | undefined {
    const area = this.window.document.activeElement;
    const editing = this.window.tui?.editingText();
    if (!(area instanceof this.window.HTMLTextAreaElement) || !editing) return undefined;
    const { element, zoom, scrollX, scrollY } = editing;
    const dx = at.x / zoom - scrollX - (element.x + element.width / 2);
    const dy = at.y / zoom - scrollY - (element.y + element.height / 2);
    const [cos, sin] = [Math.cos(-element.angle), Math.sin(-element.angle)];
    let x = dx * cos - dy * sin + element.width / 2;
    let y = dx * sin + dy * cos + element.height / 2;
    const inside = x >= 0 && y >= 0 && x <= element.width && y <= element.height;
    if (!inside && !clamp) return undefined;
    x = Math.min(Math.max(x, 0), element.width);
    y = Math.min(Math.max(y, 0), element.height - 1);
    const context = this.composite;
    context.save();
    const lines = textLines(context, element, area.style.fontFamily);
    const line =
      lines[Math.min(lines.length - 1, Math.floor(y / (element.fontSize * element.lineHeight)))];
    let nearest = 0;
    if (line) {
      let distance = Number.POSITIVE_INFINITY;
      for (let i = 0; i <= line.text.length; i++) {
        if (/[\uDC00-\uDFFF]/.test(line.text[i] ?? "")) continue;
        const gap = Math.abs(line.left + context.measureText(line.text.slice(0, i)).width - x);
        if (gap < distance) [nearest, distance] = [line.start + i, gap];
      }
    }
    context.restore();
    return unwrappedIndex(area.value, element.text, nearest);
  }

  // jsdom draws no textarea, so the caret and selection a browser shows over the text being edited
  // are drawn here, laid out as Excalidraw lays out the element's lines so they line up with the
  // text. See "Editing text" in docs/architecture.md.
  private drawCaretAndSelection(context: CanvasRenderingContext2D): void {
    this.caretAt = undefined;
    const area = this.window.document.activeElement;
    const editing = this.window.tui?.editingText();
    if (!(area instanceof this.window.HTMLTextAreaElement) || !editing) return;
    const { element, zoom, scrollX, scrollY } = editing;
    const [start, end] = [area.selectionStart, area.selectionEnd].map((at) =>
      wrappedIndex(area.value, element.text, at),
    ) as [number, number];
    const lineHeight = element.fontSize * element.lineHeight;
    const scale = (this.size.frameScale ?? this.size.scale) * zoom;
    context.save();
    context.setTransform(scale, 0, 0, scale, 0, 0);
    context.translate(
      element.x + element.width / 2 + scrollX,
      element.y + element.height / 2 + scrollY,
    );
    context.rotate(element.angle);
    context.translate(-element.width / 2, -element.height / 2);
    context.fillStyle = element.strokeColor;
    for (const { start: lineStart, text: line, left, top } of textLines(
      context,
      element,
      area.style.fontFamily,
    )) {
      const lineEnd = lineStart + line.length;
      const x = (at: number) => left + context.measureText(line.slice(0, at - lineStart)).width;
      if (start === end && start >= lineStart && start <= lineEnd) {
        context.fillRect(x(start), top, 1, lineHeight);
        const m = context.getTransform();
        const [cx, cy] = [x(start), top + lineHeight / 2];
        this.caretAt = { x: m.a * cx + m.c * cy + m.e, y: m.b * cx + m.d * cy + m.f };
      } else if (start < end && start <= lineEnd && end >= lineStart) {
        // The selection's color sits behind the text, like a browser's: multiply darkens
        // the paper and keeps the dark text. The dark theme's filter comes after.
        context.globalCompositeOperation = "multiply";
        context.fillStyle = "#b3d7ff";
        const from = x(Math.max(start, lineStart));
        context.fillRect(from, top, x(Math.min(end, lineEnd)) - from, lineHeight);
      }
    }
    context.restore();
  }
}

// Excalidraw's dark theme is the CSS filter invert(93%) hue-rotate(180deg) on its canvases.
// Apply the same color matrix to the pixels, in sRGB as Chrome does. invert(a) maps c to
// a + (1 - 2a) c, and the hue-rotate rows each sum to 1.
const HUE_180 = [
  [-0.574, 1.43, 0.144],
  [0.426, 0.43, 0.144],
  [0.426, 1.43, -0.856],
] as const;
const ZEROS = Buffer.alloc(4096);
function darken(rgba: Buffer): Buffer {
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

// shortcut: no word-wise moves or deletes (Alt or Ctrl with an arrow or Backspace), and no
// textarea undo; add them if people miss them.
function editText(area: HTMLTextAreaElement | HTMLInputElement, key: string, mods: Mods): void {
  const { value } = area;
  const start = area.selectionStart ?? 0;
  const end = area.selectionEnd ?? 0;
  const backward = area.selectionDirection === "backward";
  const anchor = backward ? end : start;
  const focus = backward ? start : end;
  const command = mods.ctrl || mods.meta;
  const lineStart = (at: number) => value.lastIndexOf("\n", at - 1) + 1;
  const lineEnd = (at: number) => {
    const newline = value.indexOf("\n", at);
    return newline === -1 ? value.length : newline;
  };
  const column = focus - lineStart(focus);
  const to = (() => {
    switch (key) {
      case "ArrowLeft":
        return start !== end && !mods.shift ? start : previous(value, focus);
      case "ArrowRight":
        return start !== end && !mods.shift ? end : next(value, focus);
      case "ArrowUp": {
        const above = lineStart(focus) - 1;
        return above < 0 ? 0 : Math.min(lineStart(above) + column, above);
      }
      case "ArrowDown": {
        const below = lineEnd(focus) + 1;
        return below > value.length ? value.length : Math.min(below + column, lineEnd(below));
      }
      case "Home":
        return lineStart(focus);
      case "End":
        return lineEnd(focus);
    }
  })();
  if (to !== undefined) {
    if (!mods.shift) area.setSelectionRange(to, to);
    else if (to < anchor) area.setSelectionRange(to, anchor, "backward");
    else area.setSelectionRange(anchor, to, "forward");
  } else if (key.toLowerCase() === "a" && command) {
    area.setSelectionRange(0, value.length);
  } else if (key === "Enter" && !command) {
    if (area.tagName === "TEXTAREA") replaceText(area, "\n", "insertLineBreak");
  } else if (key === "Backspace" || key === "Delete") {
    if (start === end) {
      const [from, to] =
        key === "Backspace" ? [previous(value, start), start] : [end, next(value, end)];
      if (from === to) return;
      area.setSelectionRange(from, to);
    }
    replaceText(area, "", key === "Backspace" ? "deleteContentBackward" : "deleteContentForward");
  } else if ([...key].length === 1 && !command) {
    replaceText(area, key, "insertText");
  }
}

// Replace the textarea's selection with text, with the beforeinput and input events a browser
// sends. Excalidraw updates the text element on input.
function replaceText(
  area: HTMLTextAreaElement | HTMLInputElement,
  text: string,
  inputType: string,
): void {
  const { InputEvent } = area.ownerDocument.defaultView as unknown as typeof globalThis;
  const init = { inputType, data: text || null, bubbles: true };
  if (!area.dispatchEvent(new InputEvent("beforeinput", { ...init, cancelable: true }))) return;
  area.setRangeText(text, area.selectionStart ?? 0, area.selectionEnd ?? 0, "end");
  area.dispatchEvent(new InputEvent("input", init));
}

// The positions one character before and after at, keeping a surrogate pair (an emoji, a rare
// CJK character) together.
function previous(value: string, at: number): number {
  return Math.max(0, at - ((value.codePointAt(at - 2) ?? 0) > 0xffff ? 2 : 1));
}
function next(value: string, at: number): number {
  return Math.min(value.length, at + ((value.codePointAt(at) ?? 0) > 0xffff ? 2 : 1));
}

// Where a position in the textarea's value falls in the text element's text, which is the
// same text with line breaks added where Excalidraw wraps it to fit its container. A wrap may
// also take the place of a space.
export function wrappedIndex(value: string, wrapped: string, at: number): number {
  let index = 0;
  for (let i = 0; i < at && index < wrapped.length; i++) {
    if (wrapped[index] === "\n" && value[i] !== "\n" && value[i] !== " ") i--;
    index++;
  }
  return index;
}

// wrappedIndex's inverse: the textarea index for a position in the wrapped text.
export function unwrappedIndex(value: string, wrapped: string, at: number): number {
  let [low, high] = [0, value.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (wrappedIndex(value, wrapped, middle) < at) low = middle + 1;
    else high = middle;
  }
  return low;
}

// The word, or run of spaces or punctuation, around index, as a double-click selects it.
export function wordAround(text: string, index: number): [number, number] {
  for (const { index: start, segment } of new Intl.Segmenter(undefined, {
    granularity: "word",
  }).segment(text)) {
    if (index < start + segment.length || start + segment.length === text.length)
      return [start, start + segment.length];
  }
  return [index, index];
}

type TextElement = {
  text: string;
  fontSize: number;
  lineHeight: number;
  width: number;
  textAlign: string;
};

// The lines of a text element as Excalidraw draws them, with each line's first index, its left
// edge for the alignment, and its top, in the element's own units. It sets context's font.
function textLines(context: CanvasRenderingContext2D, element: TextElement, fontFamily: string) {
  // This canvas is not one of Excalidraw's, so its font names are not expanded for it.
  context.font = expandFont(`${element.fontSize}px ${fontFamily}`);
  loadGlyphs(element.text);
  let start = 0;
  return element.text.split("\n").map((text, index) => {
    const width = context.measureText(text).width;
    const left = { left: 0, center: (element.width - width) / 2, right: element.width - width }[
      element.textAlign as "left" | "center" | "right"
    ];
    const line = {
      start,
      text,
      left: left ?? 0,
      top: index * element.fontSize * element.lineHeight,
    };
    start += text.length + 1;
    return line;
  });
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

type Clipboard = { text: string; onCopy?: (text: string) => void };

type Page = {
  window: DOMWindow;
  scheduler: Scheduler;
  size: Viewport;
  composite: CanvasRenderingContext2D;
  dark: boolean;
  overlay: Overlay;
  clipboard: Clipboard;
  onPaint(listener: () => void): void;
  saveCode(): void;
};

async function openPage(options: EditorOptions): Promise<Page> {
  let jsdom: typeof import("jsdom");
  let canvas: typeof import("@napi-rs/canvas");
  try {
    [jsdom, canvas] = await Promise.all([import("jsdom"), import("@napi-rs/canvas")]);
  } catch (error) {
    throw new Error(
      `excalidraw-tui needs the jsdom and @napi-rs/canvas packages (${(error as Error).message.split("\n")[0]}). ` +
        "Reinstall excalidraw-tui; @napi-rs/canvas has prebuilt binaries for macOS, Linux, and Windows.",
    );
  }
  // Each frame reads a new pixel buffer of width x height x 4 bytes, outside V8's heap. By
  // default V8 runs a full garbage collection after every 64 MB of such memory, which here
  // means every few frames, and marking Excalidraw's heap took more CPU than drawing.
  // Counting that memory in V8's global heap limit halved the CPU time of a drag.
  if (countsFrameMemory) setFlagsFromString("--external-memory-accounted-in-global-limit");
  // Draw text with the system's own font renderer, as Chrome does (CoreText on macOS), rather
  // than the same FreeType pixels on every system. Compared with Chrome, the share of canvas
  // pixels that differ in a text drawing dropped from 1.2% to 0.09%; see docs/parity.md.
  canvas.setTextRenderer("system");
  registerFonts(canvas, join(options.webDir, "fonts"));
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
  const clipboard: Clipboard = { text: "" };
  stubBrowser(window, size, clipboard);
  const composite = window.document.createElement("canvas").getContext("2d");
  if (!composite) throw new Error("@napi-rs/canvas did not create a canvas.");
  const paintListeners: (() => void)[] = [];
  Object.assign(window, { Path2D: canvas.Path2D, Image: dataImage(canvas) });
  watchPaint(window, () => {
    for (const listener of paintListeners) listener();
  });
  Object.assign(window, {
    __scene: options.scene,
    __view: { transparent: options.transparent ?? false, theme: options.theme ?? "light" },
    __mouseCellSize: options.viewport.mouseCellSize ?? 0,
  });
  // V8 checks that cached code matches the source and its own version, and rejects it if not.
  const dir = cacheDir();
  const cache = dir && join(dir, "main.js.v8");
  let cachedData: Buffer | undefined;
  try {
    cachedData = cache ? readFileSync(cache) : undefined;
  } catch {}
  const source = readFileSync(join(options.webDir, "main.js"), "utf8");
  const script = new Script(source, { filename: "main.js", cachedData });
  script.runInContext(dom.getInternalVMContext());
  return {
    window,
    scheduler,
    size,
    composite,
    clipboard,
    dark: options.theme === "dark",
    overlay: new Overlay(window, size, options.theme === "dark", {
      Image: canvas.Image,
      layer: canvas.createCanvas(1, 1),
    }),
    onPaint: (listener) => paintListeners.push(listener),
    // After the first frame, so the cache also holds the functions compiled to draw it.
    saveCode() {
      if (!cache || (cachedData && !script.cachedDataRejected)) return;
      try {
        writeFileSync(`${cache}.${process.pid}`, script.createCachedData());
        renameSync(`${cache}.${process.pid}`, cache);
      } catch {}
    },
  };
}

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
      const font = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(context), "font");
      let asked = "10px sans-serif";
      Object.defineProperty(context, "font", {
        get: () => asked,
        set(this: unknown, value: string) {
          asked = value;
          font?.set?.call(this, expandFont(value));
        },
      });
      for (const name of ["fillText", "strokeText", "measureText"]) {
        const draw = context[name] as (text: string, ...a: unknown[]) => unknown;
        context[name] = function (this: unknown, text: string, ...a: unknown[]) {
          loadGlyphs(String(text));
          return draw.call(this, text, ...a);
        };
      }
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

function stubBrowser(window: DOMWindow, size: Viewport, clipboard: Clipboard): void {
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
  // Nothing scrolls without layout. Excalidraw's font list scrolls the chosen font into view.
  window.Element.prototype.scrollIntoView = () => {};
  define(window.HTMLElement.prototype, {
    offsetWidth: () => size.width,
    clientWidth: () => size.width,
    offsetHeight: () => size.height,
    clientHeight: () => size.height,
  });
  define(window, {
    innerWidth: () => size.width,
    innerHeight: () => size.height,
    devicePixelRatio: () => size.frameScale ?? size.scale,
  });
  // Excalidraw picks Cmd or Ctrl for its shortcuts from the platform, as in Chrome.
  const platform = { darwin: "MacIntel", win32: "Win32" }[process.platform as string] ?? "Linux";
  define(window.navigator, {
    platform: () => platform,
    // Excalidraw copies with writeText and pastes from its context menu with readText. Reading
    // the system clipboard would need the terminal to ask the user each time, so a paste from
    // the menu gets what this editor copied last; a paste through the terminal brings any text.
    clipboard: () => ({
      writeText: async (text: string) => {
        clipboard.text = text;
        clipboard.onCopy?.(text);
      },
      readText: async () => clipboard.text,
    }),
  });
  const media = { matches: false, addListener() {}, removeListener() {} };
  Object.assign(window, {
    matchMedia: (query: string) => ({ ...media, media: query, ...noListeners }),
    ResizeObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
    // Fonts come from registerFonts, so a FontFace only has to say it loaded.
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
    // Excalidraw reads a paste from the ClipboardEvent's DataTransfer.
    DataTransfer: class {
      files = [];
      items = [];
      private data = new Map<string, string>();
      get types() {
        return [...this.data.keys()];
      }
      getData(type: string) {
        return this.data.get(type) ?? "";
      }
      setData(type: string, value: string) {
        this.data.set(type, value);
      }
    },
    ClipboardEvent: class extends window.Event {
      clipboardData: unknown;
      constructor(type: string, init: EventInit & { clipboardData?: unknown } = {}) {
        super(type, init);
        this.clipboardData = init.clipboardData ?? null;
      }
    },
    // Nothing leaves the machine. jsdom has no fetch and loads no images, styles, scripts,
    // or frames unless asked; these are the two ways left to reach the network.
    XMLHttpRequest: blocked("XMLHttpRequest"),
    WebSocket: blocked("WebSocket"),
  });
  // With no layout, the pointer is always over Excalidraw's canvas.
  window.document.elementFromPoint = () => window.document.querySelector("canvas.interactive");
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

// The page's Image: jsdom's never loads, so Excalidraw would wait forever for a drawing's
// images. It decodes only base64 data: URLs, which is how Excalidraw stores images, since
// napi's Image would also read a file path or URL from a drawing someone sent.
function dataImage(canvas: typeof import("@napi-rs/canvas")) {
  const Base = canvas.Image as unknown as new () => { naturalWidth: number };
  return class extends Base {
    #src = "";
    #handlers: { load?: (() => void) | null; error?: ((error: unknown) => void) | null } = {};
    // napi decodes now or later and calls these when it is done. It may call them inside the
    // src setter, where reading the image throws, so they hand off to the page's handlers on
    // the next turn of the event loop.
    #loaded = () => setTimeout(() => this.#handlers.load?.());
    #failed = (error: unknown) => setTimeout(() => this.#handlers.error?.(error));
    get onload() {
      return this.#loaded;
    }
    set onload(handler: (() => void) | null) {
      this.#handlers.load = handler;
    }
    get onerror() {
      return this.#failed;
    }
    set onerror(handler: ((error: unknown) => void) | null) {
      this.#handlers.error = handler;
    }
    get src() {
      return this.#src;
    }
    set src(value: string) {
      this.#src = String(value);
      const header = /^data:[^,]*;base64,/.exec(this.#src);
      if (!header) {
        this.#failed(new Error("only base64 data: URLs load"));
        return;
      }
      Reflect.set(
        Base.prototype,
        "src",
        Buffer.from(this.#src.slice(header[0].length), "base64"),
        this,
      );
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

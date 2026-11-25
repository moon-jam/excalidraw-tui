import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setFlagsFromString } from "node:v8";
import type { DOMWindow } from "jsdom";
import { expandFont, registerFonts } from "./fonts.ts";
import { changedRect, crop, type Rect } from "./frames.ts";
import { countPress, type InputEvent, type Mods, type Press } from "./input.ts";
import type { Scene } from "./scene.ts";
import { Overlay } from "./ui.ts";

// Size of the editor page in CSS pixels. scale is the device pixel ratio, so frames come
// out at width * scale by height * scale, matching the terminal's pixels.
export type Viewport = { width: number; height: number; scale: number };

export type EditorOptions = {
  scene: Scene | null;
  viewport: Viewport;
  webDir: string;
  // Draw no background, so kitty shows the terminal's own background behind the drawing.
  transparent?: boolean;
  theme?: "light" | "dark";
};

// A picture for the terminal, raw 8-bit RGBA with straight alpha, for one of two kitty images:
// the drawing, and the controls above it. With rect, data holds only that rectangle of the
// image, to overwrite in the image kitty already has.
export type Frame = {
  layer: "scene" | "controls";
  width: number;
  height: number;
  rect?: Rect;
  data: Buffer;
};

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
// in a jsdom window, and @napi-rs/canvas draws its canvases. Input arrives as DOM events, and
// frames are the canvases' pixels, so no browser and no PNG encoding is involved.
export class Editor {
  private window: DOMWindow;
  private scheduler: Scheduler;
  private size: Viewport;
  // Not watched for paint, since compositing is not a change.
  private composite: CanvasRenderingContext2D;
  private dark: boolean;
  private frameListener?: (frame: Frame) => void;
  // What kitty shows now: the drawing (image 1) and the controls above it (image 2).
  private lastScene?: { pixels: Buffer; width: number; height: number };
  private lastControls?: Buffer;
  private dirty = true;
  private flushQueued = false;
  private buttons = 0;
  private lastPress: Press = { button: "", x: 0, y: 0, at: 0, count: 0 };
  private overlay: Overlay;
  private clipboard: Clipboard;
  // The element a press went to, which gets the moves and the release until the button comes
  // up, as with pointer capture.
  private pressed?: Element;
  // The middle of the text caret in the frame's pixels, while text is being edited.
  private caretAt?: { x: number; y: number };

  private constructor(page: Page) {
    this.window = page.window;
    this.scheduler = page.scheduler;
    this.size = page.size;
    this.composite = page.composite;
    this.dark = page.dark;
    this.overlay = page.overlay;
    this.clipboard = page.clipboard;
    page.onPaint(() => {
      this.dirty = true;
      this.queueFlush();
    });
    // Excalidraw's controls are HTML, so a change to the HTML is a change to the picture.
    new this.window.MutationObserver(() => {
      this.overlay.invalidate();
      this.repaint();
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
    const editor = new Editor(page);
    await editor.settle();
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

  // The drawing as a PNG at scale, with its background, drawn by Excalidraw's own export.
  async exportPng(scale: number): Promise<Buffer> {
    const png = await this.window.tui?.exportPng(scale);
    if (!png) throw new Error("The editor is gone, so there is nothing to export.");
    return Buffer.from(png);
  }

  async onFrame(listener: (frame: Frame) => void): Promise<void> {
    this.frameListener = listener;
    this.lastScene = undefined;
    this.lastControls = undefined;
    this.dirty = true;
    this.queueFlush();
    await this.settle();
  }

  async resize(viewport: Viewport): Promise<void> {
    Object.assign(this.size, viewport);
    // The terminal cleared its images, so the next frames must be whole ones.
    this.lastScene = undefined;
    this.lastControls = undefined;
    this.overlay.forgetPainted();
    this.window.dispatchEvent(new this.window.Event("resize"));
    // Send the frames even when the size did not change and nothing repaints.
    this.dirty = true;
    this.queueFlush();
    await this.settle();
  }

  async input(event: InputEvent): Promise<void> {
    switch (event.kind) {
      case "mouse":
        this.mouse(event);
        break;
      case "wheel":
        if (
          this.overlay.scroll(
            event.x / this.size.scale,
            event.y / this.size.scale,
            event.dy * WHEEL_STEP,
          )
        ) {
          this.repaint();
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

  // Where the text caret is in the frame's pixels, or undefined when no text is being edited.
  caret(): { x: number; y: number } | undefined {
    return this.caretAt;
  }

  onClipboard(listener: (text: string) => void): void {
    this.clipboard.onCopy = listener;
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

  // Draw Excalidraw's canvases onto one, bottom first, and send kitty what changed: only the
  // changed rectangle of the drawing, and the controls only when they were redrawn. Writing
  // the whole 2394x1560 drawing took about 10 ms a frame; a drag usually changes a fraction.
  private flush(): void {
    if (!this.dirty || !this.frameListener) return;
    this.dirty = false;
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
    this.drawCaret(scene);
    const { data } = scene.getImageData(0, 0, width, height);
    const pixels = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    // Excalidraw's dark theme is a CSS filter on its canvases, which jsdom does not apply.
    // Skia's ctx.filter took about 35 ms a frame, so darken() applies the same color matrix.
    if (this.dark) darken(pixels);
    this.sendScene(pixels, width, height);
    const controls = this.overlay.render(this.size.scale);
    if (controls) this.sendControls(controls);
  }

  private sendScene(pixels: Buffer, width: number, height: number): void {
    const last = this.lastScene;
    this.lastScene = { pixels, width, height };
    if (!last || last.width !== width || last.height !== height) {
      this.frameListener?.({ layer: "scene", data: pixels, width, height });
      return;
    }
    const rect = changedRect(last.pixels, pixels, width, height);
    if (!rect) return;
    const data = crop(pixels, width, rect);
    this.frameListener?.({ layer: "scene", data, width, height, rect });
  }

  private sendControls(layer: { width: number; height: number; getContext(type: "2d"): unknown }) {
    const { width, height } = layer;
    const context = layer.getContext("2d") as CanvasRenderingContext2D;
    const { data } = context.getImageData(0, 0, width, height);
    const pixels = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    if (this.lastControls?.equals(pixels)) return;
    this.lastControls = pixels;
    this.frameListener?.({ layer: "controls", data: pixels, width, height });
  }

  private canvas(): HTMLCanvasElement {
    const canvas = this.window.document.querySelector<HTMLCanvasElement>("canvas.interactive");
    if (!canvas) throw new Error("The editor has no canvas.");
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

  // Send what a browser sends for a mouse action to the element under the pointer, which is
  // one of Excalidraw's controls or else the canvas: pointer events, then mouse events, then a
  // click and, for a second click in place, a dblclick. A right press also opens the context
  // menu, as on macOS.
  private mouse(event: Extract<InputEvent, { kind: "mouse" }>): void {
    const canvas = this.canvas();
    const { PointerEvent, MouseEvent } = this.window;
    const at = { x: event.x / this.size.scale, y: event.y / this.size.scale };
    // While the eye dropper picks a color, Excalidraw's backdrop over everything takes the mouse.
    const backdrop = this.window.document.querySelector(".excalidraw-eye-dropper-backdrop");
    const over = backdrop ?? this.overlay.elementAt(at.x, at.y) ?? canvas;
    const target = this.pressed ?? over;
    const pointer = { pointerId: 1, pointerType: "mouse", isPrimary: true };
    if (event.action === "move") {
      if (this.overlay.hover(at.x, at.y)) this.repaint();
      const init = { ...this.pointer(event), ...pointer, pressure: this.buttons ? 0.5 : 0 };
      target.dispatchEvent(new PointerEvent("pointermove", init));
      target.dispatchEvent(new MouseEvent("mousemove", init));
      if (this.buttons) this.slide(target, at.x);
      return;
    }
    const { button, bit } = BUTTONS[event.button];
    if (event.action === "down") {
      this.lastPress = countPress(this.lastPress, event, Date.now(), 5 * this.size.scale);
      this.buttons |= bit;
      this.pressed = target;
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
    // A click goes where both the press and the release were.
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

  // Send the keyboard event to the focused element. In the textarea Excalidraw edits text in,
  // a key the page did not handle then does what it does in a browser's textarea.
  private key(event: Extract<InputEvent, { kind: "key" }>): void {
    const { document, KeyboardEvent } = this.window;
    const target = document.activeElement ?? document.body;
    const mods = keyMods(event);
    if (event.swallowed) {
      // An input method took the press and kitty sent only the release. While text is edited,
      // the input method used the key to compose, so drop it. Otherwise, and for Ctrl or Cmd
      // shortcuts, press the key first, as it was pressed.
      if (!(mods.ctrl || mods.meta) && this.editable(target)) return;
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
      this.repaint();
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

  // A text field the keys type into: the textarea Excalidraw edits text in, or an input such
  // as the color picker's hex code.
  private editable(element: Element): element is HTMLTextAreaElement | HTMLInputElement {
    const { HTMLTextAreaElement, HTMLInputElement } = this.window;
    return (
      element instanceof HTMLTextAreaElement ||
      (element instanceof HTMLInputElement && ["text", "search"].includes(element.type))
    );
  }

  // A paste or IME commit goes into the text being edited. A paste outside text editing goes
  // to Excalidraw, which adds it as a text element, or as shapes when it holds Excalidraw's
  // clipboard JSON.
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
        this.repaint();
      }
    } else if (event.paste) {
      paste();
    }
  }

  // Send a new frame although no canvas changed, as when only the caret moved.
  private repaint(): void {
    this.dirty = true;
    this.queueFlush();
  }

  // A browser draws the caret and the selected text of the textarea Excalidraw edits text in.
  // The canvas shows the text itself (see PATCHES in scripts/build.ts), so draw the
  // caret and the selection over it, placed the way Excalidraw places each line of a text
  // element: lines lineHeight apart, aligned within the element's width, then rotated, scrolled,
  // and zoomed with the element.
  private drawCaret(context: CanvasRenderingContext2D): void {
    this.caretAt = undefined;
    const area = this.window.document.activeElement;
    const editing = this.window.tui?.editingText();
    if (!(area instanceof this.window.HTMLTextAreaElement) || !editing) return;
    const { element, zoom, scrollX, scrollY } = editing;
    const [start, end] = [area.selectionStart, area.selectionEnd].map((at) =>
      wrappedIndex(area.value, element.text, at),
    ) as [number, number];
    const lineHeight = element.fontSize * element.lineHeight;
    const scale = this.size.scale * zoom;
    context.save();
    context.setTransform(scale, 0, 0, scale, 0, 0);
    context.translate(
      element.x + element.width / 2 + scrollX,
      element.y + element.height / 2 + scrollY,
    );
    context.rotate(element.angle);
    context.translate(-element.width / 2, -element.height / 2);
    // This canvas is not one of Excalidraw's, so its font names are not expanded for it.
    context.font = expandFont(`${element.fontSize}px ${area.style.fontFamily}`);
    context.fillStyle = element.strokeColor;
    let lineStart = 0;
    for (const [index, line] of element.text.split("\n").entries()) {
      const lineEnd = lineStart + line.length;
      const width = context.measureText(line).width;
      const left = { left: 0, center: (element.width - width) / 2, right: element.width - width }[
        element.textAlign as "left" | "center" | "right"
      ];
      const x = (at: number) => left + context.measureText(line.slice(0, at - lineStart)).width;
      const top = index * lineHeight;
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
      lineStart = lineEnd + 1;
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

// What a key does in a browser's textarea, for the keys a text label needs: typing, Enter for
// a new line, Backspace and Delete, the arrows, Home and End, with Shift to select, and
// Cmd+A or Ctrl+A to select everything.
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

// What Excalidraw copies, for its own pastes and for the terminal to put on the system
// clipboard.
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
  setFlagsFromString("--external-memory-accounted-in-global-limit");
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
  });
  window.eval(readFileSync(join(options.webDir, "main.js"), "utf8"));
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
      const font = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(context), "font");
      let asked = "10px sans-serif";
      Object.defineProperty(context, "font", {
        get: () => asked,
        set(this: unknown, value: string) {
          asked = value;
          font?.set?.call(this, expandFont(value));
        },
      });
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
    devicePixelRatio: () => size.scale,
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
    #handlers: { load?: (() => void) | null; error?: ((error: Error) => void) | null } = {};
    // napi calls handlers it can see synchronously inside the src setter, where reading the
    // image throws, so it sees none and this class calls them.
    get onload() {
      return null;
    }
    set onload(handler: (() => void) | null) {
      this.#handlers.load = handler;
    }
    get onerror() {
      return null;
    }
    set onerror(handler: ((error: Error) => void) | null) {
      this.#handlers.error = handler;
    }
    get src() {
      return this.#src;
    }
    set src(value: string) {
      this.#src = String(value);
      const header = /^data:[^,]*;base64,/.exec(this.#src);
      if (header) {
        try {
          const bytes = Buffer.from(this.#src.slice(header[0].length), "base64");
          Reflect.set(Base.prototype, "src", bytes, this);
        } catch {}
      }
      const loaded = header !== null && this.naturalWidth > 0;
      setTimeout(() =>
        loaded ? this.#handlers.load?.() : this.#handlers.error?.(new Error("not an image")),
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

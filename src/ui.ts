import type { Canvas, Image as CanvasImage, SKRSContext2D } from "@napi-rs/canvas";
import type { DOMWindow } from "jsdom";
import { expandFont, loadGlyphs } from "./fonts.ts";

// Excalidraw's controls are HTML: the toolbar, the properties panel, the zoom and undo buttons,
// the context menu, and the pickers they open. jsdom keeps that HTML but has no layout and draws
// nothing, so this file places each control where Excalidraw's CSS puts it on excalidraw.com and
// draws it with Excalidraw's own icons and colors. Each drawn control keeps the element it stands
// for, so a click on it goes to that element and Excalidraw handles it as in a browser: through
// its own actions, with undo.

export type Box = { x: number; y: number; width: number; height: number };
type Shadow = { y: number; blur: number; color: string };
type Icon = { svg: Element; color: string; fill?: string; size: number };
type Label = { value: string; font: string; color: string; x: number; y: number; align?: "center" };

type Item = {
  box: Box;
  element?: Element;
  fill?: string;
  hover?: string;
  radius?: number | number[];
  shadows?: Shadow[];
  border?: string;
  icon?: Icon;
  label?: Label;
  // The dark theme's color filter, which Excalidraw also applies to color swatches.
  filter?: string;
  checker?: boolean;
  arrow?: boolean;
  clip?: Box;
};

// Values from Excalidraw's CSS variables (dist/prod/index.css), resolved for each theme.
const THEMES = {
  light: {
    island: "#ffffff", // --island-bg-color
    text: "#1b1b1f", // --color-on-surface
    muted: "#b8b8b8", // --color-gray-40
    disabled: "#b8b8b8", // --color-disabled
    button: "#f2f2f7", // --button-bg in the properties panel: --color-surface-mid
    hover: "#f1f0ff", // --button-hover-bg
    selected: "#e0dfff", // --color-surface-primary-container
    onSelected: "#030064", // --color-on-primary-container
    footer: "#ececf4", // --color-surface-low
    divider: "#f1f0ff", // --default-border-color
    swatchBorder: "#d6d6d6", // --color-gray-30
    swatchActive: "#4a47b1", // --color-primary-darkest
    track: "hsl(240, 100%, 90%)", // --color-slider-track
    thumb: "#3d3d3d", // --color-slider-thumb
    menu: "#f1f3f5", // --popup-secondary-bg-color
    menuText: "#000000",
    menuBorder: "#adb5bd", // --button-gray-3
    menuSeparator: "#adb5bd",
    menuHover: "#339af0", // --select-highlight-color
    menuHoverText: "#ffffff", // --popup-bg-color
    input: "#ffffff", // --input-bg-color
    primary: "#6965db", // --color-primary
    listSelected: "#e3e2fe", // --color-primary-light
    dialogBorder: "#ebebeb", // --dialog-border-color: --color-gray-20
    filter: undefined,
  },
  dark: {
    island: "#232329",
    text: "#e3e3e8",
    muted: "#7a7a7a", // --color-gray-60
    disabled: "#5c5c5c",
    button: "#31303b", // --color-surface-high
    hover: "#363541",
    selected: "#403e6a",
    onSelected: "#e0dfff",
    footer: "#232329",
    divider: "#31303b",
    swatchBorder: "#d6d6d6",
    swatchActive: "#4a47b1",
    track: "hsl(244, 23%, 39%)",
    thumb: "#3d3d3d",
    menu: "#222222",
    menuText: "#ced4da", // --popup-text-color in the dark theme
    menuBorder: "#222222",
    menuSeparator: "#adb5bd",
    menuHover: "#339af0",
    menuHoverText: "#232329",
    input: "#121212",
    primary: "#a8a5ff",
    listSelected: "#4f4d6f",
    dialogBorder: "#3d3d3d", // --color-gray-80
    filter: "invert(93%) hue-rotate(180deg)",
  },
};
type Theme = (typeof THEMES)["light"] | (typeof THEMES)["dark"];

const FONT = "Assistant";
const ISLAND_SHADOW: Shadow[] = [
  { y: 0, blur: 0.931, color: "rgba(0, 0, 0, 0.17)" },
  { y: 0, blur: 3.127, color: "rgba(0, 0, 0, 0.08)" },
  { y: 7, blur: 14, color: "rgba(0, 0, 0, 0.05)" },
];
const MENU_SHADOW: Shadow[] = [{ y: 3, blur: 10, color: "rgba(0, 0, 0, 0.2)" }];
// The toolbar's tools in Excalidraw's order. Image insertion and the "More tools" menu are left
// out, since they need a file dialog or other dialogs this editor does not have.
const TOOLS = [
  "hand",
  "selection",
  "rectangle",
  "diamond",
  "ellipse",
  "arrow",
  "line",
  "freedraw",
  "text",
  "eraser",
];
// Context menu items that need what a terminal cannot give: an image on the clipboard, and the
// library, which this editor leaves out.
const HIDDEN_MENU_ITEMS = new Set(["copyAsPng", "copyAsSvg", "addToLibrary"]);

export class Overlay {
  menuAt = { x: 0, y: 0 };
  private items: Item[] = [];
  private stale = true;
  private hovered?: Element;
  private panelScroll = 0;
  private panelOverflow = 0;
  private listScroll = 0;
  private listOverflow = 0;
  private helpScroll = 0;
  private helpOverflow = 0;
  private icons = new Map<string, CanvasImage>();
  private window: DOMWindow;
  private size: { width: number; height: number };
  private theme: Theme;
  private measure: SKRSContext2D;
  private layer: Canvas;
  private layerDrawn = false;
  // What the layer shows, to skip repainting when Excalidraw's HTML changed but the controls
  // look the same, as at the start of every drag.
  private drawnSignature = "";
  private Image: typeof CanvasImage;

  constructor(
    window: DOMWindow,
    size: { width: number; height: number },
    dark: boolean,
    canvas: { Image: typeof CanvasImage; layer: Canvas },
  ) {
    this.window = window;
    this.size = size;
    this.theme = dark ? THEMES.dark : THEMES.light;
    this.Image = canvas.Image;
    this.layer = canvas.layer;
    this.measure = canvas.layer.getContext("2d");
  }

  invalidate(): void {
    this.stale = true;
  }

  forgetPainted(): void {
    this.stale = true;
    this.drawnSignature = "";
  }

  private layout(): Item[] {
    if (!this.stale) return this.items;
    this.stale = false;
    this.layerDrawn = false;
    const document = this.window.document;
    const { width, height } = this.size;
    const placed = [
      ...this.toolbar(document, width),
      ...this.panel(document, height),
      ...this.footer(document, height),
    ];
    this.items = [
      ...placed,
      ...this.popover(document, placed, height),
      ...this.contextMenu(document, width, height),
      ...this.eyeDropper(document),
      ...this.helpDialog(document, width, height),
    ];
    return this.items;
  }

  elementAt(x: number, y: number): Element | undefined {
    const items = this.layout();
    for (let index = items.length - 1; index >= 0; index--) {
      const item = items[index];
      if (item?.element && inside(item.box, x, y) && (!item.clip || inside(item.clip, x, y))) {
        return item.element;
      }
    }
    return undefined;
  }

  boxOf(element: Element): Box | undefined {
    return this.layout().find((item) => item.element === element)?.box;
  }

  hover(x: number, y: number): boolean {
    const element = this.elementAt(x, y);
    if (element === this.hovered) return false;
    this.hovered = element;
    this.stale = true;
    return true;
  }

  scroll(x: number, y: number, dy: number): boolean {
    if (this.window.document.querySelector(".HelpDialog")) {
      this.helpScroll = Math.max(0, Math.min(this.helpOverflow, this.helpScroll + dy));
      this.stale = true;
      return true;
    }
    const list = this.layout().find((item) =>
      item.element?.classList.contains("ScrollableList__wrapper"),
    );
    if (list && inside(list.box, x, y)) {
      this.listScroll = Math.max(0, Math.min(this.listOverflow, this.listScroll + dy));
      this.stale = true;
      return true;
    }
    const panel = this.layout().find((item) => item.element?.classList.contains("App-menu__left"));
    if (!panel || !inside(panel.box, x, y)) return this.elementAt(x, y) !== undefined;
    this.panelScroll = Math.max(0, Math.min(this.panelOverflow, this.panelScroll + dy));
    this.stale = true;
    return true;
  }

  render(scale: number): Canvas | undefined {
    const items = this.layout();
    const width = Math.round(this.size.width * scale);
    const height = Math.round(this.size.height * scale);
    if (this.layerDrawn && this.layer.width === width && this.layer.height === height) {
      return undefined;
    }
    this.layerDrawn = true;
    const signature = JSON.stringify([
      width,
      height,
      items.map((item) => ({
        ...item,
        element: undefined,
        hovered: item.element !== undefined && item.element === this.hovered,
        icon: item.icon && { ...item.icon, svg: item.icon.svg.outerHTML },
      })),
    ]);
    // Painting the shadows and reading the layer back took about 80 ms.
    if (signature === this.drawnSignature) return undefined;
    this.drawnSignature = signature;
    Object.assign(this.layer, { width, height });
    const layer = this.layer.getContext("2d");
    layer.clearRect(0, 0, width, height);
    for (const item of items) this.paint(layer, item, scale);
    return this.layer;
  }

  private paint(context: SKRSContext2D, item: Item, scale: number): void {
    const { box } = item;
    context.save();
    context.setTransform(scale, 0, 0, scale, 0, 0);
    if (item.clip) {
      context.beginPath();
      context.rect(item.clip.x, item.clip.y, item.clip.width, item.clip.height);
      context.clip();
    }
    if (item.filter) context.filter = item.filter;
    const fill = item.hover && this.hovered === item.element ? item.hover : item.fill;
    const shape = () => {
      context.beginPath();
      if (item.arrow) {
        context.moveTo(box.x + box.width, box.y);
        context.lineTo(box.x, box.y + box.height / 2);
        context.lineTo(box.x + box.width, box.y + box.height);
        context.closePath();
      } else {
        context.roundRect(box.x, box.y, box.width, box.height, item.radius ?? 0);
      }
    };
    for (const shadow of item.shadows ?? []) {
      // Shadows ignore the transform, so scale them by hand.
      context.shadowColor = shadow.color;
      context.shadowBlur = shadow.blur * scale;
      context.shadowOffsetY = shadow.y * scale;
      context.fillStyle = fill ?? "#000";
      shape();
      context.fill();
    }
    context.shadowColor = "transparent";
    if (fill) {
      context.fillStyle = fill;
      shape();
      context.fill();
    }
    if (item.checker) {
      context.save();
      shape();
      context.clip();
      context.fillStyle = "rgba(0, 0, 0, 0.08)";
      // Excalidraw's 16 pixel checker tile starts inside the 1 pixel border, centered upright.
      const left = box.x + 1;
      const top = box.y + 1 + (box.height - 2 - 16) / 2;
      for (let y = top - 16; y < box.y + box.height; y += 8) {
        for (let x = left; x < box.x + box.width; x += 8) {
          if ((Math.round((x - left) / 8) + Math.round((y - top) / 8)) % 2 === 0) {
            context.fillRect(x, y, 8, 8);
          }
        }
      }
      context.restore();
    }
    if (item.border) {
      context.strokeStyle = item.border;
      context.lineWidth = 1;
      context.beginPath();
      context.roundRect(box.x + 0.5, box.y + 0.5, box.width - 1, box.height - 1, item.radius ?? 0);
      context.stroke();
    }
    if (item.icon) {
      const { size } = item.icon;
      const image = this.raster(item.icon, scale);
      if (image) {
        const x = box.x + (box.width - size) / 2;
        const y = box.y + (box.height - size) / 2;
        context.drawImage(image, x, y, size, size);
      }
    }
    if (item.label) {
      const { label } = item;
      context.font = expandFont(label.font);
      context.fillStyle = label.color;
      context.textAlign = label.align ?? "left";
      context.textBaseline = "alphabetic";
      loadGlyphs(label.value);
      context.fillText(label.value, label.x, label.y);
    }
    context.restore();
  }

  // Excalidraw's icons are inline SVG that take their color from CSS, so set it on the SVG.
  private raster(icon: Icon, scale: number): CanvasImage | undefined {
    const pixels = Math.round(icon.size * scale);
    const markup = icon.svg.outerHTML;
    const key = `${icon.color} ${icon.fill} ${pixels} ${markup}`;
    let image = this.icons.get(key);
    if (!image) {
      const svg = icon.svg.cloneNode(true) as Element;
      svg.setAttribute("xmlns", "http://www.w3.org/2000/svg");
      svg.setAttribute("width", `${pixels}`);
      svg.setAttribute("height", `${pixels}`);
      svg.setAttribute("color", icon.color);
      if (icon.fill) svg.setAttribute("fill", icon.fill);
      // A CSS rotation on the icon (Excalidraw flips some arrowheads this way).
      const rotate = /rotate\((-?\d+)deg\)/.exec(svg.getAttribute("style") ?? "")?.[1];
      svg.removeAttribute("style");
      const source = rotate
        ? svg.outerHTML
            .replace(/>/, `><g transform="rotate(${rotate} ${viewCenter(svg)})">`)
            .replace(/<\/svg>$/, "</g></svg>")
        : svg.outerHTML;
      image = new this.Image();
      image.src = Buffer.from(source);
      this.icons.set(key, image);
    }
    return image.width ? image : undefined;
  }

  private text(value: string, font: string): number {
    this.measure.font = expandFont(font);
    loadGlyphs(value);
    return this.measure.measureText(value).width;
  }

  private toolbar(document: Document, width: number): Item[] {
    const bar = document.querySelector(".App-toolbar");
    if (!bar) return [];
    const t = this.theme;
    const tool = (testId: string) =>
      bar.querySelector(`[data-testid="toolbar-${testId}"]`)?.closest("label") ?? undefined;
    const lock = tool("lock");
    const tools = TOOLS.map(tool).filter((label) => label !== undefined);
    const islandWidth = 4 + 36 + 4 + 9 + 4 + tools.length * 40 - 4 + 4;
    const left = Math.round((width - islandWidth) / 2);
    const items: Item[] = [
      {
        box: { x: left, y: 16, width: islandWidth, height: 44 },
        element: bar,
        fill: t.island,
        radius: 8,
        shadows: ISLAND_SHADOW,
      },
    ];
    const button = (label: Element, x: number) => {
      const input = label.querySelector("input");
      const checked = input?.checked ?? false;
      const svg = label.querySelector("svg");
      const box = { x, y: 20, width: 36, height: 36 };
      const color = checked ? t.onSelected : t.text;
      items.push({
        box,
        element: label,
        fill: checked ? t.selected : undefined,
        hover: checked ? t.selected : t.hover,
        radius: 8,
        icon: svg
          ? {
              svg,
              color,
              // Excalidraw fills the shape icons of the active tool.
              fill: checked && label.classList.contains("fillable") ? color : undefined,
              size: 16,
            }
          : undefined,
      });
      const key = input?.getAttribute("aria-keyshortcuts")?.split(" ")[0]?.toUpperCase();
      if (key && /^[A-Z]$/.test(key)) {
        items.push({
          box: { x: x + 24, y: 39, width: 8, height: 13 },
          element: label,
          label: {
            value: key,
            font: `10px ${FONT}`,
            color: checked ? t.onSelected : t.muted,
            x: x + 32 - this.text(key, `10px ${FONT}`),
            y: 49,
          },
        });
      }
    };
    let x = left + 4;
    if (lock) button(lock, x);
    x += 40;
    items.push({ box: { x, y: 26, width: 1, height: 24 }, fill: t.divider, element: bar });
    x += 9;
    for (const label of tools) {
      button(label, x);
      x += 40;
    }
    const hint = bar.querySelector(".HintViewer")?.textContent?.trim();
    if (hint) {
      const font = `12px ${FONT}`;
      const lines = wrap(hint, islandWidth - 8, (line) => this.text(line, font));
      for (const [index, line] of lines.entries()) {
        items.push({
          box: { x: left, y: 68 + index * 15, width: 0, height: 0 },
          label: {
            value: line,
            font,
            color: t.muted,
            x: left + islandWidth / 2,
            y: 68 + 4 + 12 + index * 15,
            align: "center",
          },
        });
      }
    }
    return items;
  }

  private panel(document: Document, height: number): Item[] {
    const panel = document.querySelector(".App-menu__left");
    const column = panel?.querySelector(".panelColumn");
    if (!panel || !column) return [];
    const t = this.theme;
    const top = 76;
    const maxHeight = Math.max(0, height - 166);
    const items: Item[] = [];
    const left = 28;
    let y = 0;
    const heading = (text: string) => {
      items.push({
        box: { x: left, y, width: 176, height: 15 },
        label: { value: text, font: `12px ${FONT}`, color: t.text, x: left, y: y + 12 },
      });
      y += 19;
    };
    const buttons = (list: Element) => {
      y += 4;
      let x = left;
      for (const button of list.querySelectorAll(
        ":scope > button, :scope > label, :scope > div > button",
      )) {
        if (button.hasAttribute("hidden")) continue;
        if (x + 32 > left + 176) {
          x = left;
          y += 40;
        }
        const active = button.classList.contains("active");
        const svg = button.querySelector("svg");
        items.push({
          box: { x, y, width: 32, height: 32 },
          element: button,
          fill: active ? t.selected : t.button,
          hover: active ? t.selected : t.hover,
          radius: 8,
          icon: svg ? { svg, color: active ? t.onSelected : t.text, size: 16 } : undefined,
        });
        x += 40;
      }
      const trigger = list.parentElement?.querySelector(":scope > div > button.properties-trigger");
      if (trigger) {
        const svg = trigger.querySelector("svg");
        items.push({ box: { x: left + 119.5, y: y + 8, width: 1, height: 16 }, fill: t.divider });
        items.push({
          box: { x: left + 128, y, width: 32, height: 32 },
          element: trigger,
          fill: t.divider,
          hover: t.hover,
          radius: 8,
          icon: svg ? { svg, color: t.text, size: 16 } : undefined,
        });
      }
      y += 36;
    };
    for (const row of column.children) {
      if (row.querySelector(":scope > h3") && row.querySelector(".color-picker-container")) {
        heading(row.querySelector("h3")?.textContent ?? "");
        const picks = [...row.querySelectorAll(".color-picker__top-picks button")];
        y += 4;
        for (const [index, pick] of picks.entries()) {
          items.push(...this.swatch(pick, left + index * 27.1, y + 2.2, 21.59));
        }
        items.push({
          box: { x: left + 140, y: y + 5, width: 1, height: 16 },
          fill: t.divider,
        });
        const trigger = row.querySelector(".active-color");
        if (trigger) items.push(...this.swatch(trigger, left + 150, y, 26, 5));
        y += 30;
      } else if (row.matches("fieldset")) {
        heading(row.querySelector("legend")?.textContent ?? "");
        const list = row.querySelector(".buttonList");
        if (list) buttons(list);
      } else if (row.matches("label.control-label")) {
        const range = row.querySelector<HTMLInputElement>("input[type=range]");
        heading(row.firstChild?.textContent ?? "");
        if (range) items.push(...this.slider(range, left, y));
        y += 48;
      }
      y += 12;
    }
    const contentHeight = y - 12 + 24;
    const panelHeight = Math.min(contentHeight, maxHeight);
    this.panelOverflow = Math.max(0, contentHeight - panelHeight);
    this.panelScroll = Math.min(this.panelScroll, this.panelOverflow);
    const box = { x: 16, y: top, width: 200, height: panelHeight };
    const clip = { x: 16, y: top, width: 200, height: panelHeight };
    for (const item of items) {
      item.box = { ...item.box, y: item.box.y + top + 12 - this.panelScroll };
      if (item.label) item.label = { ...item.label, y: item.label.y + top + 12 - this.panelScroll };
      item.clip = clip;
    }
    return [{ box, element: panel, fill: t.island, radius: 8, shadows: ISLAND_SHADOW }, ...items];
  }

  private swatch(button: Element, x: number, y: number, size: number, radius = 4): Item[] {
    const color = /--swatch-color:\s*([^;]+)/.exec(button.getAttribute("style") ?? "")?.[1] ?? "";
    const t = this.theme;
    const swatch: Item = {
      box: { x, y, width: size, height: size },
      element: button,
      fill: color === "transparent" ? undefined : color,
      checker: color === "transparent",
      border: t.swatchBorder,
      radius,
      filter: t.filter,
    };
    if (!button.classList.contains("active") || button.classList.contains("active-color")) {
      return [swatch];
    }
    const ring = { x: x - 2, y: y - 2, width: size + 4, height: size + 4 };
    return [
      swatch,
      { box: ring, element: button, border: t.swatchActive, radius: radius + 1, filter: t.filter },
    ];
  }

  private slider(range: HTMLInputElement, left: number, y: number): Item[] {
    const t = this.theme;
    const value = Number(range.value);
    const max = Number(range.max) || 100;
    const share = value / max;
    const width = 176;
    return [
      {
        box: { x: left, y: y + 4, width, height: 16 },
        element: range,
      },
      {
        box: { x: left + 2, y: y + 8, width, height: 4 },
        element: range,
        fill: t.button,
        radius: 2,
      },
      {
        box: { x: left + 2, y: y + 8, width: width * share, height: 4 },
        element: range,
        fill: t.track,
        radius: 2,
      },
      {
        box: { x: left + 2 + (width - 16) * share, y: y + 2, width: 16, height: 16 },
        element: range,
        fill: t.thumb,
        radius: 8,
      },
      {
        box: { x: left, y: y + 21, width: 0, height: 15 },
        label: { value: "0", font: `12px ${FONT}`, color: t.text, x: left + 4, y: y + 41 },
      },
      {
        box: { x: left, y: y + 21, width: 0, height: 15 },
        label: {
          value: `${value}`,
          font: `12px ${FONT}`,
          color: t.text,
          x: left + share * (width - 15) + 7.5,
          y: y + 41,
          align: "center",
        },
      },
    ];
  }

  private footer(document: Document, height: number): Item[] {
    const zoom = document.querySelector(".zoom-actions");
    const history = document.querySelector(".undo-redo-buttons");
    if (!zoom || !history) return [];
    const t = this.theme;
    const y = height - 16 - 36;
    const items: Item[] = [];
    const group = (container: Element, x: number, buttons: Element[], widths: number[]) => {
      const total = widths.reduce((sum, w) => sum + w, 0);
      items.push({
        box: { x, y, width: total, height: 36 },
        element: container,
        fill: t.footer,
        radius: 8,
      });
      let at = x;
      for (const [index, button] of buttons.entries()) {
        const w = widths[index] ?? 36;
        const disabled = button.hasAttribute("disabled");
        const svg = button.querySelector("svg");
        const first = index === 0;
        const last = index === buttons.length - 1;
        items.push({
          box: { x: at, y, width: w, height: 36 },
          element: button,
          hover: disabled ? undefined : t.hover,
          radius: [first ? 8 : 0, last ? 8 : 0, last ? 8 : 0, first ? 8 : 0],
          icon: svg ? { svg, color: disabled ? t.disabled : t.text, size: 16 } : undefined,
          label: svg
            ? undefined
            : {
                value: button.textContent ?? "",
                font: `14px ${FONT}`,
                color: t.text,
                x: at + w / 2,
                y: y + 23,
                align: "center",
              },
        });
        at += w;
      }
      return total;
    };
    const zoomButtons = [".zoom-out-button", ".reset-zoom-button", ".zoom-in-button"]
      .map((selector) => zoom.querySelector(selector))
      .filter((button) => button !== null);
    const width = group(zoom, 16, zoomButtons, [36, 60, 36]);
    group(history, 16 + width + 9.6, [...history.querySelectorAll("button")], [36, 36]);
    return items;
  }

  // The picker a panel button opened (more colors, arrowheads, fonts), placed next to that
  // button as Radix places it for Excalidraw, and moved up to fit in the view.
  private popover(document: Document, placed: Item[], height: number): Item[] {
    const content = document.querySelector("[data-radix-popper-content-wrapper]");
    const trigger = document.querySelector('[aria-haspopup="dialog"][aria-expanded="true"]');
    // The trigger is the button, or for the font picker a div around it.
    const anchor = placed.find((item) => item.element && trigger?.contains(item.element))?.box;
    if (!content || !anchor) return [];
    const picker = content.querySelector(".picker");
    const colors = content.querySelector(".color-picker-content");
    const fonts = content.querySelector(".ScrollableList__wrapper");
    let items: Item[] = [];
    let x = 234;
    let y = anchor.y - 16;
    if (picker) {
      items = this.picker(picker);
      x = anchor.x;
      y = anchor.y + anchor.height + 12;
    } else if (colors) {
      items = this.colorPicker(colors);
    } else if (fonts) {
      items = this.fontPicker(content, fonts);
    }
    const bottom = Math.max(0, ...items.map((item) => item.box.y + item.box.height));
    const top = Math.max(8, Math.min(y, height - bottom - 8));
    const arrow: Item[] = picker
      ? []
      : [
          {
            box: { x: x - 10, y: anchor.y + anchor.height / 2 - 10, width: 10, height: 20 },
            fill: this.theme.island,
            shadows: ISLAND_SHADOW,
            arrow: true,
          },
        ];
    return arrow.concat(items).map((item) => ({
      ...item,
      box: item.arrow ? item.box : { ...item.box, x: item.box.x + x, y: item.box.y + top },
      clip: item.clip && { ...item.clip, x: item.clip.x + x, y: item.clip.y + top },
      label: item.label && { ...item.label, x: item.label.x + x, y: item.label.y + top },
    }));
  }

  private colorPicker(root: Element): Item[] {
    const t = this.theme;
    const items: Item[] = [];
    let y = 12;
    for (const section of root.querySelectorAll(":scope > div")) {
      const heading = section.querySelector(".color-picker__heading")?.textContent ?? "";
      items.push({
        box: { x: 20, y, width: 0, height: 15 },
        label: { value: heading, font: `12px ${FONT}`, color: t.text, x: 20, y: y + 12 },
      });
      y += 15;
      const input = section.querySelector<HTMLInputElement>("input.color-picker-input");
      const grid = section.querySelector(".color-picker-content--default");
      if (input) {
        const box = { x: 20, y: y + 8, width: 168, height: 34 };
        items.push({ box, element: input, border: t.divider, radius: 8 });
        items.push(...this.field(input, "#", 20, y + 8));
        const dropper = section.querySelector(".excalidraw-eye-dropper-trigger");
        const svg = dropper?.querySelector("svg");
        if (dropper && svg) {
          const selected = dropper.classList.contains("selected");
          items.push({ box: { x: 144, y: y + 15, width: 1, height: 20 }, fill: t.divider });
          items.push({
            box: { x: 151, y: y + 11, width: 28, height: 28 },
            element: dropper,
            fill: selected ? t.listSelected : undefined,
            hover: selected ? undefined : t.hover,
            radius: 8,
            icon: { svg, color: selected ? t.primary : t.text, size: 20 },
          });
        }
        y += 50;
      } else if (grid) {
        const swatches = [...grid.querySelectorAll(":scope > button")].filter(
          (button) => !button.classList.contains("color-picker__button--no-focus-visible"),
        );
        const message = grid.querySelector(":scope > div")?.textContent;
        if (!swatches.length && message) {
          items.push({
            box: { x: 12, y, width: 184, height: 46 },
            label: {
              value: message,
              font: `12px ${FONT}`,
              color: t.text,
              x: 104,
              y: y + 27,
              align: "center",
            },
          });
          y += 46;
        }
        for (const [index, button] of swatches.entries()) {
          const x = 20 + (index % 5) * 34;
          const top = y + 8 + Math.floor(index / 5) * 34;
          items.push(...this.swatch(button, x, top, 30, 8));
          const hotkey = button.querySelector(".color-picker__button__hotkey-label");
          const key = hotkey?.textContent;
          if (key) {
            const font = `11px ${FONT}`;
            const color = /color:\s*([^;]+)/.exec(hotkey.getAttribute("style") ?? "")?.[1];
            items.push({
              box: { x, y: top, width: 0, height: 0 },
              label: {
                value: key,
                font,
                color: color ?? t.text,
                x: x + 26 - this.text(key, font),
                y: top + 23,
              },
            });
          }
        }
        if (swatches.length) y += 12 + Math.ceil(swatches.length / 5) * 34;
      }
      y += 12;
    }
    const island = { x: 0, y: 0, width: 208, height: y };
    return [
      { box: island, element: root, fill: t.island, radius: 8, shadows: ISLAND_SHADOW },
      ...items,
    ];
  }

  private field(input: HTMLInputElement, prefix: string, x: number, y: number): Item[] {
    const t = this.theme;
    const font = `14px ${FONT}`;
    const items: Item[] = [
      {
        box: { x, y, width: 0, height: 0 },
        label: { value: prefix, font: `16px ${FONT}`, color: t.text, x: x + 17, y: y + 23 },
      },
      {
        box: { x, y, width: 0, height: 0 },
        label: { value: input.value, font, color: t.text, x: x + 37, y: y + 22 },
      },
    ];
    if (this.window.document.activeElement === input) {
      const before = input.value.slice(0, input.selectionStart ?? input.value.length);
      const caret = x + 37 + this.text(before, font);
      items.push({ box: { x: caret, y: y + 8, width: 1, height: 18 }, fill: t.text });
    }
    return items;
  }

  private picker(root: Element): Item[] {
    const t = this.theme;
    const items: Item[] = [];
    let y = 8;
    for (const child of root.children) {
      if (child.matches(".picker-content")) {
        const buttons = [...child.querySelectorAll(":scope > button")];
        for (const [index, button] of buttons.entries()) {
          const x = 8 + (index % 4) * 40;
          const top = y + Math.floor(index / 4) * 40;
          const active = button.classList.contains("active");
          const svg = button.querySelector("svg");
          items.push({
            box: { x, y: top, width: 32, height: 32 },
            element: button,
            fill: active ? t.selected : t.button,
            hover: active ? t.selected : t.hover,
            radius: 8,
            icon: svg ? { svg, color: active ? t.onSelected : t.text, size: 16 } : undefined,
          });
          const key = button.querySelector(".picker-keybinding")?.textContent;
          if (key) {
            const font = `9.33px ${FONT}`;
            items.push({
              box: { x, y: top, width: 0, height: 0 },
              label: {
                value: key,
                font,
                color: t.muted,
                x: x + 29 - this.text(key, font),
                y: top + 26.5,
              },
            });
          }
        }
        y += Math.ceil(buttons.length / 4) * 40 - 8;
      } else if (child.matches(".picker-collapsible")) {
        const svg = child.querySelector("svg");
        const value = child.textContent ?? "";
        items.push({
          box: { x: 8, y, width: 152, height: 31 },
          element: child,
          label: { value, font: `12px ${FONT}`, color: t.text, x: 8, y: y + 20 },
        });
        if (svg) {
          const box = { x: 145, y: y + 9.5, width: 12, height: 12 };
          items.push({ box, element: child, icon: { svg, color: t.text, size: 12 } });
        }
        y += 31;
      }
    }
    const island = { x: 0, y: 0, width: 168, height: y + 8 };
    return [
      { box: island, element: root, fill: t.island, radius: 4, shadows: ISLAND_SHADOW },
      ...items,
    ];
  }

  private fontPicker(root: Element, list: Element): Item[] {
    const t = this.theme;
    const items: Item[] = [];
    const search = root.querySelector<HTMLInputElement>("input.QuickSearch__input");
    const icon = root.querySelector(".QuickSearch__wrapper svg");
    if (search) {
      const box = { x: 12, y: 12, width: 216, height: 40 };
      items.push({ box, element: search, fill: t.input, radius: 4 });
      if (icon) {
        const at = { x: 24, y: 21.75, width: 20, height: 20 };
        items.push({ box: at, icon: { svg: icon, color: t.muted, size: 20 } });
      }
      if (search.value) {
        items.push(...this.field(search, "", 15, 15));
      } else {
        items.push({
          box: { x: 12, y: 12, width: 0, height: 0 },
          label: { value: search.placeholder, font: `14px ${FONT}`, color: t.muted, x: 52, y: 37 },
        });
        if (this.window.document.activeElement === search) {
          items.push({ box: { x: 52, y: 23, width: 1, height: 18 }, fill: t.text });
        }
      }
      // --list-border-color under the search field, which the dark theme leaves out.
      if (!t.filter)
        items.push({ box: { x: 12, y: 52.6, width: 216, height: 1 }, fill: "#ebebeb" });
    }
    const listTop = 70.59;
    const rows: Item[] = [];
    let y = 0;
    for (const [index, group] of [...list.querySelectorAll(".dropdown-menu-group")].entries()) {
      if (index) y += 16;
      const title = group.querySelector(".dropdown-menu-group-title")?.textContent ?? "";
      rows.push({
        box: { x: 12, y, width: 0, height: 15.6 },
        label: { value: title, font: `12px ${FONT}`, color: t.text, x: 12, y: y + 12 },
      });
      y += 15.6 + 8;
      for (const item of group.querySelectorAll(".dropdown-menu-item")) {
        y += 1;
        const selected = item.classList.contains("dropdown-menu-item--selected");
        const text = item.querySelector<HTMLElement>(".dropdown-menu-item__text");
        const family = text?.style.fontFamily || FONT;
        const svg = item.querySelector("svg");
        rows.push({
          box: { x: 13, y, width: 214, height: 32 },
          element: item,
          fill: selected ? t.listSelected : undefined,
          hover: selected ? undefined : t.hover,
          radius: 6,
          label: {
            value: text?.textContent ?? "",
            font: `14px ${family}`,
            color: t.text,
            x: 48,
            y: y + 21,
          },
        });
        if (svg) {
          const box = { x: 22, y: y + 8, width: 16, height: 16 };
          rows.push({ box, element: item, icon: { svg, color: t.text, size: 16 } });
        }
        y += 33;
      }
    }
    // shortcut: the list shows at most 200 pixels, about what Excalidraw shows; read its
    // max-height if a font list ever needs a different size.
    const listHeight = Math.min(y, 200);
    this.listOverflow = Math.max(0, y - listHeight);
    this.listScroll = Math.min(this.listScroll, this.listOverflow);
    const clip = { x: 0, y: listTop, width: 240, height: listHeight };
    for (const row of rows) {
      row.box = { ...row.box, y: row.box.y + listTop - this.listScroll };
      if (row.label) row.label = { ...row.label, y: row.label.y + listTop - this.listScroll };
      row.clip = clip;
    }
    const island = { x: 0, y: 0, width: 240, height: listTop + listHeight + 12 };
    return [
      { box: island, element: root, fill: t.island, radius: 8, shadows: ISLAND_SHADOW },
      { box: { x: 12, y: listTop, width: 216, height: listHeight }, element: list },
      ...items,
      ...rows,
    ];
  }

  private eyeDropper(document: Document): Item[] {
    const preview = document.querySelector<HTMLElement>(".excalidraw-eye-dropper-preview");
    if (!preview) return [];
    const x = Number.parseFloat(preview.style.left) || 0;
    const y = Number.parseFloat(preview.style.top) || 0;
    const box = { x, y, width: 48, height: 48 };
    return [
      {
        box,
        fill: preview.style.background,
        border: this.theme.divider,
        radius: 16,
        filter: this.theme.filter,
      },
    ];
  }

  // The context menu Excalidraw opens on a right-click: its items in a list next to the click,
  // moved to fit in the view as Excalidraw's Popover does.
  // Excalidraw's help dialog, opened with ?: its keyboard shortcuts in three islands, two
  // columns wide from 1024 pixels as its CSS has it. Its links are left out, since nothing
  // here opens a browser. Escape or a click on the dim background closes it, in Excalidraw.
  private helpDialog(document: Document, width: number, height: number): Item[] {
    const dialog = document.querySelector(".HelpDialog");
    const background = dialog?.querySelector(".Modal__background");
    const content = dialog?.querySelector(".Modal__content");
    if (!dialog || !background || !content) {
      this.helpScroll = 0;
      return [];
    }
    const t = this.theme;
    const boxWidth = Math.min(960, width - 80);
    const inner = boxWidth - 82;
    const left = 41;
    const items: Item[] = [];
    let y = 41;
    const title = dialog.querySelector(".Dialog__title")?.textContent ?? "";
    items.push({
      box: { x: left, y, width: inner, height: 24 },
      label: { value: title, font: `bold 20px ${FONT}`, color: t.text, x: left, y: y + 19 },
    });
    y += 36;
    items.push({ box: { x: left, y, width: inner, height: 1 }, fill: t.dialogBorder });
    y += 25;
    const heading = dialog.querySelector("h3")?.textContent ?? "";
    items.push({
      box: { x: left, y, width: inner, height: 22 },
      label: { value: heading, font: `bold 18px ${FONT}`, color: t.text, x: left, y: y + 17 },
    });
    y += 22 + 24;
    const twoColumns = width >= 1024;
    const columnWidth = twoColumns ? (inner - 24) / 2 : inner;
    const island = (root: Element, at: { x: number; y: number }): Item[] => {
      const placed: Item[] = [];
      const name = root.querySelector("h4")?.textContent ?? "";
      placed.push({
        box: { x: at.x, y: at.y, width: columnWidth, height: 20 },
        label: { value: name, font: `bold 16px ${FONT}`, color: t.text, x: at.x, y: at.y + 16 },
      });
      const top = at.y + 30;
      let rowY = top;
      const rows = [...root.querySelectorAll(".HelpDialog__shortcut")];
      for (const [index, row] of rows.entries()) {
        const keys = row.querySelector(".HelpDialog__key-container");
        const parts = [...(keys?.childNodes ?? [])].map((node) => ({
          key: node.nodeName === "KBD",
          value: node.textContent ?? "",
        }));
        const partWidth = (part: { key: boolean; value: string }) =>
          part.key
            ? this.text(part.value, `10px ${FONT}`) + 16
            : this.text(part.value, `14px ${FONT}`);
        const keysWidth =
          parts.reduce((sum, part) => sum + partWidth(part), 0) + 4 * Math.max(0, parts.length - 1);
        const labelWidth = columnWidth - 24 - 8 - keysWidth;
        const lines = wrap(row.firstElementChild?.textContent ?? "", labelWidth, (line) =>
          this.text(line, `14px ${FONT}`),
        );
        const rowHeight = Math.max(lines.length * 18, 26) + 12;
        lines.forEach((line, n) => {
          const lineY = rowY + (rowHeight - lines.length * 18) / 2 + n * 18 + 13;
          placed.push({
            box: { x: at.x + 13, y: lineY - 13, width: labelWidth, height: 18 },
            element: row,
            label: { value: line, font: `14px ${FONT}`, color: t.text, x: at.x + 13, y: lineY },
          });
        });
        let keyX = at.x + columnWidth - 13 - keysWidth;
        for (const part of parts) {
          const partW = partWidth(part);
          const keyY = rowY + (rowHeight - 26) / 2;
          placed.push(
            part.key
              ? {
                  box: { x: keyX, y: keyY, width: partW, height: 26 },
                  fill: t.listSelected,
                  radius: 6,
                  label: {
                    value: part.value,
                    font: `10px ${FONT}`,
                    color: t.text,
                    x: keyX + 8,
                    y: keyY + 17,
                  },
                }
              : {
                  box: { x: keyX, y: keyY, width: partW, height: 26 },
                  label: {
                    value: part.value,
                    font: `14px ${FONT}`,
                    color: t.text,
                    x: keyX,
                    y: keyY + 18,
                  },
                },
          );
          keyX += partW + 4;
        }
        rowY += rowHeight;
        if (index < rows.length - 1) {
          placed.push({
            box: { x: at.x + 1, y: rowY, width: columnWidth - 2, height: 1 },
            fill: t.dialogBorder,
          });
          rowY += 1;
        }
      }
      placed.unshift({
        box: { x: at.x, y: top, width: columnWidth, height: rowY - top + 1 },
        border: t.dialogBorder,
        radius: 8,
      });
      return placed;
    };
    const bottom = (placed: Item[]) =>
      Math.max(...placed.map((item) => item.box.y + item.box.height));
    const tools = dialog.querySelector(".HelpDialog__island--tools");
    const view = dialog.querySelector(".HelpDialog__island--view");
    const editor = dialog.querySelector(".HelpDialog__island--editor");
    if (tools && view && editor) {
      if (twoColumns) {
        // The editor island spans both rows; CSS grid spreads its extra height over the two.
        const first = island(tools, { x: left, y });
        const second = island(view, { x: left, y: bottom(first) + 32 });
        const right = island(editor, { x: left + columnWidth + 24, y });
        const extra = Math.max(0, bottom(right) - bottom(second));
        for (const item of second) {
          item.box = { ...item.box, y: item.box.y + extra / 2 };
          if (item.label) item.label = { ...item.label, y: item.label.y + extra / 2 };
        }
        items.push(...first, ...second, ...right);
      } else {
        for (const root of [tools, view, editor]) {
          const placed = island(root, { x: left, y });
          items.push(...placed);
          y = bottom(placed) + 32;
        }
      }
    }
    const contentHeight = bottom(items) + 41;
    const boxHeight = Math.min(contentHeight, height - 80);
    this.helpOverflow = Math.max(0, contentHeight - boxHeight);
    this.helpScroll = Math.min(this.helpScroll, this.helpOverflow);
    const box = {
      x: (width - boxWidth) / 2,
      y: (height - boxHeight) / 2,
      width: boxWidth,
      height: boxHeight,
    };
    const clip = {
      ...box,
      x: box.x + 1,
      y: box.y + 1,
      width: box.width - 2,
      height: box.height - 2,
    };
    for (const item of items) {
      const dy = box.y - this.helpScroll;
      item.box = { ...item.box, x: item.box.x + box.x, y: item.box.y + dy };
      if (item.label) item.label = { ...item.label, x: item.label.x + box.x, y: item.label.y + dy };
      item.clip = clip;
    }
    return [
      { box: { x: 0, y: 0, width, height }, element: background, fill: "rgba(18, 18, 18, 0.2)" },
      {
        box,
        element: content,
        fill: t.island,
        border: t.dialogBorder,
        radius: 12,
      },
      ...items,
    ];
  }

  private contextMenu(document: Document, width: number, height: number): Item[] {
    const menu = document.querySelector(".context-menu");
    if (!menu) return [];
    const t = this.theme;
    const labelFont = `13.3333px ${FONT}`;
    const shortcutFont = `11.2px ${FONT}`;
    const rows: (
      | { element: Element; label: string; shortcut: string; danger: boolean }
      | "separator"
    )[] = [];
    for (const child of menu.children) {
      if (child.matches("hr")) {
        if (rows.length && rows.at(-1) !== "separator") rows.push("separator");
        continue;
      }
      const button = child.querySelector("button");
      if (!button || HIDDEN_MENU_ITEMS.has(child.getAttribute("data-testid") ?? "")) continue;
      rows.push({
        element: button,
        label: button.querySelector(".context-menu-item__label")?.textContent ?? "",
        shortcut: button.querySelector(".context-menu-item__shortcut")?.textContent ?? "",
        danger: button.classList.contains("dangerous"),
      });
    }
    while (rows.at(-1) === "separator") rows.pop();
    let content = 152 - 36;
    let menuHeight = 18;
    for (const row of rows) {
      if (row === "separator") {
        menuHeight += 17;
        continue;
      }
      const label = this.text(row.label, labelFont);
      const shortcut = row.shortcut ? this.text(row.shortcut, shortcutFont) : 0;
      content = Math.max(content, label + 20 + shortcut);
      menuHeight += 26;
    }
    const menuWidth = content + 36 + 2;
    let x = this.menuAt.x + 2;
    if (x + menuWidth > width) x = width - menuWidth - 10;
    let y = this.menuAt.y - 4;
    if (y + menuHeight > height) y = Math.max(0, height - menuHeight);
    const items: Item[] = [
      {
        box: { x, y, width: menuWidth, height: menuHeight },
        element: menu,
        fill: t.menu,
        border: t.menuBorder,
        radius: 4,
        shadows: MENU_SHADOW,
      },
    ];
    let at = y + 9;
    for (const row of rows) {
      if (row === "separator") {
        items.push({
          box: { x: x + 1, y: at + 8, width: menuWidth - 2, height: 1 },
          fill: t.menuSeparator,
        });
        at += 17;
        continue;
      }
      const box = { x: x + 1, y: at, width: menuWidth - 2, height: 26 };
      const hovered = this.hovered === row.element;
      const color = hovered ? t.menuHoverText : row.danger ? "#f03e3e" : t.menuText;
      items.push({
        box,
        element: row.element,
        hover: row.danger ? "#fa5252" : t.menuHover,
        label: { value: row.label, font: labelFont, color, x: x + 21, y: at + 18 },
      });
      if (row.shortcut) {
        items.push({
          box,
          element: row.element,
          label: {
            value: row.shortcut,
            font: shortcutFont,
            color: hovered ? t.menuHoverText : withAlpha(t.menuText, 0.6),
            x: x + 1 + menuWidth - 2 - 16 - this.text(row.shortcut, shortcutFont),
            y: at + 17,
          },
        });
      }
      at += 26;
    }
    return items;
  }
}

function inside(box: Box, x: number, y: number): boolean {
  return x >= box.x && x < box.x + box.width && y >= box.y && y < box.y + box.height;
}

function viewCenter(svg: Element): string {
  const [, , w = 24, h = 24] = (svg.getAttribute("viewBox") ?? "").split(/\s+/).map(Number);
  return `${w / 2} ${h / 2}`;
}

function withAlpha(hex: string, alpha: number): string {
  const [r, g, b] = [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function wrap(text: string, width: number, measure: (line: string) => number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    const next = line ? `${line} ${word}` : word;
    if (line && measure(next) > width) {
      lines.push(line);
      line = word;
    } else {
      line = next;
    }
  }
  if (line) lines.push(line);
  return lines;
}

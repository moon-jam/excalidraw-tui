import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

let registered = false;
// Excalidraw's fonts come as WOFF2 files that each hold one range of characters, which a
// browser picks by unicode-range. Skia uses one file per family name, so each file gets a name
// of its own, and a family in ctx.font becomes the list of its files; Skia then takes each
// character from the first file that has it.
const CHUNKS = new Map<string, string>();
// Folders in Excalidraw's dist/prod/fonts and the family names Excalidraw asks for.
const FAMILY_DIRS: Record<string, string> = {
  Cascadia: "Cascadia",
  ComicShanns: "Comic Shanns",
  Excalifont: "Excalifont",
  Liberation: "Liberation Sans",
  Lilita: "Lilita One",
  Nunito: "Nunito",
  Virgil: "Virgil",
  Xiaolai: "Xiaolai",
};
// Register Excalidraw's fonts from dir, Excalidraw's dist/prod/fonts. Once per process, since
// the registry is global.
export function registerFonts(canvas: typeof import("@napi-rs/canvas"), dir: string): void {
  if (registered) return;
  registered = true;
  fonts = canvas.GlobalFonts;
  const ranges: Record<string, string> = JSON.parse(
    readFileSync(join(dir, "..", "font-ranges.json"), "utf8"),
  );
  // Excalidraw's UI font, one file per weight.
  for (const file of readdirSync(join(dir, "Assistant"))) {
    canvas.GlobalFonts.registerFromPath(join(dir, "Assistant", file), "Assistant");
  }
  for (const [folder, family] of Object.entries(FAMILY_DIRS)) {
    const names = readdirSync(join(dir, folder)).map((file, index) => {
      const name = `${family} ${index}`;
      const range = ranges[`${folder}/${file}`];
      if (range) pending.push({ name, path: join(dir, folder, file), ranges: parseRange(range) });
      else canvas.GlobalFonts.registerFromPath(join(dir, folder, file), name);
      return `"${name}"`;
    });
    CHUNKS.set(family, names.join(", "));
  }
  // Excalidraw's Helvetica is the system's own font. Where there is none, as on most Linux
  // systems, take Liberation Sans, which Excalidraw also uses in its place and which has the
  // same widths.
  const liberation = CHUNKS.get("Liberation Sans");
  if (!canvas.GlobalFonts.has("Helvetica") && liberation) CHUNKS.set("Helvetica", liberation);
}

type Pending = { name: string; path: string; ranges: [number, number][] };
let fonts: typeof import("@napi-rs/canvas")["GlobalFonts"];
const pending: Pending[] = [];
const checked = new Set<number>();

// "U+20-7e,U+a1" as [[0x20, 0x7e], [0xa1, 0xa1]].
function parseRange(range: string): [number, number][] {
  return range.split(",").map((part) => {
    const [low = "", high = low] = part.trim().slice(2).split("-");
    return [Number.parseInt(low, 16), Number.parseInt(high, 16)];
  });
}

// Register the font files that hold text's characters and are not registered yet. Skia uses a
// file registered after a font was set as soon as the next text is measured or drawn.
export function loadGlyphs(text: string): void {
  if (pending.length === 0) return;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (checked.has(code)) continue;
    checked.add(code);
    for (const font of pending.filter((f) =>
      f.ranges.some(([lo, hi]) => code >= lo && code <= hi),
    )) {
      fonts.registerFromPath(font.path, font.name);
      pending.splice(pending.indexOf(font), 1);
    }
  }
}

const expanded = new Map<string, string>();
export function expandFont(font: string): string {
  let out = expanded.get(font);
  if (out === undefined) {
    out = font;
    for (const [family, names] of CHUNKS) {
      out = out.replace(new RegExp(`(?<=^|[\\s,])"?${family}"?(?=\\s*(,|$))`), names);
    }
    expanded.set(font, out);
  }
  return out;
}

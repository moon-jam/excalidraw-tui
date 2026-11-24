import { readdirSync } from "node:fs";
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
  // Excalidraw's UI font, one file per weight.
  for (const file of readdirSync(join(dir, "Assistant"))) {
    canvas.GlobalFonts.registerFromPath(join(dir, "Assistant", file), "Assistant");
  }
  for (const [folder, family] of Object.entries(FAMILY_DIRS)) {
    const names = readdirSync(join(dir, folder)).map((file, index) => {
      const name = `${family} ${index}`;
      canvas.GlobalFonts.registerFromPath(join(dir, folder, file), name);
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
const expanded = new Map<string, string>();
// A CSS font with each chunked family replaced by the list of its files.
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

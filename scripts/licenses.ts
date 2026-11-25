// dist/THIRD_PARTY_LICENSES: the license of every npm package bundled into dist/ and of every
// font shipped in dist/web/fonts. scripts/build.ts writes it after bundling.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { brotliDecompressSync } from "node:zlib";
import type { Metafile } from "esbuild";

// Where each shipped font's license text in licenses/fonts/ comes from, verbatim.
const FONTS: Record<string, { license: string[]; source: string }> = {
  Assistant: {
    license: ["Assistant.txt"],
    source: "github.com/google/fonts ofl/assistant/OFL.txt at 83c62e30",
  },
  Cascadia: {
    license: ["Cascadia.txt"],
    source: "github.com/microsoft/cascadia-code LICENSE at 56bcca3f",
  },
  ComicShanns: {
    license: ["ComicShanns.txt"],
    source: "github.com/jesusmgg/comic-shanns-mono LICENSE.md at 5a139314",
  },
  Excalifont: {
    license: ["Excalifont.txt"],
    source:
      "the font's name table, as github.com/excalidraw/excalidraw records it in " +
      "packages/excalidraw/fonts/Excalifont/index.ts at v0.18.1 (a2ec2889)",
  },
  Liberation: {
    license: ["Liberation.txt", "Liberation-GPL-2.0.txt"],
    source:
      "github.com/liberationfonts/liberation-1.7-fonts License.txt and COPYING at 6cc4767a " +
      "(the shipped Liberation Sans is version 1.05, under this license, not the later OFL)",
  },
  Lilita: {
    license: ["Lilita.txt"],
    source: "github.com/google/fonts ofl/lilitaone/OFL.txt at 83c62e30",
  },
  Nunito: {
    license: ["Nunito.txt"],
    source: "github.com/google/fonts ofl/nunito/OFL.txt at 83c62e30",
  },
  Virgil: {
    license: ["Virgil.txt"],
    source: "github.com/excalidraw/virgil LICENSE.md at 3d4c829d",
  },
  Xiaolai: { license: ["Xiaolai.txt"], source: "github.com/lxgw/kose-font OFL.txt at 0e4899bb" },
};

// For bundled packages that ship no license file: the license text in licenses/packages/,
// verbatim from the package's repository, by package name or @scope/.
const PACKAGES: Record<string, { license: string; source: string }> = {
  "@excalidraw/excalidraw": {
    license: "excalidraw.txt",
    source: "github.com/excalidraw/excalidraw LICENSE at v0.18.1 (a2ec2889)",
  },
  "@radix-ui/": {
    license: "radix-ui.txt",
    source: "github.com/radix-ui/primitives LICENSE at eb3a2b70",
  },
  fastdom: {
    license: "fastdom.txt",
    source: "github.com/wilsonpage/fastdom README.md, License, at 20e3e201",
  },
  fuzzy: { license: "fuzzy.txt", source: "github.com/mattyork/fuzzy LICENSE-MIT at 39e3f256" },
  "react-remove-scroll-bar": {
    license: "react-remove-scroll-bar.txt",
    source: "github.com/theKashey/react-remove-scroll-bar LICENSE at 8ca9ba5e",
  },
};

const RULE = "=".repeat(78);

export function thirdPartyLicenses(metafiles: Metafile[], fontsDir: string): string {
  const parts = [
    "Third-party software in excalidraw-tui's dist/.\n\n" +
      "jsdom and @napi-rs/canvas are installed by npm next to dist/, not bundled into it, and\n" +
      "carry their own license files.",
  ];
  for (const dir of packageDirs(metafiles)) {
    const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    const license =
      manifest.license ??
      manifest.licenses?.map((entry: { type: string }) => entry.type).join(", ") ??
      "no license field; see the text below";
    const file = readdirSync(dir).find((name) => /^(licen[cs]e|copying)(\.|$)/i.test(name));
    let text = file ? readFileSync(join(dir, file), "utf8").trim() : "";
    if (!file) {
      const name: string = manifest.name;
      const known = PACKAGES[name] ?? PACKAGES[`${name.split("/")[0]}/`];
      if (!known) throw new Error(`${name} ships no license file and none is recorded for it.`);
      const upstream = readFileSync(join("licenses", "packages", known.license), "utf8").trim();
      text = `License text from ${known.source}:\n\n${upstream}`;
    }
    parts.push(`${manifest.name} ${manifest.version} (${license})\n\n${text}`);
  }
  for (const folder of readdirSync(fontsDir).sort()) {
    const font = FONTS[folder];
    if (!font) throw new Error(`No license is recorded for the font folder ${folder}.`);
    const files = readdirSync(join(fontsDir, folder)).filter((name) => name.endsWith(".woff2"));
    const names = nameTable(readFileSync(join(fontsDir, folder, files[0] ?? "")));
    const stated = [
      `Font family: ${names[1] ?? folder}, ${names[5] ?? "no version"} (dist/web/fonts/${folder}/)`,
      `Copyright in the font: ${names[0] ?? "none"}`,
      names[14] ? `License URL in the font: ${names[14]}` : "",
      `License text from ${font.source}:`,
    ].filter(Boolean);
    const texts = font.license.map((name) =>
      readFileSync(join("licenses", "fonts", name), "utf8").trim(),
    );
    parts.push([stated.join("\n"), ...texts].join("\n\n"));
  }
  return `${parts.join(`\n\n${RULE}\n\n`)}\n`;
}

// The package folders of every input esbuild bundled, as node_modules/name or
// node_modules/@scope/name, nested ones included.
function packageDirs(metafiles: Metafile[]): string[] {
  const dirs = new Set<string>();
  for (const metafile of metafiles) {
    for (const input of Object.keys(metafile.inputs)) {
      const match = /^(.*node_modules\/(@[^/]+\/)?[^/]+)\//.exec(input);
      if (match?.[1] && existsSync(join(match[1], "package.json"))) dirs.add(match[1]);
    }
  }
  return [...dirs].sort();
}

const TAGS = (
  "cmap head hhea hmtx maxp name OS/2 post cvt  fpgm glyf loca prep CFF  VORG EBDT EBLC gasp " +
  "hdmx kern LTSH PCLT VDMX vhea vmtx BASE GDEF GPOS GSUB EBSC JSTF MATH CBDT CBLC COLR CPAL " +
  "SVG  sbix acnt avar bdat bloc bsln cvar fdsc feat fmtx fvar gvar hsty just lcar mort morx " +
  "opbd prop trak Zapf Silf Glat Gloc Feat Sill"
).match(/.{4} ?/g) as string[];

// The strings of a WOFF2 font's name table by name ID: 0 copyright, 1 family, 5 version,
// 13 license, 14 license URL. See https://www.w3.org/TR/WOFF2/ and the OpenType name table.
export function nameTable(woff2: Buffer): Record<number, string> {
  let at = 48;
  const base128 = () => {
    let value = 0;
    for (let i = 0; i < 5; i++) {
      const byte = woff2[at++] ?? 0;
      value = value * 128 + (byte & 0x7f);
      if (!(byte & 0x80)) return value;
    }
    throw new Error("bad UIntBase128 in a WOFF2 table directory");
  };
  const tables: { tag: string; length: number }[] = [];
  for (let i = 0; i < woff2.readUInt16BE(12); i++) {
    const flags = woff2[at++] ?? 0;
    let tag = TAGS[flags & 0x3f]?.slice(0, 4) ?? "";
    if ((flags & 0x3f) === 0x3f) {
      tag = woff2.toString("latin1", at, at + 4);
      at += 4;
    }
    const length = base128();
    const version = flags >> 6;
    const transformed = tag === "glyf" || tag === "loca" ? version === 0 : version !== 0;
    tables.push({ tag, length: transformed ? base128() : length });
  }
  const data = brotliDecompressSync(woff2.subarray(at, at + woff2.readUInt32BE(20)));
  let offset = 0;
  let name: Buffer | undefined;
  for (const table of tables) {
    if (table.tag === "name") name = data.subarray(offset, offset + table.length);
    offset += table.length;
  }
  const strings: Record<number, string> = {};
  if (!name) return strings;
  const storage = name.readUInt16BE(4);
  for (let i = 0; i < name.readUInt16BE(2); i++) {
    const record = 6 + i * 12;
    const platform = name.readUInt16BE(record);
    const id = name.readUInt16BE(record + 6);
    const start = storage + name.readUInt16BE(record + 10);
    const raw = Buffer.from(name.subarray(start, start + name.readUInt16BE(record + 8)));
    // Windows strings are UTF-16 big-endian; Mac Roman ones serve only when there is no other.
    if (platform === 3) strings[id] = raw.swap16().toString("utf16le");
    else if (platform === 1) strings[id] ??= raw.toString("latin1");
  }
  return strings;
}

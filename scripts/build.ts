// Build the CLI and the editor page into dist/. With --watch, rebuild whenever a source
// file changes, until Ctrl+C.
import { chmodSync, cpSync, mkdirSync, rmSync } from "node:fs";
import { type BuildOptions, build, context } from "esbuild";

const watch = process.argv.includes("--watch");

rmSync("dist", { recursive: true, force: true });
mkdirSync("dist/web", { recursive: true });
cpSync("web/index.html", "dist/web/index.html");
// Excalidraw loads its fonts from EXCALIDRAW_ASSET_PATH, so serve them locally.
cpSync("node_modules/@excalidraw/excalidraw/dist/prod/fonts", "dist/web/fonts", {
  recursive: true,
});
// The --native editor draws with node-canvas, which reads TTF but not WOFF2. Name each file
// after the font family Excalidraw asks for.
const TTF: Record<string, string> = {
  Cascadia: "Cascadia Code",
  "Comic Shanns": "Comic Shanns Regular",
  Excalifont: "Excalifont",
  "Liberation Sans": "Liberation Sans",
  "Lilita One": "Lilita One",
  Nunito: "Nunito ExtraLight Medium",
  Virgil: "Virgil",
};
mkdirSync("dist/web/ttf");
for (const [family, file] of Object.entries(TTF)) {
  cpSync(
    `node_modules/@excalidraw/utils/dist/prod/assets/${file}.ttf`,
    `dist/web/ttf/${family}.ttf`,
  );
}

const page: BuildOptions = {
  entryPoints: ["web/main.tsx"],
  outdir: "dist/web",
  bundle: true,
  minify: true,
  conditions: ["production"],
  define: { "process.env.NODE_ENV": '"production"' },
  loader: { ".woff2": "file", ".ttf": "file" },
  logLevel: watch ? "info" : "warning",
};

const cli: BuildOptions = {
  entryPoints: ["src/cli.ts"],
  outfile: "dist/cli.js",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  external: ["playwright-core", "jsdom", "canvas"],
  banner: { js: "#!/usr/bin/env node" },
  logLevel: watch ? "info" : "warning",
};

for (const options of [page, cli]) {
  if (!watch) {
    await build(options);
    continue;
  }
  const builder = await context(options);
  await builder.rebuild();
  await builder.watch();
}
chmodSync("dist/cli.js", 0o755);
if (watch) console.log("Watching src/ and web/. Press Ctrl+C to stop.");

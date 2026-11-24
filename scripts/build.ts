// Build the CLI and the editor page into dist/. With --watch, rebuild whenever a source
// file changes, until Ctrl+C.
import { chmodSync, cpSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { type BuildOptions, build, context, type Plugin } from "esbuild";

const watch = process.argv.includes("--watch");

rmSync("dist", { recursive: true, force: true });
mkdirSync("dist/web", { recursive: true });
cpSync("web/index.html", "dist/web/index.html");
// Excalidraw loads its fonts from EXCALIDRAW_ASSET_PATH, so serve them locally. The --native
// editor registers the same files with @napi-rs/canvas.
cpSync("node_modules/@excalidraw/excalidraw/dist/prod/fonts", "dist/web/fonts", {
  recursive: true,
});
// Excalidraw leaves the text being edited off the canvas, because a browser shows it in a
// <textarea> above the canvas. The --native editor draws no HTML, so it sets
// window.__drawEditingText and Excalidraw keeps that text on the canvas.
const drawEditingText: Plugin = {
  name: "draw-editing-text",
  setup(build) {
    build.onLoad(
      { filter: /@excalidraw[\\/]excalidraw[\\/]dist[\\/]prod[\\/]index\.js$/ },
      ({ path }) => {
        const source = readFileSync(path, "utf8");
        // The filter for the static canvas: (!editing || editing.type !== "text" || element.id !== editing.id)
        const skip = /\(!(\w+)\|\|\1\.type!=="text"\|\|(\w+)\.id!==\1\.id\)/g;
        const found = source.match(skip)?.length ?? 0;
        if (found !== 1) {
          throw new Error(`Expected one editing-text filter in ${path}, found ${found}.`);
        }
        const keep = '(!$1||$1.type!=="text"||$2.id!==$1.id||window.__drawEditingText)';
        return { contents: source.replace(skip, keep), loader: "js" };
      },
    );
  },
};

const page: BuildOptions = {
  entryPoints: ["web/main.tsx"],
  outdir: "dist/web",
  bundle: true,
  minify: true,
  conditions: ["production"],
  define: { "process.env.NODE_ENV": '"production"' },
  loader: { ".woff2": "file", ".ttf": "file" },
  plugins: [drawEditingText],
  logLevel: watch ? "info" : "warning",
};

const cli: BuildOptions = {
  entryPoints: ["src/cli.ts"],
  outfile: "dist/cli.js",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  external: ["playwright-core", "jsdom", "@napi-rs/canvas"],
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

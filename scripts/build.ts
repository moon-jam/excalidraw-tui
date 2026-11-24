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
// Two changes to Excalidraw for the --native editor, which sets window.__tuiNative and draws
// no HTML. Each pattern must match once, so an Excalidraw update that moves the code fails the
// build instead of quietly dropping the change.
const NATIVE_PATCHES = [
  {
    // A browser shows the text being edited in a <textarea> above the canvas, so Excalidraw
    // leaves it off the canvas: (!editing || editing.type !== "text" || element.id !== editing.id).
    // Keep it on the canvas.
    find: /\(!(\w+)\|\|\1\.type!=="text"\|\|(\w+)\.id!==\1\.id\)/g,
    replace: '(!$1||$1.type!=="text"||$2.id!==$1.id||window.__tuiNative)',
  },
  {
    // Excalidraw switches to its phone layout in a small view; src/ui.ts draws the desktop one.
    find: /"isMobileBreakpoint",\((\w+),(\w+)\)=>/g,
    replace: '"isMobileBreakpoint",($1,$2)=>window.__tuiNative?!1:',
  },
];
const patchForNative: Plugin = {
  name: "patch-for-native",
  setup(build) {
    build.onLoad(
      { filter: /@excalidraw[\\/]excalidraw[\\/]dist[\\/]prod[\\/]index\.js$/ },
      ({ path }) => {
        let source = readFileSync(path, "utf8");
        for (const { find, replace } of NATIVE_PATCHES) {
          const found = source.match(find)?.length ?? 0;
          if (found !== 1) throw new Error(`Expected ${find} once in ${path}, found ${found}.`);
          source = source.replace(find, replace);
        }
        return { contents: source, loader: "js" };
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
  plugins: [patchForNative],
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

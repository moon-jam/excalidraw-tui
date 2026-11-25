// Build the CLI and the editor page into dist/. With --watch, rebuild whenever a source
// file changes, until Ctrl+C.
import { chmodSync, cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { type BuildOptions, build, context, type Metafile, type Plugin } from "esbuild";
import { thirdPartyLicenses } from "./licenses.ts";

const watch = process.argv.includes("--watch");

rmSync("dist", { recursive: true, force: true });
mkdirSync("dist/web", { recursive: true });
// Excalidraw's fonts, which src/fonts.ts registers with @napi-rs/canvas.
cpSync("node_modules/@excalidraw/excalidraw/dist/prod/fonts", "dist/web/fonts", {
  recursive: true,
});
// Two changes to Excalidraw, which runs in src/editor.ts where no HTML is drawn. Each pattern
// must match once, so an Excalidraw update that moves the code fails the build instead of
// quietly dropping the change.
const PATCHES = [
  {
    // A browser shows the text being edited in a <textarea> above the canvas, so Excalidraw
    // leaves it off the canvas: (!editing || editing.type !== "text" || element.id !== editing.id).
    // Keep it on the canvas.
    find: /\(!(\w+)\|\|\1\.type!=="text"\|\|(\w+)\.id!==\1\.id\)/g,
    replace: "(!0)",
  },
  {
    // Excalidraw switches to its phone layout in a small view; src/ui.ts draws the desktop one.
    find: /"isMobileBreakpoint",\(\w+,\w+\)=>[^)]*\)/g,
    replace: '"isMobileBreakpoint",()=>!1)',
  },
];
const patchExcalidraw: Plugin = {
  name: "patch-excalidraw",
  setup(build) {
    build.onLoad(
      { filter: /@excalidraw[\\/]excalidraw[\\/]dist[\\/]prod[\\/]index\.js$/ },
      ({ path }) => {
        let source = readFileSync(path, "utf8");
        for (const { find, replace } of PATCHES) {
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
  plugins: [patchExcalidraw],
  metafile: true,
  logLevel: watch ? "info" : "warning",
};

const cli: BuildOptions = {
  entryPoints: ["src/cli.ts"],
  outfile: "dist/cli.js",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  external: ["jsdom", "@napi-rs/canvas"],
  banner: { js: "#!/usr/bin/env node" },
  metafile: true,
  logLevel: watch ? "info" : "warning",
};

const metafiles: Metafile[] = [];
for (const options of [page, cli]) {
  if (!watch) {
    const { metafile } = await build(options);
    if (metafile) metafiles.push(metafile);
    continue;
  }
  const builder = await context(options);
  const { metafile } = await builder.rebuild();
  if (metafile) metafiles.push(metafile);
  await builder.watch();
}
chmodSync("dist/cli.js", 0o755);
writeFileSync("dist/THIRD_PARTY_LICENSES", thirdPartyLicenses(metafiles, "dist/web/fonts"));
if (watch) console.log("Watching src/ and web/. Press Ctrl+C to stop.");

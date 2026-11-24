// Build the CLI and the editor page into dist/. With --watch, rebuild whenever a source
// file changes, until Ctrl+C.
import { chmodSync, cpSync, mkdirSync, rmSync } from "node:fs";
import { type BuildOptions, build, context } from "esbuild";

const watch = process.argv.includes("--watch");

rmSync("dist", { recursive: true, force: true });
mkdirSync("dist/web", { recursive: true });
cpSync("web/index.html", "dist/web/index.html");
// Excalidraw loads its fonts from EXCALIDRAW_ASSET_PATH, so serve them locally. The --native
// editor registers the same files with @napi-rs/canvas.
cpSync("node_modules/@excalidraw/excalidraw/dist/prod/fonts", "dist/web/fonts", {
  recursive: true,
});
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

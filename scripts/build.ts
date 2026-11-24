// Build the CLI and the editor page into dist/.
import { chmodSync, cpSync, mkdirSync, rmSync } from "node:fs";
import { build } from "esbuild";

rmSync("dist", { recursive: true, force: true });
mkdirSync("dist/web", { recursive: true });

await build({
  entryPoints: ["web/main.tsx"],
  outdir: "dist/web",
  bundle: true,
  minify: true,
  conditions: ["production"],
  define: { "process.env.NODE_ENV": '"production"' },
  loader: { ".woff2": "file", ".ttf": "file" },
  logLevel: "warning",
});
cpSync("web/index.html", "dist/web/index.html");
// Excalidraw loads its fonts from EXCALIDRAW_ASSET_PATH, so serve them locally.
cpSync("node_modules/@excalidraw/excalidraw/dist/prod/fonts", "dist/web/fonts", {
  recursive: true,
});

await build({
  entryPoints: ["src/cli.ts"],
  outfile: "dist/cli.js",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  external: ["playwright-core"],
  banner: { js: "#!/usr/bin/env node" },
  logLevel: "warning",
});
chmodSync("dist/cli.js", 0o755);

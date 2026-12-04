import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import {
  chmodSync,
  cpSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import {
  type BuildOptions,
  build,
  context,
  formatMessages,
  type Message,
  type Metafile,
  type Plugin,
} from "esbuild";
import { thirdPartyLicenses } from "./licenses.ts";

const watch = process.argv.includes("--watch");

// npm ci in a clone points git at .githooks, so a commit message is checked as it is written.
if (process.env.npm_lifecycle_event === "prepare") {
  try {
    execFileSync("git", ["config", "core.hooksPath", ".githooks"], { stdio: "ignore" });
  } catch {}
}

// npm run dev: the editor runs on what was built, and after each rebuild it closes and opens
// again, which clears what was drawn and not saved. Its own arguments, such as a file, follow.
const editorArgs = process.argv.slice(2).filter((arg) => arg !== "--watch");
let editor: ChildProcess | undefined;
let reopenTimer: NodeJS.Timeout | undefined;
const buildErrors = new Map<string, Message[]>();
async function closeEditor(): Promise<void> {
  const running = editor;
  editor = undefined;
  if (!running || running.exitCode !== null || running.signalCode !== null) return;
  const exited = new Promise((resolve) => running.once("exit", resolve));
  running.kill("SIGTERM");
  await exited;
}
// After the first full build, each rebuild reopens the editor; a burst of them reopens it once.
let built = false;
function reopenEditor(): void {
  clearTimeout(reopenTimer);
  reopenTimer = setTimeout(async () => {
    await closeEditor();
    const errors = [...buildErrors.values()].flat();
    if (errors.length) {
      console.error((await formatMessages(errors, { kind: "error", color: true })).join(""));
      console.error("Fix the error and save to open the editor again. Ctrl+C stops.");
      return;
    }
    const child = spawn(process.execPath, ["dist/cli.js", ...editorArgs], { stdio: "inherit" });
    editor = child;
    // Quitting the editor ends npm run dev.
    child.once("exit", (code) => {
      if (editor === child) process.exit(code ?? 0);
    });
  }, 100);
}
const reopen: Plugin = {
  name: "reopen-editor",
  setup(build) {
    build.onEnd((result) => {
      buildErrors.set(build.initialOptions.entryPoints?.toString() ?? "", result.errors);
      if (built) reopenEditor();
    });
  },
};

rmSync("dist", { recursive: true, force: true });
mkdirSync("dist/web", { recursive: true });
cpSync("node_modules/@excalidraw/excalidraw/dist/prod/fonts", "dist/web/fonts", {
  recursive: true,
});
// The unicode-range of each font file, from Excalidraw's FontFace declarations, so src/fonts.ts
// registers a file only once text needs it: decoding all 209 Xiaolai files took about half a
// second at every start.
const prod = "node_modules/@excalidraw/excalidraw/dist/prod";
const declarations = readdirSync(prod)
  .filter((file) => file.endsWith(".js"))
  .map((file) => readFileSync(`${prod}/${file}`, "utf8"))
  .join("\n");
const fontFiles = new Map(
  [...declarations.matchAll(/var ([\w$]+)="\.\/fonts\/([^"]+)"/g)].map((m) => [m[1], m[2]]),
);
const fontRanges: Record<string, string> = {};
for (const [, uri, range] of declarations.matchAll(
  /\{uri:([\w$]+),descriptors:\{unicodeRange:"([^"]+)"/g,
)) {
  const file = fontFiles.get(uri);
  if (file && range) fontRanges[file] = range;
}
writeFileSync("dist/web/font-ranges.json", JSON.stringify(fontRanges));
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
  {
    // resizeTest() in Excalidraw catches a selected shape's handles and resize edges within a few
    // CSS pixels; inside tmux a mouse report can be half a cell off. These hand both checks to
    // window.__cells (web/cells.ts), which widens them to a cell.
    find: /(\w+=\((\w+),\w+,(\w+),(\w+),(\w+),(\w+),\w+,\w+\)=>\{if\(!\3\.selectedElementIds\[\2\.id\]\)return!1;.{0,200}?)return (\w+)\?\w+\(\7,\4,\5\):!1/g,
    replace:
      "$1return $7?window.__cells.catchesHandle(window.__mouseCellSize,$7,$4,$5,$2,$6.value):!1",
  },
  {
    find: /let (\w+)=(\w+)\((\w+)\)\?0:(\w+)\/(\w+)\.value,(\w+)=\4\/\5\.value,/g,
    replace:
      "let[$1,$6]=$2($3)?[0,$4/$5.value]:window.__cells.edgeReach(window.__mouseCellSize,$3,$5.value,$4),",
  },
];
const patchExcalidraw: Plugin = {
  name: "patch-excalidraw",
  setup(build) {
    // Excalidraw turns pasted Mermaid into shapes with mermaid, which lays out its SVG with
    // getBBox(), and jsdom lays out nothing: every paste failed and went in as text. Leaving
    // mermaid out keeps that, and drops it with KaTeX, lodash-es, and the rest it pulls in.
    build.onResolve({ filter: /^@excalidraw\/mermaid-to-excalidraw$/ }, ({ path }) => ({
      path,
      namespace: "left-out",
    }));
    build.onLoad({ filter: /.*/, namespace: "left-out" }, () => ({
      contents:
        'export function parseMermaidToExcalidraw() { throw new Error("jsdom cannot lay out mermaid"); }',
      loader: "js",
    }));
    // Excalidraw's prod build is index.js and hashed chunks; a patch can land in any of them.
    const found = new Map<RegExp, number>();
    build.onStart(() => found.clear());
    build.onLoad(
      { filter: /@excalidraw[\\/]excalidraw[\\/]dist[\\/]prod[\\/][^\\/]+\.js$/ },
      ({ path }) => {
        let source = readFileSync(path, "utf8");
        for (const { find, replace } of PATCHES) {
          const count = source.match(find)?.length ?? 0;
          if (!count) continue;
          found.set(find, (found.get(find) ?? 0) + count);
          source = source.replace(find, replace);
        }
        return { contents: source, loader: "js" };
      },
    );
    build.onEnd(() => {
      for (const { find } of PATCHES) {
        const count = found.get(find) ?? 0;
        if (count !== 1) throw new Error(`Expected ${find} once in Excalidraw, found ${count}.`);
      }
    });
  },
};

const page: BuildOptions = {
  entryPoints: ["web/main.tsx"],
  outdir: "dist/web",
  bundle: true,
  minify: true,
  conditions: ["production"],
  define: { "process.env.NODE_ENV": '"production"' },
  plugins: watch ? [patchExcalidraw, reopen] : [patchExcalidraw],
  metafile: true,
  // While the editor runs in this terminal, build messages would draw over it.
  logLevel: watch ? "silent" : "warning",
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
  plugins: watch ? [reopen] : [],
  logLevel: watch ? "silent" : "warning",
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
if (watch) {
  built = true;
  reopenEditor();
}

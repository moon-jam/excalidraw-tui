import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { Interrupted, run } from "./app.ts";
import { ChromeEditor } from "./editor.ts";
import { readScene } from "./scene.ts";

const USAGE = `Usage:
  excalidraw-tui [--scale N] [--browser PATH | --native] <file.excalidraw>
  excalidraw-tui export <file.excalidraw> --out <file.png> [--scale N] [--browser PATH]

Edits the drawing in the kitty terminal with the real Excalidraw editor, which runs in a
headless Chrome on 127.0.0.1. Ctrl+S saves, Ctrl+Q quits. The file is created on the first
save if it does not exist.

--native runs Excalidraw in this process instead of Chrome, with Excalidraw's toolbar,
properties panel, zoom and undo buttons, and context menu drawn in the terminal. The main
menu, the library, and inserting images are left out.`;

const webDir = join(dirname(fileURLToPath(import.meta.url)), "web");

export async function exportPng(input: string, output: string, scale: number, browser?: string) {
  const editor = await ChromeEditor.open({
    scene: readScene(input),
    viewport: { width: 800, height: 600, scale: 1 },
    webDir,
    browser,
  });
  try {
    writeFileSync(output, await editor.exportPng(scale));
  } finally {
    await editor.close();
  }
}

async function main(argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      out: { type: "string", short: "o" },
      scale: { type: "string" },
      browser: { type: "string", default: process.env.EXCALIDRAW_TUI_BROWSER },
      native: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  const scale = values.scale === undefined ? undefined : Number(values.scale);
  if (scale !== undefined && !(scale > 0)) throw new Error("--scale must be a positive number");
  if (values.help || positionals.length === 0) {
    console.log(USAGE);
    return;
  }
  if (positionals[0] === "export") {
    const input = positionals[1];
    if (!input || !values.out) throw new Error(USAGE);
    await exportPng(input, values.out, scale ?? 2, values.browser);
    return;
  }
  const file = positionals[0];
  if (!file || positionals.length > 1) throw new Error(USAGE);
  await run(file, { webDir, browser: values.browser, scale, native: values.native });
}

main(process.argv.slice(2)).catch((error: Error) => {
  if (error instanceof Interrupted) {
    process.exitCode = error.signal === "SIGINT" ? 130 : 143;
    return;
  }
  console.error(error.message);
  process.exitCode = 1;
});

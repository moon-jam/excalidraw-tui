import { writeFileSync } from "node:fs";
import module from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { Interrupted, run } from "./app.ts";
import { cacheDir } from "./cache.ts";
import { checked, configCommand, configFile, DEFAULT_MAX_FPS, readConfig } from "./config.ts";
import { doctor } from "./doctor.ts";
import { countsFrameMemory, Editor } from "./editor.ts";
import { printable } from "./kitty.ts";
import { readScene } from "./scene.ts";

const USAGE = `Usage:
  excalidraw-tui [--scale N] [--max-fps N] [file.excalidraw]
  excalidraw-tui export <file.excalidraw> --out <file.png> [--scale N]
  excalidraw-tui config [key [value | default]]
  excalidraw-tui doctor

Edits the drawing in the kitty terminal with the real Excalidraw editor, which runs inside
excalidraw-tui with no browser, its toolbar, properties panel, zoom and undo buttons, and
context menu drawn in the terminal. Ctrl+S saves, Ctrl+Q quits. The file is created on the
first save if it does not exist; with no file, the first save asks for a name. The main menu,
the library, and inserting images are left out.

--max-fps caps the frames a second, 30 unless set; 0 turns the cap off. Fewer frames take less
CPU while you drag, and the drawing trails the pointer by up to a frame: about 60% of a CPU core
at 30, 100% at 60, and 150% with no cap, measured on an Apple M4.

\`excalidraw-tui doctor\` tries in this terminal what the editor needs from it, asks what you see
where no reply tells, and lists what works and which fallback the editor takes where it does not.

Options left off the command line come from the config file: \`excalidraw-tui config maxFps
60\` sets one, \`excalidraw-tui config\` lists them, and the keys are maxFps and scale. The file is
  ${configFile()}`;

const webDir = join(dirname(fileURLToPath(import.meta.url)), "web");

export async function exportPng(input: string, output: string, scale: number) {
  const editor = await Editor.open({
    scene: readScene(input),
    viewport: { width: 800, height: 600, scale: 1 },
    webDir,
  });
  try {
    writeFileSync(output, await editor.exportPng(scale));
  } finally {
    await editor.close();
  }
}

async function main(argv: string[]): Promise<void> {
  const dir = cacheDir();
  if (dir) module.enableCompileCache?.(join(dir, "node"));
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      out: { type: "string", short: "o" },
      scale: { type: "string" },
      "max-fps": { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  const scale =
    values.scale === undefined ? undefined : checked("scale", Number(values.scale), "--scale");
  const maxFps =
    values["max-fps"] === undefined
      ? undefined
      : checked("maxFps", Number(values["max-fps"]), "--max-fps");
  if (values.help) {
    console.log(USAGE);
    return;
  }
  if (positionals[0] === "config") {
    console.log(configCommand(positionals.slice(1)));
    return;
  }
  if (positionals[0] === "doctor") {
    if (!(await doctor(scale ?? readConfig().scale))) process.exitCode = 1;
    return;
  }
  if (positionals[0] === "export") {
    const input = positionals[1];
    if (!input || !values.out) throw new Error(USAGE);
    await exportPng(input, values.out, scale ?? 2);
    return;
  }
  const file = positionals[0];
  if (positionals.length > 1) throw new Error(USAGE);
  // The config is for the editor: export's --scale is the PNG's.
  const config = readConfig();
  if (!countsFrameMemory) {
    console.error(
      `Node.js ${process.versions.node} takes more CPU when you drag, because its V8 does not have an option that excalidraw-tui uses to run garbage collection less often. Update to Node.js 24 or later, or run it with Bun, to avoid this.`,
    );
  }
  await run(file, {
    webDir,
    scale: scale ?? config.scale,
    maxFps: maxFps ?? config.maxFps ?? DEFAULT_MAX_FPS,
  });
}

main(process.argv.slice(2)).catch((error: Error) => {
  if (error instanceof Interrupted) {
    process.exitCode = error.signal === "SIGINT" ? 130 : 143;
    return;
  }
  console.error(error.message.split("\n").map(printable).join("\n"));
  process.exitCode = 1;
});

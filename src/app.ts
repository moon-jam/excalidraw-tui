import { existsSync } from "node:fs";
import { basename } from "node:path";
import { ChromeEditor, type Editor, type Viewport } from "./editor.ts";
import { type InputEvent, isShortcut, takeNext } from "./input.ts";
import { NativeEditor } from "./native.ts";
import { parseScene, readScene, writeScene } from "./scene.ts";
import { type Capabilities, Terminal } from "./terminal.ts";

export type AppOptions = { webDir: string; browser?: string; scale?: number; native?: boolean };

const HELP = "Ctrl+S save  Ctrl+Q quit";

// Fit the editor to the terminal, leaving the last row for the status line. Retina
// screens report about twice the pixels per cell, so render at scale 2 there.
export function viewportFor(capabilities: Capabilities, rows: number, scale?: number): Viewport {
  const { textArea, cell } = capabilities;
  if (!textArea || !cell || !textArea.width || !cell.height) {
    throw new Error("The terminal did not report its size in pixels.");
  }
  const s = scale ?? (cell.height >= 28 ? 2 : 1);
  const imageHeight = Math.min(textArea.height, (rows - 1) * cell.height);
  return {
    width: Math.floor(textArea.width / s),
    height: Math.floor(imageHeight / s),
    scale: s,
  };
}

const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

export class Interrupted extends Error {
  signal: NodeJS.Signals;
  constructor(signal: NodeJS.Signals) {
    super(`interrupted by ${signal}`);
    this.signal = signal;
  }
}

export async function run(file: string, options: AppOptions): Promise<void> {
  const scene = existsSync(file) ? readScene(file) : null;
  const terminal = new Terminal();
  // Signals and a crashed Chrome go through the same cleanup as Ctrl+Q.
  let abort: (error: Error) => void = () => {};
  const aborted = new Promise<never>((_, reject) => {
    abort = reject;
  });
  aborted.catch(() => {});
  const onSignal = (signal: NodeJS.Signals) => abort(new Interrupted(signal));
  for (const signal of SIGNALS) process.on(signal, onSignal);
  const restore = () => terminal.leave();
  process.on("exit", restore);
  let opening: Promise<Editor> | undefined;
  try {
    terminal.enter();
    const capabilities = await Promise.race([terminal.query(), aborted]);
    if (!capabilities.graphics) {
      throw new Error(
        "This terminal does not support the kitty graphics protocol. Run excalidraw-tui in kitty.",
      );
    }
    opening = (options.native ? NativeEditor : ChromeEditor).open({
      scene,
      viewport: viewportFor(capabilities, terminal.rows, options.scale),
      webDir: options.webDir,
      browser: options.browser,
      transparent: true,
      theme: (capabilities.backgroundLuminance ?? 0) < 0.5 ? "dark" : "light",
    });
    const editor = await Promise.race([opening, aborted]);
    editor.onClipboard?.((text) => terminal.copy(text));
    editor.onDisconnect(() =>
      abort(new Error("Chrome closed unexpectedly. Unsaved changes are lost.")),
    );
    await Promise.race([session(file, terminal, editor, capabilities, options.scale), aborted]);
  } finally {
    terminal.leave();
    process.off("exit", restore);
    for (const signal of SIGNALS) process.off(signal, onSignal);
    await opening?.then((editor) => editor.close()).catch(() => {});
  }
}

async function session(
  file: string,
  terminal: Terminal,
  editor: Editor,
  initialCapabilities: Capabilities,
  scale?: number,
) {
  const name = basename(file);
  let capabilities = initialCapabilities;
  let savedVersion = -1;
  let confirmQuit = false;
  let notice = "";
  const show = async () => {
    const dirty = (await editor.version()) !== savedVersion;
    terminal.status(`${name}${dirty ? " (modified)" : ""}  ${notice || HELP}`);
  };

  await editor.onFrame((frame) => {
    terminal.draw(frame);
  });
  // Read after the first frame: Excalidraw bumps element versions while it restores a file.
  if (existsSync(file)) savedVersion = await editor.version();
  await show();

  await new Promise<void>((resolve, reject) => {
    // Apply events one at a time so a slow one never reorders the next.
    let queue = Promise.resolve();
    const handle = async (event: InputEvent) => {
      if (isShortcut(event, "s")) {
        // A failed save keeps the editor open with the changes, so the user can retry.
        try {
          const json = await editor.serialize();
          parseScene(json, "the editor's drawing");
          writeScene(file, json);
          savedVersion = await editor.version();
          notice = `saved ${name}`;
        } catch (error) {
          notice = `save failed: ${(error as Error).message}`;
        }
        confirmQuit = false;
        return show();
      }
      if (isShortcut(event, "q")) {
        const dirty = (await editor.version()) !== savedVersion;
        if (!dirty || confirmQuit) return resolve();
        confirmQuit = true;
        notice = "unsaved changes: Ctrl+S to save, Ctrl+Q again to quit";
        return show();
      }
      await editor.input(event);
      // kitty draws an input method's preedit at the cursor, so keep it under the text caret.
      const caret = editor.caret?.();
      const cell = capabilities.cell;
      terminal.imeAt(
        caret && cell
          ? {
              row: Math.floor(caret.y / cell.height) + 1,
              column: Math.floor(caret.x / cell.width) + 1,
            }
          : undefined,
      );
      // Pointer motion and key releases do not change the drawing, so keep the notice.
      const passive =
        (event.kind === "mouse" && event.action === "move") ||
        (event.kind === "key" && event.action === "up" && !event.swallowed);
      if (!passive) {
        notice = "";
        await show();
      }
    };
    const pending: InputEvent[] = [];
    // Runs on the queue, so only one drain runs at a time; later drains find it empty.
    const drain = async () => {
      const next = () => takeNext(pending, editor.latestDrag);
      for (let event = next(); event; event = next()) await handle(event);
    };
    terminal.onEvent((event) => {
      pending.push(event);
      queue = queue.then(drain).catch(reject);
    });
    process.stdout.on("resize", () => {
      queue = queue
        .then(async () => {
          capabilities = await terminal.query();
          // The old images and status line were placed for the old size; start from a clean screen.
          terminal.clear();
          await editor.resize(viewportFor(capabilities, terminal.rows, scale));
          await show();
        })
        .catch(reject);
    });
  });
}

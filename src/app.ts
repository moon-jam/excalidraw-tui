import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { basename } from "node:path";
import { Editor, type Viewport } from "./editor.ts";
import { type InputEvent, isShortcut, takeNext } from "./input.ts";
import { promptInput, promptText, type SavePrompt } from "./prompt.ts";
import { parseScene, readScene, writeScene } from "./scene.ts";
import { type Capabilities, Terminal } from "./terminal.ts";

type AppOptions = { webDir: string; scale?: number; maxFps?: number };

const HELP = "Ctrl+S save  Ctrl+Q quit";

// Retina screens report about twice the pixels per cell, so render at scale 2 there.
export function viewportFor(
  capabilities: Pick<Capabilities, "textArea" | "cell" | "pixelMouse">,
  rows: number,
  columns: number,
  scale?: number,
): Viewport {
  const { textArea, cell } = capabilities;
  if (!textArea || !cell || !textArea.width || !cell.height) {
    throw new Error("The terminal did not report its size in pixels.");
  }
  const s = scale ?? (cell.height >= 28 ? 2 : 1);
  // The images span the cells, which can be narrower than the window: iTerm2's window width
  // counts its side margins, so a frame that wide was squeezed and clicks landed off.
  const imageWidth = Math.min(textArea.width, columns * cell.width);
  const imageHeight = Math.min(textArea.height, (rows - 1) * cell.height);
  return {
    width: Math.floor(imageWidth / s),
    height: Math.floor(imageHeight / s),
    scale: s,
    mouseCellSize: capabilities.pixelMouse ? undefined : Math.max(cell.width, cell.height) / s,
  };
}

// Where frames go out whole, one frame pixel per CSS pixel, which the terminal stretches over
// the cells: WezTerm read a whole retina frame in 145 ms, and one a quarter the size in 40 ms.
function editorViewport(capabilities: Capabilities, terminal: Terminal, scale?: number): Viewport {
  const viewport = viewportFor(capabilities, terminal.rows, terminal.columns, scale);
  return capabilities.frameEdits ? viewport : { ...viewport, frameScale: 1 };
}

// tmux drops kitty's sequences unless its allow-passthrough option is on. Turn it on for this
// pane alone, and give the pane back its own setting on exit.
export function allowPassthrough(): () => void {
  const pane = process.env.TMUX_PANE;
  if (!process.env.TMUX || !pane) return () => {};
  const tmux = (...args: string[]) =>
    execFileSync("tmux", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  try {
    const own = tmux("show", "-p", "-v", "-t", pane, "allow-passthrough");
    tmux("set", "-p", "-t", pane, "allow-passthrough", "on");
    return () => {
      try {
        if (own) tmux("set", "-p", "-t", pane, "allow-passthrough", own);
        else tmux("set", "-p", "-u", "-t", pane, "allow-passthrough");
      } catch {}
    };
  } catch {
    // tmux before 3.3 has no such option and passes the sequences through.
    return () => {};
  }
}

export function noImages(): string {
  return process.env.TMUX
    ? "kitty did not read an image through tmux. Run tmux 3.3 or later in kitty on this machine."
    : "This terminal does not show images from this machine. Run excalidraw-tui in kitty.";
}

export const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

export class Interrupted extends Error {
  signal: NodeJS.Signals;
  constructor(signal: NodeJS.Signals) {
    super(`interrupted by ${signal}`);
    this.signal = signal;
  }
}

// With no file, the first save asks for a name at the status line.
export async function run(file: string | undefined, options: AppOptions): Promise<void> {
  const scene = file && existsSync(file) ? readScene(file) : null;
  const terminal = new Terminal();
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
  const restorePassthrough = allowPassthrough();
  try {
    terminal.enter();
    const capabilities = await Promise.race([terminal.query(), aborted]);
    if (!capabilities.graphics) throw new Error(noImages());
    opening = Editor.open({
      scene,
      viewport: editorViewport(capabilities, terminal, options.scale),
      webDir: options.webDir,
      transparent: true,
      theme: (capabilities.backgroundLuminance ?? 0) < 0.5 ? "dark" : "light",
      maxFps: options.maxFps,
      wholeFrames: !capabilities.frameEdits,
    });
    const editor = await Promise.race([opening, aborted]);
    editor.onClipboard((text) => terminal.copy(text));
    await Promise.race([session(file, terminal, editor, capabilities, options.scale), aborted]);
  } finally {
    terminal.leave();
    restorePassthrough();
    process.off("exit", restore);
    for (const signal of SIGNALS) process.off(signal, onSignal);
    await opening?.then((editor) => editor.close()).catch(() => {});
  }
}

async function session(
  opened: string | undefined,
  terminal: Terminal,
  editor: Editor,
  initialCapabilities: Capabilities,
  scale?: number,
) {
  let file = opened;
  let capabilities = initialCapabilities;
  let savedVersion = -1;
  let confirmQuit = false;
  let notice = "";
  let prompt: SavePrompt | undefined;
  // kitty draws an input method's preedit at the cursor, so keep it under the text caret, or
  // after the name typed at the save prompt.
  const placeCursor = () => {
    const caret = editor.caret();
    const cell = capabilities.cell;
    terminal.imeAt(
      prompt
        ? { row: terminal.rows, column: 2 + promptText(prompt).caret }
        : caret && cell
          ? {
              row: Math.floor(caret.y / cell.height) + 1,
              column: Math.floor(caret.x / cell.width) + 1,
            }
          : undefined,
    );
  };
  const show = async () => {
    if (prompt) {
      terminal.status(promptText(prompt).text);
    } else {
      const dirty = (await editor.version()) !== savedVersion;
      const name = file ? basename(file) : "untitled";
      terminal.status(`${name}${dirty ? " (modified)" : ""}  ${notice || HELP}`);
    }
    placeCursor();
  };
  // A failed save keeps the editor open with the changes, so the user can retry.
  const save = async (path: string) => {
    try {
      const json = await editor.serialize();
      parseScene(json, "the editor's drawing");
      writeScene(path, json);
      file = path;
      savedVersion = await editor.version();
      notice = `saved ${basename(path)}`;
      prompt = undefined;
    } catch (error) {
      const message = `save failed: ${(error as Error).message}`;
      if (prompt) prompt = { ...prompt, error: message };
      else notice = message;
    }
    confirmQuit = false;
  };

  await editor.onFrame((frame) => {
    terminal.draw(frame);
  });
  // Read after the first frame: Excalidraw bumps element versions while it restores a file. A
  // new drawing starts unmodified, since quitting it loses nothing.
  savedVersion = await editor.version();
  await show();

  await new Promise<void>((resolve, reject) => {
    // Apply events one at a time so a slow one never reorders the next.
    let queue = Promise.resolve();
    const handle = async (event: InputEvent) => {
      if (prompt && !isShortcut(event, "q") && event.kind !== "mouse" && event.kind !== "wheel") {
        const result = promptInput(prompt, event);
        if ("save" in result) await save(result.save);
        else if ("cancel" in result) prompt = undefined;
        else if ("prompt" in result) prompt = result.prompt;
        return show();
      }
      if (isShortcut(event, "s")) {
        if (file) await save(file);
        else prompt = { value: "" };
        return show();
      }
      if (isShortcut(event, "q")) {
        prompt = undefined;
        const dirty = (await editor.version()) !== savedVersion;
        if (!dirty || confirmQuit) return resolve();
        confirmQuit = true;
        notice = "unsaved changes: Ctrl+S to save, Ctrl+Q again to quit";
        return show();
      }
      await editor.input(event);
      terminal.pointerAs(editor.pointerShape());
      placeCursor();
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
    const drain = async () => {
      const next = () => takeNext(pending);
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
          await editor.resize(editorViewport(capabilities, terminal, scale));
          await show();
        })
        .catch(reject);
    });
  });
}

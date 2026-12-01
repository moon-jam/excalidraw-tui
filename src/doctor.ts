import { randomBytes } from "node:crypto";
import { allowPassthrough, Interrupted, noImages, SIGNALS, viewportFor } from "./app.ts";
import type { Rect } from "./frames.ts";
import { type InputEvent, isShortcut } from "./input.ts";
import { type Capabilities, Terminal } from "./terminal.ts";

// What the person saw, for what no reply tells: whether a changed frame replaces the old pixels,
// whether the controls show over the drawing, where a click lands, whether the pointer changes
// shape, and whether a copy reaches the clipboard. Undefined when not asked or not answered.
export type Seen = {
  layers?: boolean;
  edits?: boolean;
  click?: { x: number; y: number; target: Rect };
  pointer?: boolean;
  clipboard?: boolean;
};

type Line = { mark: "ok" | "fallback" | "missing" | "unknown"; text: string };

// One line per feature excalidraw-tui needs, saying what it will do here, and whether it starts.
export type Window = { tmux: boolean; rows: number; scale?: number };

export function summary(
  capabilities: Capabilities,
  seen: Seen,
  { tmux, rows, scale }: Window,
): { lines: string[]; starts: boolean } {
  const c = capabilities;
  const lines: Line[] = [];
  const add = (mark: Line["mark"], text: string) => lines.push({ mark, text });
  const asked = (answer: boolean | undefined, yes: string, no: string) => {
    if (answer === undefined) add("unknown", `${yes}: not checked`);
    else add(answer ? "ok" : "missing", answer ? yes : no);
  };

  if (c.graphics) add("ok", "kitty graphics: images from temporary files (t=t)");
  else add("missing", `kitty graphics: ${noImages()}`);
  if (c.sharedMemory) add("ok", "shared memory (t=s): frames go through shared memory");
  else add("fallback", "shared memory (t=s): not read, so frames go through temporary files");
  if (tmux) {
    add("ok", "frame edits (a=f): assumed, since tmux keeps the answer; kitty and Ghostty edit");
  } else if (c.frameEdits)
    add("ok", "frame edits (a=f): answered, so only changed rectangles go out");
  else add("fallback", "frame edits (a=f): no answer, so every frame goes out whole");
  asked(
    seen.edits,
    "a changed frame replaces the old pixels",
    `a changed frame leaves the old pixels: old selection boxes and text will pile up${
      c.frameEdits ? ", and excalidraw-tui sends edits since the terminal answered" : ""
    }`,
  );
  const layers = `the controls show over the drawing${tmux ? ", through Unicode placeholders (U=1)" : " (z=-1 over z=-2)"}`;
  asked(seen.layers, layers, "the drawing and the controls do not show one over the other");

  let starts = c.graphics;
  try {
    const viewport = viewportFor(c, rows, scale);
    const { textArea, cell } = c as Required<Capabilities>;
    add(
      "ok",
      `pixel sizes (CSI 14t, 16t): window ${textArea.width}x${textArea.height}, cell ${cell.width}x${cell.height}, so scale ${viewport.scale}`,
    );
  } catch (error) {
    starts = false;
    add("missing", `pixel sizes (CSI 14t, 16t): ${(error as Error).message}`);
  }
  if (c.backgroundLuminance === undefined) {
    add("fallback", "background color (OSC 11): no answer, so the dark theme");
  } else {
    add("ok", `background color (OSC 11): ${c.backgroundLuminance < 0.5 ? "dark" : "light"} theme`);
  }

  if (c.pixelMouse) add("ok", "mouse: SGR (1006) in pixels (1016)");
  else add("fallback", "mouse: in cells, so a click lands on the center of its cell");
  if (!seen.click) add("unknown", "a click lands where it was made: not checked");
  else {
    const { x, y, target: t } = seen.click;
    // In cells, a click reads as its cell's center, up to half a cell off the square's edge.
    const dx = c.pixelMouse ? 0 : (c.cell?.width ?? 0) / 2;
    const dy = c.pixelMouse ? 0 : (c.cell?.height ?? 0) / 2;
    const hit =
      x >= t.x - dx && x <= t.x + t.width + dx && y >= t.y - dy && y <= t.y + t.height + dy;
    if (hit) add("ok", "a click lands where it was made");
    else {
      const center = `${t.x + t.width / 2},${t.y + t.height / 2}`;
      add("missing", `a click lands elsewhere: reported at ${x},${y} for the square at ${center}`);
    }
  }
  if (c.kittyKeyboard) add("ok", "keyboard: kitty keyboard protocol (flags 31)");
  else {
    add(
      "fallback",
      "keyboard: legacy keys, with no releases, so holding Space to pan and input methods do not work",
    );
  }
  asked(
    seen.pointer,
    "pointer shapes (OSC 22)",
    "pointer shapes (OSC 22): the pointer keeps its shape",
  );
  asked(
    seen.clipboard,
    "clipboard (OSC 52)",
    "clipboard (OSC 52): copies stay inside excalidraw-tui",
  );

  const text = lines.map(({ mark, text }) => `  ${mark.padEnd(9)}${text}`);
  text.push("", starts ? "excalidraw-tui runs here." : "excalidraw-tui does not start here.");
  return { lines: text, starts };
}

const RED = [224, 49, 49, 255];
const GREEN = [47, 158, 68, 255];
const BLUE = [25, 113, 194, 255];

// RGBA pixels, transparent but for the given boxes.
export function paint(width: number, height: number, boxes: [Rect, number[]][]): Buffer {
  const data = Buffer.alloc(width * height * 4);
  for (const [box, color] of boxes) {
    for (let y = box.y; y < box.y + box.height; y++) {
      const start = (y * width + box.x) * 4;
      data.fill(Buffer.from(color), start, start + box.width * 4);
    }
  }
  return data;
}

const QUESTION_MS = 30_000;

// The next event pick turns into an answer, or undefined on Esc or after timeoutMs. Ctrl+C and
// Ctrl+Q stop the doctor, since raw mode sends them as keys instead of signals.
function answer<T>(
  terminal: Terminal,
  prompt: string,
  pick: (event: InputEvent) => T | undefined,
  timeoutMs: number,
): Promise<T | undefined> {
  terminal.status(`${prompt}  Esc skips.`);
  return new Promise((resolve, reject) => {
    const done = (value: T | undefined) => {
      clearTimeout(timer);
      terminal.onEvent(() => {});
      resolve(value);
    };
    const timer = setTimeout(() => done(undefined), timeoutMs);
    // A pending question must not keep the process alive once the doctor is interrupted.
    timer.unref();
    terminal.onEvent((event) => {
      if (isShortcut(event, "c") || isShortcut(event, "q")) {
        clearTimeout(timer);
        reject(new Interrupted("SIGINT"));
      } else if (event.kind === "key" && event.action === "down" && event.key === "Escape") {
        done(undefined);
      } else {
        const value = pick(event);
        if (value !== undefined) done(value);
      }
    });
  });
}

const yesNo = (event: InputEvent) =>
  event.kind === "key" && event.action === "down"
    ? ({ y: true, n: false } as Record<string, boolean>)[event.key]
    : undefined;

// Draws what the editor would, the way Terminal.draw() sends it, and asks what shows.
// Fills seen as the person answers, so the answers so far survive a stop.
export async function look(
  terminal: Terminal,
  capabilities: Capabilities,
  seen: Seen,
  { scale, timeoutMs = QUESTION_MS }: { scale?: number; timeoutMs?: number } = {},
): Promise<void> {
  const viewport = viewportFor(capabilities, terminal.rows, scale);
  const width = viewport.width * viewport.scale;
  const height = viewport.height * viewport.scale;
  const unit = Math.floor(Math.min(width, height) / 6);
  const red: Rect = { x: unit, y: unit, width: 2 * unit, height: 2 * unit };
  const green: Rect = { x: 2 * unit, y: 2 * unit, width: 2 * unit, height: 2 * unit };
  const target: Rect = { x: width - 2 * unit, y: unit, width: unit, height: unit };
  // A change to the controls goes out as the editor sends it: the changed rectangle where the
  // terminal edits, the whole image where it does not.
  const change = (boxes: [Rect, number[]][], rect: Rect, color?: number[]) => {
    terminal.draw(
      capabilities.frameEdits
        ? {
            layer: "controls",
            width,
            height,
            rect,
            data: paint(rect.width, rect.height, color ? [[{ ...rect, x: 0, y: 0 }, color]] : []),
          }
        : { layer: "controls", width, height, data: paint(width, height, boxes) },
    );
  };

  terminal.draw({ layer: "scene", width, height, data: paint(width, height, [[red, RED]]) });
  terminal.draw({ layer: "controls", width, height, data: paint(width, height, [[green, GREEN]]) });
  const ask = (prompt: string) => answer(terminal, `${prompt} y/n`, yesNo, timeoutMs);
  seen.layers = await ask("1/5 Is a green square in front of a red one?");
  change([], green);
  seen.edits = await ask("2/5 Did the green square go, leaving the red one whole?");
  change([[target, BLUE]], target, BLUE);
  terminal.pointerAs("crosshair");
  const click = await answer(
    terminal,
    "3/5 Click the blue square.",
    (event) => (event.kind === "mouse" && event.action === "down" ? event : undefined),
    timeoutMs,
  );
  if (click) seen.click = { x: click.x, y: click.y, target };
  seen.pointer = await ask("4/5 Was the pointer a crosshair over the window?");
  // Copying replaces what the person copied, so only when they say so.
  if (!(await ask("5/5 Copy a test line to the clipboard, replacing it?"))) return;
  const token = `excalidraw-tui-${randomBytes(4).toString("hex")}`;
  terminal.copy(token);
  const pasted = await answer(
    terminal,
    "Paste it (Cmd+V or Ctrl+Shift+V), or n if nothing comes.",
    (event) => (event.kind === "text" ? event.text : yesNo(event) === false ? "" : undefined),
    timeoutMs,
  );
  if (pasted !== undefined) seen.clipboard = pasted.trim() === token;
}

// `excalidraw-tui doctor`: asks the terminal what excalidraw-tui asks at start, draws what replies
// cannot tell, and prints what works and which fallback excalidraw-tui takes where it does not.
export async function doctor(scale?: number): Promise<boolean> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error("Run excalidraw-tui doctor in the terminal to check, not through a pipe.");
  }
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
  const restorePassthrough = allowPassthrough();
  let capabilities: Capabilities;
  const seen: Seen = {};
  let stopped: Interrupted | undefined;
  try {
    terminal.enter();
    capabilities = await Promise.race([terminal.query(), aborted]);
    if (capabilities.graphics && capabilities.textArea?.width && capabilities.cell?.height) {
      // A stop during the questions still reports what was found.
      await Promise.race([look(terminal, capabilities, seen, { scale }), aborted]).catch(
        (error) => {
          if (!(error instanceof Interrupted)) throw error;
          stopped = error;
        },
      );
    }
  } finally {
    terminal.leave();
    restorePassthrough();
    process.off("exit", restore);
    for (const signal of SIGNALS) process.off(signal, onSignal);
  }
  const tmux = Boolean(process.env.TMUX);
  const window = { tmux, rows: terminal.rows, scale };
  const { lines, starts } = summary(capabilities, seen, window);
  const program = process.env.TERM_PROGRAM ?? process.env.TERM ?? "unknown terminal";
  const version = process.env.TERM_PROGRAM_VERSION ?? "";
  console.log(`excalidraw-tui doctor in ${program} ${version}`.trim());
  console.log(lines.join("\n"));
  if (stopped) throw stopped;
  return starts;
}

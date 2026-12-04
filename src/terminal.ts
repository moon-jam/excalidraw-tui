import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Frame } from "./editor.ts";
import { type InputEvent, InputParser, type Report } from "./input.ts";
import {
  copyToClipboard,
  deleteImages,
  EDIT_PROBE,
  ENTER,
  edit,
  GRAPHICS_PROBE,
  LEAVE,
  moveTo,
  type Pixels,
  passthrough,
  place,
  placeholders,
  placeOver,
  placeVirtual,
  pointerShape,
  query,
  SHARED_MEMORY_PROBE,
  statusLine,
  transmit,
  X11_POINTERS,
} from "./kitty.ts";
import { type SharedMemory, sharedMemory } from "./shm.ts";

export type Capabilities = {
  graphics: boolean;
  sharedMemory?: boolean;
  textArea?: { width: number; height: number };
  cell?: { width: number; height: number };
  // 0 is black, 1 is white. Undefined when the terminal does not answer OSC 11.
  backgroundLuminance?: number;
  // Whether frames may overwrite part of an image, so only what changed is sent.
  frameEdits: boolean;
  // Mouse positions in pixels (1016), or else in cells, each read as the pixel at its center.
  pixelMouse: boolean;
  // Keys in kitty keyboard mode, or else in the legacy encoding, which has no releases.
  kittyKeyboard: boolean;
};

export class Terminal {
  private parser = new InputParser();
  private reports: Report[] = [];
  // Where frames go out whole, the next waits for the terminal to read this one, keeping only
  // the latest of each layer meanwhile: WezTerm took 145 ms to read a whole frame, and frames
  // sent faster piled up ahead of it, seconds behind the pointer.
  private paced = false;
  private reading?: NodeJS.Timeout;
  private waiting = new Map<Frame["layer"], Frame>();
  private onReport?: () => void;
  private listener?: (event: InputEvent) => void;
  private written = 0;
  private frames = "";
  private ime?: { row: number; column: number };
  private active = false;
  private pointer?: string;
  // Shared memory frames, once the terminal has read the probe. Names are random per run, and
  // macOS allows at most 31 characters.
  private shm?: SharedMemory;
  private shmPrefix = `/excalidraw-${randomBytes(4).toString("hex")}`;
  private shmReadable = false;
  private unread: { name: string; at: number }[] = [];
  // Inside tmux, where kitty's sequences go through passthrough and images show through
  // Unicode placeholders, so the drawing must be placed before the controls go over it.
  private tmux: boolean;
  private x11Pointers: boolean;
  private sceneShown = false;
  private controlsSent = false;

  private input: NodeJS.ReadStream;
  private output: NodeJS.WriteStream;

  constructor(
    input = process.stdin,
    output = process.stdout,
    options: { shm?: SharedMemory; tmux?: boolean; x11Pointers?: boolean } = {
      shm: sharedMemory(),
      tmux: Boolean(process.env.TMUX),
      // Inside tmux, TERM_PROGRAM names tmux, while LC_TERMINAL still names iTerm2.
      x11Pointers: process.env.LC_TERMINAL === "iTerm2" || process.env.TERM_PROGRAM === "iTerm.app",
    },
  ) {
    this.input = input;
    this.output = output;
    this.shm = options.shm;
    this.tmux = options.tmux ?? false;
    this.x11Pointers = options.x11Pointers ?? false;
  }

  private kitty(sequence: string): string {
    return this.tmux ? passthrough(sequence) : sequence;
  }

  get rows(): number {
    return this.output.rows;
  }

  get columns(): number {
    return this.output.columns;
  }

  enter(): void {
    this.active = true;
    // Frames go to a directory only this user can enter: a predictable name in a shared /tmp
    // would let another user plant a symlink there that the next write follows.
    this.frames = mkdtempSync(join(tmpdir(), "tty-graphics-protocol-excalidraw-tui-"));
    this.input.setRawMode(true);
    this.input.setEncoding("utf8");
    this.input.on("data", this.handleData);
    this.input.resume();
    this.output.write(ENTER);
  }

  leave(): void {
    clearTimeout(this.reading);
    this.reading = undefined;
    this.waiting.clear();
    if (!this.active) return;
    this.active = false;
    if (this.pointer !== undefined) this.output.write(this.kitty(pointerShape()));
    this.pointer = undefined;
    this.output.write(this.kitty(deleteImages()) + LEAVE);
    rmSync(this.frames, { recursive: true, force: true });
    for (const { name } of this.unread.splice(0)) this.shm?.unlink(name);
    this.input.off("data", this.handleData);
    this.input.setRawMode(false);
    this.input.pause();
  }

  onEvent(listener: (event: InputEvent) => void): void {
    this.listener = listener;
  }

  async query(timeoutMs = 2000): Promise<Capabilities> {
    this.reports = [];
    const done = new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, timeoutMs);
      this.onReport = () => {
        if (this.reports.some((r) => r.type === "deviceAttributes")) {
          clearTimeout(timer);
          resolve();
        }
      };
    });
    // kitty removes a probe once it has read it, which tells whether it reads this machine's
    // files even through tmux, where its replies do not come back.
    const file = join(this.frames, "probe.rgba");
    writeFileSync(file, Buffer.alloc(4));
    const memory = this.probeSharedMemory();
    this.output.write(query(file, memory, (sequence) => this.kitty(sequence)));
    await done;
    // tmux answers the device attributes query itself, before kitty has read the probes.
    const deadline = performance.now() + 1000;
    while (this.tmux && existsSync(file) && performance.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    this.onReport = undefined;
    const replied = (id: number) =>
      this.reports.some((report) => report.type === "graphics" && report.id === id && report.ok);
    const capabilities: Capabilities = {
      graphics: replied(GRAPHICS_PROBE) || !existsSync(file),
      sharedMemory:
        memory !== undefined && (replied(SHARED_MEMORY_PROBE) || !this.shm?.unlink(memory)),
      // tmux keeps kitty's answers to itself, and runs in kitty or Ghostty, which both edit.
      frameEdits: this.tmux || replied(EDIT_PROBE),
      pixelMouse: true,
      kittyKeyboard: false,
    };
    rmSync(file, { force: true });
    if (memory) this.shm?.unlink(memory);
    for (const report of this.reports) {
      if (report.type === "keyboard") capabilities.kittyKeyboard = true;
      if (report.type === "mode" && report.mode === 1016) {
        capabilities.pixelMouse = report.value !== 0;
      }
      if (report.type === "textArea") capabilities.textArea = report;
      if (report.type === "cell") capabilities.cell = report;
      if (report.type === "background") capabilities.backgroundLuminance = report.luminance;
    }
    this.shmReadable = capabilities.sharedMemory === true;
    this.paced = !capabilities.frameEdits;
    this.parser.legacy = !capabilities.kittyKeyboard;
    this.parser.cell = capabilities.pixelMouse ? undefined : capabilities.cell;
    return capabilities;
  }

  // One pixel in shared memory for the terminal to read, or none when this platform has no
  // shared memory.
  private probeSharedMemory(): string | undefined {
    if (!this.shm) return undefined;
    const name = `${this.shmPrefix}-0`;
    try {
      this.shm.write(name, Buffer.alloc(4));
      return name;
    } catch {
      return undefined;
    }
  }

  draw(frame: Frame): void {
    if (!this.active) return;
    if (this.paced && !frame.rect) {
      if (this.reading) this.waiting.set(frame.layer, frame);
      else this.paceOut([frame]);
      return;
    }
    this.send(frame);
  }

  private paceOut(frames: Frame[]): void {
    for (const frame of frames) this.send(frame);
    this.output.write("\x1b[5n");
    // A terminal that never answers still gets the next frame a second later.
    this.reading = setTimeout(() => this.read(), 1000);
  }

  private read(): void {
    clearTimeout(this.reading);
    this.reading = undefined;
    const frames = [...this.waiting.values()];
    this.waiting.clear();
    if (frames.length && this.active) this.paceOut(frames);
  }

  private send(frame: Frame): void {
    const id = frame.layer === "scene" ? 1 : 2;
    const pixels = this.store(frame.data);
    const rows = this.rows - 1;
    if (frame.rect) {
      this.output.write(this.kitty(edit(id, pixels, frame.rect)) + this.park());
    } else if (!this.tmux) {
      // Under the text (a negative z), so the text kitty draws over the cells, such as an
      // input method's preedit, shows above the images. The controls go above the drawing.
      const z = frame.layer === "scene" ? -2 : -1;
      const image = place(id, pixels, this.columns, rows, frame, z);
      this.output.write(moveTo(1, 1) + image + this.park());
    } else if (frame.layer === "scene") {
      // A new image 1 takes the controls' placement over the old one with it.
      let text = this.kitty(placeVirtual(1, pixels, this.columns, rows, frame));
      text += placeholders(1, this.columns, rows);
      if (this.controlsSent) text += this.kitty(placeOver(2, 1, this.columns, rows, -1));
      this.sceneShown = true;
      this.output.write(text + this.park());
    } else {
      let text = this.kitty(transmit(2, pixels, frame));
      if (this.sceneShown) text += this.kitty(placeOver(2, 1, this.columns, rows, -1));
      this.controlsSent = true;
      this.output.write(text + this.park());
    }
  }

  // Each frame gets its own file or shared memory object, since kitty reads and removes it later
  // than the next frame may be written.
  private store(data: Buffer): Pixels {
    this.written += 1;
    if (this.shm && this.shmReadable) {
      const name = `${this.shmPrefix}-${this.written}`;
      try {
        this.shm.write(name, data);
        this.track(name);
        return { medium: "s", name };
      } catch {
        this.shmReadable = false;
      }
    }
    const path = join(this.frames, `${this.written}.rgba`);
    writeFileSync(path, data);
    return { medium: "t", name: path };
  }

  // kitty leaves an object unread when it rejects the command first, such as an edit of an image
  // it no longer has, and the object would then stay in memory until the machine restarts. kitty
  // reads frames in order within milliseconds, so one still there after 30 seconds never will be.
  private track(name: string): void {
    const now = performance.now();
    for (let old = this.unread[0]; old && now - old.at > 30_000; old = this.unread[0]) {
      this.unread.shift();
      this.shm?.unlink(old.name);
    }
    this.unread.push({ name, at: now });
  }

  // Where kitty draws an input method's preedit: the cell under the text caret while text is
  // being edited, or none. kitty puts the preedit at the cursor, hidden or not.
  imeAt(cell: { row: number; column: number } | undefined): void {
    this.ime = cell;
    if (this.active) this.output.write(this.park());
  }

  private park(): string {
    return this.ime ? moveTo(this.ime.row, this.ime.column) : moveTo(this.rows, 1);
  }

  // The mouse pointer's shape, such as crosshair or text, written only when it changes. Outside
  // iTerm2, default goes first because a terminal that cannot show a shape keeps the last one it
  // showed: Ghostty on macOS has no move or diagonal resize pointer, and kept a resize pointer over
  // a shape.
  pointerAs(name: string): void {
    if (!this.active || name === this.pointer) return;
    const shape = this.x11Pointers
      ? pointerShape(X11_POINTERS[name] ?? "left_ptr")
      : name === "default"
        ? pointerShape(name)
        : pointerShape("default") + pointerShape(name);
    this.output.write(this.kitty(shape));
    this.pointer = name;
  }

  copy(text: string): void {
    if (!this.active) return;
    this.output.write(this.kitty(copyToClipboard(text)) + this.park());
  }

  clear(): void {
    this.waiting.clear();
    if (!this.active) return;
    this.sceneShown = false;
    this.controlsSent = false;
    this.output.write(`${this.kitty(deleteImages())}\x1b[2J`);
  }

  status(text: string): void {
    if (!this.active) return;
    this.output.write(statusLine(this.rows, text, this.columns) + this.park());
  }

  private handleData = (chunk: string): void => {
    for (const event of this.parser.feed(chunk)) {
      if (event.kind === "report") {
        if (event.report.type === "status") this.read();
        this.reports.push(event.report);
        this.onReport?.();
      } else {
        this.listener?.(event);
      }
    }
  };
}

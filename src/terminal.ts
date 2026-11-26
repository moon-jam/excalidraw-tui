import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Frame } from "./editor.ts";
import { type InputEvent, InputParser, type Report } from "./input.ts";
import {
  copyToClipboard,
  deleteAllImages,
  ENTER,
  edit,
  GRAPHICS_PROBE,
  LEAVE,
  moveTo,
  type Pixels,
  place,
  pointerShape,
  query,
  SHARED_MEMORY_PROBE,
  statusLine,
} from "./kitty.ts";
import { type SharedMemory, sharedMemory } from "./shm.ts";

export type Capabilities = {
  graphics: boolean;
  sharedMemory?: boolean;
  textArea?: { width: number; height: number };
  cell?: { width: number; height: number };
  // 0 is black, 1 is white. Undefined when the terminal does not answer OSC 11.
  backgroundLuminance?: number;
};

export class Terminal {
  private parser = new InputParser();
  private reports: Report[] = [];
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

  private input: NodeJS.ReadStream;
  private output: NodeJS.WriteStream;

  constructor(input = process.stdin, output = process.stdout, shm = sharedMemory()) {
    this.input = input;
    this.output = output;
    this.shm = shm;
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
    if (!this.active) return;
    this.active = false;
    if (this.pointer !== undefined) this.output.write(pointerShape("<"));
    this.pointer = undefined;
    this.output.write(LEAVE);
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
    const probe = this.probeSharedMemory();
    this.output.write(query(probe));
    await done;
    this.onReport = undefined;
    if (probe) this.shm?.unlink(probe);
    const capabilities: Capabilities = { graphics: false, sharedMemory: false };
    for (const report of this.reports) {
      if (report.type === "graphics" && report.id === GRAPHICS_PROBE) {
        capabilities.graphics = report.ok;
      }
      if (report.type === "graphics" && report.id === SHARED_MEMORY_PROBE) {
        capabilities.sharedMemory = report.ok;
      }
      if (report.type === "textArea") capabilities.textArea = report;
      if (report.type === "cell") capabilities.cell = report;
      if (report.type === "background") capabilities.backgroundLuminance = report.luminance;
    }
    this.shmReadable = capabilities.sharedMemory === true;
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
    const id = frame.layer === "scene" ? 1 : 2;
    const pixels = this.store(frame.data);
    if (frame.rect) {
      this.output.write(edit(id, pixels, frame.rect) + this.park());
    } else {
      // Under the text (a negative z), so the text kitty draws over the cells, such as an
      // input method's preedit, shows above the images. The controls go above the drawing.
      const z = frame.layer === "scene" ? -2 : -1;
      const image = place(id, pixels, this.columns, this.rows - 1, frame, z);
      this.output.write(moveTo(1, 1) + image + this.park());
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

  // Put text on the system clipboard with OSC 52, which kitty allows by default.
  // The mouse pointer's shape, such as crosshair or text, written only when it changes.
  pointerAs(name: string): void {
    if (!this.active || name === this.pointer) return;
    this.output.write(pointerShape(this.pointer === undefined ? ">" : "=", name));
    this.pointer = name;
  }

  copy(text: string): void {
    if (!this.active) return;
    this.output.write(copyToClipboard(text) + this.park());
  }

  clear(): void {
    if (!this.active) return;
    this.output.write(`${deleteAllImages()}\x1b[2J`);
  }

  status(text: string): void {
    if (!this.active) return;
    this.output.write(statusLine(this.rows, text, this.columns) + this.park());
  }

  private handleData = (chunk: string): void => {
    for (const event of this.parser.feed(chunk)) {
      if (event.kind === "report") {
        this.reports.push(event.report);
        this.onReport?.();
      } else {
        this.listener?.(event);
      }
    }
  };
}

import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Frame } from "./editor.ts";
import { type InputEvent, InputParser, type Report } from "./input.ts";
import { deleteImage, ENTER, LEAVE, moveTo, placeFile, QUERY, statusLine } from "./kitty.ts";
import { toolbarLine } from "./toolbar.ts";

export type Capabilities = {
  graphics: boolean;
  textArea?: { width: number; height: number };
  cell?: { width: number; height: number };
  // 0 is black, 1 is white. Undefined when the terminal does not answer OSC 11.
  backgroundLuminance?: number;
};

// The kitty terminal: raw input, the image that shows the editor, a status line, and for
// the native editor a toolbar.
export class Terminal {
  // Rows above the image, taken by the toolbar.
  toolbarRows = 0;
  private parser = new InputParser();
  private reports: Report[] = [];
  private onReport?: () => void;
  private listener?: (event: InputEvent) => void;
  private frame = 0;
  private active = false;

  private input: NodeJS.ReadStream;
  private output: NodeJS.WriteStream;

  constructor(input = process.stdin, output = process.stdout) {
    this.input = input;
    this.output = output;
  }

  get rows(): number {
    return this.output.rows;
  }

  get columns(): number {
    return this.output.columns;
  }

  enter(): void {
    this.active = true;
    this.input.setRawMode(true);
    this.input.setEncoding("utf8");
    this.input.on("data", this.handleData);
    this.input.resume();
    this.output.write(ENTER);
  }

  leave(): void {
    if (!this.active) return;
    this.active = false;
    this.output.write(LEAVE);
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
    this.output.write(QUERY);
    await done;
    this.onReport = undefined;
    const capabilities: Capabilities = { graphics: false };
    for (const report of this.reports) {
      if (report.type === "graphics") capabilities.graphics = report.ok;
      if (report.type === "textArea") capabilities.textArea = report;
      if (report.type === "cell") capabilities.cell = report;
      if (report.type === "background") capabilities.backgroundLuminance = report.luminance;
    }
    return capabilities;
  }

  // Place the new frame first, then delete the previous one, so the screen never blanks.
  draw(frame: Frame): void {
    if (!this.active) return;
    const previous = this.frame;
    this.frame = previous === 1 ? 2 : 1;
    const path = join(
      tmpdir(),
      `tty-graphics-protocol-excalidraw-tui-${process.pid}-${this.frame}.${frame.format}`,
    );
    writeFileSync(path, frame.data);
    const remove = previous ? deleteImage(previous) : "";
    const rgba = frame.format === "rgba" ? frame : undefined;
    const rows = this.rows - 1 - this.toolbarRows;
    const image = placeFile(this.frame, path, this.columns, rows, rgba);
    this.output.write(moveTo(this.toolbarRows + 1, 1) + image + remove);
  }

  toolbar(activeTool: string): void {
    if (!this.active) return;
    this.output.write(toolbarLine(activeTool, this.columns));
  }

  status(text: string): void {
    if (!this.active) return;
    this.output.write(statusLine(this.rows, text, this.columns));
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

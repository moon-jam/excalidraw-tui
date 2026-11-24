import type { InputEvent } from "./input.ts";
import { moveTo } from "./kitty.ts";

// The native editor's frames show only Excalidraw's canvas, not its toolbar, so the
// terminal draws the tools as a row of text above the image, each with its letter shortcut.
export const TOOLS = [
  { letter: "V", type: "selection", name: "select" },
  { letter: "R", type: "rectangle", name: "rectangle" },
  { letter: "D", type: "diamond", name: "diamond" },
  { letter: "O", type: "ellipse", name: "ellipse" },
  { letter: "A", type: "arrow", name: "arrow" },
  { letter: "L", type: "line", name: "line" },
  { letter: "P", type: "freedraw", name: "draw" },
  { letter: "T", type: "text", name: "text" },
  { letter: "E", type: "eraser", name: "eraser" },
  { letter: "H", type: "hand", name: "hand" },
] as const;

const LABELS = TOOLS.map((tool) => ` ${tool.letter} ${tool.name} `);
const LIMITS = "  styles and menus: run without --native";
const ESC = "\x1b";

// The toolbar row, with the active tool in reverse video.
export function toolbarLine(active: string, width: number): string {
  let line = "";
  let used = 0;
  for (const [index, tool] of TOOLS.entries()) {
    const label = LABELS[index] ?? "";
    if (used + label.length > width) break;
    line += tool.type === active ? `${ESC}[7m${label}${ESC}[0m` : label;
    used += label.length;
  }
  if (used + LIMITS.length <= width) {
    line += `${ESC}[2m${LIMITS}${ESC}[0m`;
    used += LIMITS.length;
  }
  return `${moveTo(1, 1)}${line}${" ".repeat(width - used)}`;
}

// The tool whose label covers a column, counting from 1.
export function toolAt(column: number): string | undefined {
  let end = 0;
  for (const [index, tool] of TOOLS.entries()) {
    end += LABELS[index]?.length ?? 0;
    if (column <= end) return tool.type;
  }
  return undefined;
}

// With the toolbar on the first row, a press there picks a tool, and every other mouse
// position moves up by one row so it counts from the image's top-left corner.
export function routeEvent(
  event: InputEvent,
  cell: { width: number; height: number },
): { tool: string | undefined } | { event: InputEvent } {
  if (event.kind !== "mouse" && event.kind !== "wheel") return { event };
  const y = event.y - cell.height;
  if (event.kind === "mouse" && event.action === "down" && y < 0) {
    return { tool: toolAt(Math.floor(event.x / cell.width) + 1) };
  }
  return { event: { ...event, y } };
}

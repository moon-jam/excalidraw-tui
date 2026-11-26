// Escape sequences for the kitty graphics protocol and the terminal modes the editor
// needs. https://sw.kovidgoyal.net/kitty/graphics-protocol/

const ESC = "\x1b";

function graphics(control: string, payload = ""): string {
  return `${ESC}_G${control};${payload}${ESC}\\`;
}

// Where kitty reads a frame's raw RGBA pixels from: a temporary file, which kitty deletes after
// reading it, but only when its path contains "tty-graphics-protocol" (t=t), or a POSIX shared
// memory object, which kitty unlinks after reading it (t=s).
export type Pixels = { medium: "t" | "s"; name: string };

const base64 = (text: string) => Buffer.from(text).toString("base64");

// Show an image of the size rgba gives, scaled to fill columns x rows cells. C=1 keeps the
// cursor still.
export function place(
  id: number,
  pixels: Pixels,
  columns: number,
  rows: number,
  rgba: { width: number; height: number },
  z = 0,
): string {
  return graphics(
    `a=T,f=32,s=${rgba.width},v=${rgba.height},t=${pixels.medium},i=${id},c=${columns},r=${rows},z=${z},q=2,C=1`,
    base64(pixels.name),
  );
}

// Overwrite a rectangle of image id's first frame. X=1 replaces the pixels instead of blending,
// so transparent pixels clear what was there.
export function edit(
  id: number,
  pixels: Pixels,
  rect: { x: number; y: number; width: number; height: number },
): string {
  return graphics(
    `a=f,r=1,f=32,X=1,t=${pixels.medium},i=${id},x=${rect.x},y=${rect.y},s=${rect.width},v=${rect.height},q=2`,
    base64(pixels.name),
  );
}

export function deleteAllImages(): string {
  return graphics("a=d,d=A,q=2");
}

export const GRAPHICS_PROBE = 31;
export const SHARED_MEMORY_PROBE = 32;

// Ask whether the terminal supports graphics and, given a shared memory object that holds one
// pixel, whether it reads shared memory, then for the window and cell sizes in pixels. Every
// terminal answers the final device attributes query, so its reply marks the end of the answers.
export function query(sharedMemory?: string): string {
  return [
    graphics(`i=${GRAPHICS_PROBE},s=1,v=1,a=q,t=d,f=24`, "AAAA"),
    sharedMemory
      ? graphics(`i=${SHARED_MEMORY_PROBE},s=1,v=1,a=q,t=s,f=32`, base64(sharedMemory))
      : "",
    `${ESC}[14t`,
    `${ESC}[16t`,
    `${ESC}]11;?${ESC}\\`, // background color, to pick a light or dark editor
    `${ESC}[c`,
  ].join("");
}

// kitty keyboard flags: 1 disambiguate, 2 report press/repeat/release, 4 report alternate
// keys, 8 report every key as an escape code, 16 include the text a key produces. With 4, a
// key's release names the plain key (r) even while an input method such as Zhuyin is on.
const KEYBOARD_FLAGS = 1 | 2 | 4 | 8 | 16;

export const ENTER = [
  `${ESC}[?1049h`, // alternate screen
  `${ESC}[?25l`, // hide cursor
  `${ESC}[?1003h`, // report all mouse motion
  `${ESC}[?1006h`, // SGR mouse encoding
  `${ESC}[?1016h`, // SGR coordinates in pixels
  `${ESC}[?2004h`, // bracketed paste
  `${ESC}[>${KEYBOARD_FLAGS}u`,
].join("");

export const LEAVE = [
  deleteAllImages(),
  `${ESC}[<u`,
  `${ESC}[?2004l`,
  `${ESC}[?1016l`,
  `${ESC}[?1006l`,
  `${ESC}[?1003l`,
  `${ESC}[?25h`,
  `${ESC}[?1049l`,
].join("");

// OSC 22, kitty's mouse pointer shapes, named as in CSS: > pushes a shape, = replaces the top
// one, and < pops back to what the terminal showed before.
export function pointerShape(operation: ">" | "=" | "<", name = ""): string {
  return `${ESC}]22;${operation}${name}${ESC}\\`;
}

// OSC 52: set the system clipboard to text.
export function copyToClipboard(text: string): string {
  return `${ESC}]52;c;${base64(text)}${ESC}\\`;
}

export function moveTo(row: number, column: number): string {
  return `${ESC}[${row};${column}H`;
}

// Text with its control characters spelled out, such as \x1b, so a file name or an error
// quoting a drawing cannot send the terminal escape sequences, like OSC 52 to the clipboard.
export function printable(text: string): string {
  return text.replace(/\p{Cc}/gu, (c) => `\\x${c.charCodeAt(0).toString(16).padStart(2, "0")}`);
}

export function statusLine(row: number, text: string, width: number): string {
  const line = ` ${printable(text)}`.slice(0, width).padEnd(width);
  return `${moveTo(row, 1)}${ESC}[7m${line}${ESC}[0m`;
}

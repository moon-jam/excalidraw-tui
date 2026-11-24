// Escape sequences for the kitty graphics protocol and the terminal modes the editor
// needs. https://sw.kovidgoyal.net/kitty/graphics-protocol/

const ESC = "\x1b";

function graphics(control: string, payload = ""): string {
  return `${ESC}_G${control};${payload}${ESC}\\`;
}

// Show an image that kitty reads from a temporary file and deletes afterwards, scaled to
// fill columns x rows cells. The file holds a PNG, or raw RGBA pixels when rgba gives their
// size. kitty only deletes files whose path contains "tty-graphics-protocol". C=1 keeps
// the cursor still.
export function placeFile(
  id: number,
  path: string,
  columns: number,
  rows: number,
  rgba?: { width: number; height: number },
): string {
  const format = rgba ? `f=32,s=${rgba.width},v=${rgba.height}` : "f=100";
  return graphics(
    `a=T,${format},t=t,i=${id},c=${columns},r=${rows},q=2,C=1`,
    Buffer.from(path).toString("base64"),
  );
}

export function deleteImage(id: number): string {
  return graphics(`a=d,d=I,i=${id},q=2`);
}

export function deleteAllImages(): string {
  return graphics("a=d,d=A,q=2");
}

// Ask whether the terminal supports graphics, then for the window and cell sizes in
// pixels. Every terminal answers the final device attributes query, so its reply marks
// the end of the answers.
export const QUERY = [
  graphics("i=31,s=1,v=1,a=q,t=d,f=24", "AAAA"),
  `${ESC}[14t`,
  `${ESC}[16t`,
  `${ESC}]11;?${ESC}\\`, // background color, to pick a light or dark editor
  `${ESC}[c`,
].join("");

// kitty keyboard flags: 1 disambiguate, 2 report press/repeat/release, 8 report every
// key as an escape code, 16 include the text a key produces.
const KEYBOARD_FLAGS = 1 | 2 | 8 | 16;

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

// OSC 52: set the system clipboard to text.
export function copyToClipboard(text: string): string {
  return `${ESC}]52;c;${Buffer.from(text).toString("base64")}${ESC}\\`;
}

export function moveTo(row: number, column: number): string {
  return `${ESC}[${row};${column}H`;
}

export function statusLine(row: number, text: string, width: number): string {
  const line = ` ${text}`.slice(0, width).padEnd(width);
  return `${moveTo(row, 1)}${ESC}[7m${line}${ESC}[0m`;
}

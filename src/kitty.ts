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
  // iTerm2 3.7.7 keeps the old image under a new one with the same id, so drop it first.
  return (
    graphics(`a=d,d=I,i=${id},q=2`) +
    graphics(
      `a=T,f=32,s=${rgba.width},v=${rgba.height},t=${pixels.medium},i=${id},c=${columns},r=${rows},z=${z},q=2,C=1`,
      base64(pixels.name),
    )
  );
}

// Overwrite a rectangle of image id's first frame. X=1 replaces the pixels instead of blending,
// so transparent pixels clear what was there. C=1 is there because kitty 0.45 to 0.48 read that
// mode from C instead of X (kitty issue 10379); other terminals ignore C in a frame edit. It can
// go once Linux distributions no longer ship those kitty versions.
export function edit(
  id: number,
  pixels: Pixels,
  rect: { x: number; y: number; width: number; height: number },
): string {
  return graphics(
    `a=f,r=1,f=32,X=1,C=1,t=${pixels.medium},i=${id},x=${rect.x},y=${rect.y},s=${rect.width},v=${rect.height},q=2`,
    base64(pixels.name),
  );
}

// By id, which also deletes the virtual placement that Unicode placeholders show.
export function deleteImages(): string {
  return graphics("a=d,d=I,i=1,q=2") + graphics("a=d,d=I,i=2,q=2");
}

// Inside tmux. tmux passes a sequence on to the terminal outside only wrapped like this, with
// every ESC doubled, and only with its allow-passthrough option on.
export function passthrough(sequence: string): string {
  return `${ESC}Ptmux;${sequence.replaceAll(ESC, ESC + ESC)}${ESC}\\`;
}

// Inside tmux, an image shows through Unicode placeholders: text that tmux draws in the pane,
// moves with it, and clears when the pane is hidden. Transmit the image and create its virtual
// placement, named p=id so another image can be placed over it, then print placeholders().
export function placeVirtual(
  id: number,
  pixels: Pixels,
  columns: number,
  rows: number,
  rgba: { width: number; height: number },
): string {
  return graphics(
    `a=T,f=32,s=${rgba.width},v=${rgba.height},t=${pixels.medium},i=${id},p=${id},U=1,c=${columns},r=${rows},q=2`,
    base64(pixels.name),
  );
}

// Transmit an image without showing it.
export function transmit(
  id: number,
  pixels: Pixels,
  rgba: { width: number; height: number },
): string {
  return graphics(
    `a=t,f=32,s=${rgba.width},v=${rgba.height},t=${pixels.medium},i=${id},q=2`,
    base64(pixels.name),
  );
}

// Show image id over the virtual placement of image parent, wherever its placeholders are.
export function placeOver(id: number, parent: number, columns: number, rows: number, z: number) {
  return graphics(`a=p,i=${id},p=${id},P=${parent},Q=${parent},c=${columns},r=${rows},z=${z},q=2`);
}

const PLACEHOLDER = "\u{10EEEE}";
const DIACRITICS = (
  "0305 030D 030E 0310 0312 033D 033E 033F 0346 034A 034B 034C 0350 0351 0352 0357 035B 0363 0364 " +
  "0365 0366 0367 0368 0369 036A 036B 036C 036D 036E 036F 0483 0484 0485 0486 0487 0592 0593 0594 " +
  "0595 0597 0598 0599 059C 059D 059E 059F 05A0 05A1 05A8 05A9 05AB 05AC 05AF 05C4 0610 0611 0612 " +
  "0613 0614 0615 0616 0617 0657 0658 0659 065A 065B 065D 065E 06D6 06D7 06D8 06D9 06DA 06DB 06DC " +
  "06DF 06E0 06E1 06E2 06E4 06E7 06E8 06EB 06EC 0730 0732 0733 0735 0736 073A 073D 073F 0740 0741 " +
  "0743 0745 0747 0749 074A 07EB 07EC 07ED 07EE 07EF 07F0 07F1 07F3 0816 0817 0818 0819 081B 081C " +
  "081D 081E 081F 0820 0821 0822 0823 0825 0826 0827 0829 082A 082B 082C 082D 0951 0953 0954 0F82 " +
  "0F83 0F86 0F87 135D 135E 135F 17DD 193A 1A17 1A75 1A76 1A77 1A78 1A79 1A7A 1A7B 1A7C 1B6B 1B6D " +
  "1B6E 1B6F 1B70 1B71 1B72 1B73 1CD0 1CD1 1CD2 1CDA 1CDB 1CE0 1DC0 1DC1 1DC3 1DC4 1DC5 1DC6 1DC7 " +
  "1DC8 1DC9 1DCB 1DCC 1DD1 1DD2 1DD3 1DD4 1DD5 1DD6 1DD7 1DD8 1DD9 1DDA 1DDB 1DDC 1DDD 1DDE 1DDF " +
  "1DE0 1DE1 1DE2 1DE3 1DE4 1DE5 1DE6 1DFE 20D0 20D1 20D4 20D5 20D6 20D7 20DB 20DC 20E1 20E7 20E9 " +
  "20F0 2CEF 2CF0 2CF1 2DE0 2DE1 2DE2 2DE3 2DE4 2DE5 2DE6 2DE7 2DE8 2DE9 2DEA 2DEB 2DEC 2DED 2DEE " +
  "2DEF 2DF0 2DF1 2DF2 2DF3 2DF4 2DF5 2DF6 2DF7 2DF8 2DF9 2DFA 2DFB 2DFC 2DFD 2DFE 2DFF A66F A67C " +
  "A67D A6F0 A6F1 A8E0 A8E1 A8E2 A8E3 A8E4 A8E5 A8E6 A8E7 A8E8 A8E9 A8EA A8EB A8EC A8ED A8EE A8EF " +
  "A8F0 A8F1 AAB0 AAB2 AAB3 AAB7 AAB8 AABE AABF AAC1 FE20 FE21 FE22 FE23 FE24 FE25 FE26 10A0F " +
  "10A38 1D185 1D186 1D187 1D188 1D189 1D1AA 1D1AB 1D1AC 1D1AD 1D242 1D243 1D244"
)
  .split(" ")
  .map((hex) => String.fromCodePoint(Number.parseInt(hex, 16)));

// Each cell is U+10EEEE in a 256-color foreground that names the image, with its row and column
// as diacritics from kitty's rowcolumn-diacritics.txt. kitty could count a bare cell on from the
// one before, but tmux redraws part of a row, such as the right of a floating pane, from the middle.
export function placeholders(id: number, columns: number, rows: number): string {
  let text = `${ESC}[38;5;${id}m`;
  for (let row = 0; row < Math.min(rows, DIACRITICS.length); row++) {
    text += moveTo(row + 1, 1);
    for (let column = 0; column < Math.min(columns, DIACRITICS.length); column++) {
      text += PLACEHOLDER + DIACRITICS[row] + DIACRITICS[column];
    }
  }
  return `${text}${ESC}[39m`;
}

export const GRAPHICS_PROBE = 31;
export const SHARED_MEMORY_PROBE = 32;
export const EDIT_PROBE = 33;

// Ask whether the terminal reads a temporary file and, given one, a shared memory object, each
// holding one pixel, how large the window and a cell are in pixels, its background color,
// whether it reports the mouse in pixels (DECRQM 1016) and keys in kitty keyboard mode. Every
// terminal answers the final device attributes query, so its reply marks the end of the answers.
// tmux answers all but the first two itself, and sends kitty's answers to those nowhere.
export function query(
  file: string,
  sharedMemory: string | undefined,
  wrap: (sequence: string) => string,
): string {
  const probe = (id: number, medium: string, name: string) =>
    wrap(graphics(`a=q,i=${id},s=1,v=1,f=32,t=${medium}`, base64(name)));
  return [
    // kitty reads these in order, so once the file is gone, the shared memory was read too.
    sharedMemory ? probe(SHARED_MEMORY_PROBE, "s", sharedMemory) : "",
    probe(GRAPHICS_PROBE, "t", file),
    `${ESC}[14t`,
    `${ESC}[16t`,
    `${ESC}]11;?${ESC}\\`, // background color, to pick a light or dark editor
    // Whether the terminal overwrites part of an image (a=f), as kitty and Ghostty do and
    // WezTerm does not: only the edit answers, since the image's own transmission is quiet.
    wrap(graphics(`a=t,i=${EDIT_PROBE},s=1,v=1,f=32,t=d,q=1`, "AAAAAA==")),
    wrap(graphics(`a=f,r=1,i=${EDIT_PROBE},s=1,v=1,f=32,t=d`, "AAAAAA==")),
    wrap(graphics(`a=d,d=I,i=${EDIT_PROBE},q=2`)),
    `${ESC}[?1016$p`,
    `${ESC}[?u`,
    `${ESC}[c`,
  ].join("");
}

// kitty keyboard flags: 1 disambiguate, 2 report press/repeat/release, 4 report alternate
// keys, 8 report every key as an escape code, 16 include the text a key produces. With 4, a
// shortcut also names its key on a US layout, q for Ctrl+Q, while Zhuyin types ㄆ there.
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
  `${ESC}[<u`,
  `${ESC}[?2004l`,
  `${ESC}[?1016l`,
  `${ESC}[?1006l`,
  `${ESC}[?1003l`,
  `${ESC}[?25h`,
  `${ESC}[?1049l`,
].join("");

// iTerm2 reads OSC 22 only as one of a fixed set of X11 cursor names, and shows the arrow for any
// other name. The set is the table in screenSetPointerShape in iTerm2's PTYSession.m, as of 3.6.6:
// https://github.com/gnachman/iTerm2/blob/v3.6.6/sources/PTYSession.m#L15322-L15344
export const X11_POINTERS: Record<string, string> = {
  default: "left_ptr",
  text: "xterm",
  pointer: "hand2",
  crosshair: "crosshair",
  "ew-resize": "sb_h_double_arrow",
  "ns-resize": "sb_v_double_arrow",
};

// OSC 22, the mouse pointer's shape, named as in CSS. kitty and Ghostty both set a bare name, and
// an empty one gives back the terminal's own pointer. kitty's > and < stack is left out, because
// Ghostty reads ">crosshair" as an unknown name and keeps its pointer.
export function pointerShape(name = ""): string {
  return `${ESC}]22;${name}${ESC}\\`;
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

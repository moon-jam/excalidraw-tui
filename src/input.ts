// Turns the bytes kitty sends into events. The terminal is put in kitty keyboard
// mode (every key is a CSI ... u sequence with press/repeat/release) and SGR pixel
// mouse mode (CSI < b ; x ; y M/m with coordinates in pixels). tmux supports neither, and
// sends keys in the legacy encoding and the mouse in cells; see InputParser's legacy and cell.

export type Mods = { shift: boolean; alt: boolean; ctrl: boolean; meta: boolean };
export type Button = "left" | "middle" | "right";

export type InputEvent =
  | { kind: "mouse"; action: "down" | "up"; button: Button; x: number; y: number; mods: Mods }
  | { kind: "mouse"; action: "move"; x: number; y: number; mods: Mods }
  | { kind: "wheel"; dx: number; dy: number; x: number; y: number; mods: Mods }
  // key names the key as a browser's KeyboardEvent.key does, unshifted: "a", "Enter",
  // "ArrowLeft", "Shift", ...
  // swallowed: a release whose press never came, because an input method took the press.
  | {
      kind: "key";
      action: "down" | "up";
      key: string;
      text: string;
      mods: Mods;
      repeat?: boolean;
      swallowed?: boolean;
    }
  // Text that arrives without a key event: a paste (bracketed by the terminal) or an IME commit.
  | { kind: "text"; text: string; paste: boolean }
  | { kind: "report"; report: Report };

export type Report =
  | { type: "graphics"; id: number; ok: boolean }
  | { type: "textArea"; width: number; height: number }
  | { type: "cell"; width: number; height: number }
  | { type: "background"; luminance: number }
  // DECRQM: 0 is a mode the terminal does not know, 1 set, 2 reset.
  | { type: "mode"; mode: number; value: number }
  // The answer to the kitty keyboard query.
  | { type: "keyboard" }
  | { type: "deviceAttributes" }
  // The answer to a status query (DSR 5), once the terminal has read all that came before it.
  | { type: "status" };

const ESC = "\x1b";
const NO_MODS: Mods = { shift: false, alt: false, ctrl: false, meta: false };

// kitty encodes modifiers as 1 + bits: shift 1, alt 2, ctrl 4, super 8, hyper 16, meta 32.
// Super is the Command key on macOS, which browsers call Meta.
export function decodeMods(value: number): Mods {
  const bits = Math.max(0, value - 1);
  return {
    shift: (bits & 1) !== 0,
    alt: (bits & 2) !== 0,
    ctrl: (bits & 4) !== 0,
    meta: (bits & (8 | 32)) !== 0,
  };
}

const LETTER_KEYS: Record<string, string> = {
  A: "ArrowUp",
  B: "ArrowDown",
  C: "ArrowRight",
  D: "ArrowLeft",
  H: "Home",
  F: "End",
  P: "F1",
  Q: "F2",
  S: "F4",
};

const TILDE_KEYS: Record<number, string> = {
  2: "Insert",
  3: "Delete",
  5: "PageUp",
  6: "PageDown",
  7: "Home",
  8: "End",
  11: "F1",
  12: "F2",
  13: "F3",
  14: "F4",
  15: "F5",
  17: "F6",
  18: "F7",
  19: "F8",
  20: "F9",
  21: "F10",
  23: "F11",
  24: "F12",
};

const CODE_KEYS: Record<number, string> = {
  9: "Tab",
  13: "Enter",
  27: "Escape",
  32: "Space",
  127: "Backspace",
  57399: "0",
  57400: "1",
  57401: "2",
  57402: "3",
  57403: "4",
  57404: "5",
  57405: "6",
  57406: "7",
  57407: "8",
  57408: "9",
  57409: ".",
  57410: "/",
  57411: "*",
  57412: "-",
  57413: "+",
  57414: "Enter",
  57415: "=",
  57441: "Shift",
  57442: "Control",
  57443: "Alt",
  57444: "Meta",
  57447: "Shift",
  57448: "Control",
  57449: "Alt",
  57450: "Meta",
};

function keyFromCode(code: number): string | undefined {
  const named = CODE_KEYS[code];
  if (named) return named;
  // Other private-use codes are keys the editor has no use for (Caps Lock, media keys).
  if (code >= 57344 && code <= 63743) return undefined;
  return String.fromCodePoint(code);
}

// Keys held down now, by name, to tell a release whose press an input method swallowed.
type Held = Set<string>;

function keyEvent(
  key: string,
  modsField: string | undefined,
  text = "",
  held: Held = new Set(),
): InputEvent | undefined {
  const [modValue, eventType] = (modsField ?? "1").split(":");
  const mods = decodeMods(Number(modValue) || 1);
  if (eventType === "3") {
    if (held.delete(key)) return { kind: "key", action: "up", key, text: "", mods };
    return { kind: "key", action: "up", key, text: "", mods, swallowed: true };
  }
  held.add(key);
  if (eventType === "2") return { kind: "key", action: "down", key, text, mods, repeat: true };
  return { kind: "key", action: "down", key, text, mods };
}

// Whether a key's text is what the key types: the key itself (a, 中, é on a layout with that
// key), Space's space, or one printable ASCII character such as Shift+a's "A" or Shift+1's "!".
function typesItself(key: string, text: string): boolean {
  const own = key === "Space" ? " " : [...key].length === 1 ? key : "";
  return text === own || (own !== "" && /^[\x20-\x7e]$/.test(text));
}

type Cell = { width: number; height: number };

function parseCsi(
  params: string,
  final: string,
  held: Held,
  cell: Cell | undefined,
): InputEvent | undefined {
  if (final === "u" && params.startsWith("?")) return report({ type: "keyboard" });
  if (final === "$y") {
    const [mode = 0, value = 0] = params.slice(1).split(";").map(Number);
    return report({ type: "mode", mode, value });
  }
  if (final === "u") {
    const [codes, modsField, textField] = params.split(";");
    const [primary, , base] = (codes ?? "").split(":").map((c) => Number(c) || 0);
    // A shortcut names the key where it sits on a US layout, which kitty gives as the base
    // layout key when the layout types something else there: ㄆ for q while Zhuyin is on.
    const shortcut = decodeMods(Number((modsField ?? "1").split(":")[0]) || 1);
    const code = base && (shortcut.ctrl || shortcut.meta) ? base : (primary ?? 0);
    const text = textField
      ? String.fromCodePoint(...textField.split(":").map((c) => Number(c)))
      : "";
    // Text with no key behind it, such as an input method's commit, comes with key code 0.
    if (code === 0) return text ? { kind: "text", text, paste: false } : undefined;
    const key = keyFromCode(code);
    if (!key) return undefined;
    // An input method commits its text on the key that ends composing, such as Enter or Space
    // for Zhuyin, so text the key does not type itself is a commit, not a key press. The key's
    // release still comes, and is not a swallowed press.
    if (text && !typesItself(key, text)) {
      held.add(key);
      return { kind: "text", text, paste: false };
    }
    return keyEvent(key, modsField, text, held);
  }
  if (final === "M" || final === "m") return parseMouse(params, final === "M", cell);
  if (final === "~") {
    const [num, modsField] = params.split(";");
    const key = TILDE_KEYS[Number(num)];
    return key ? keyEvent(key, modsField, "", held) : undefined;
  }
  if (final === "t") {
    const [kind, height, width] = params.split(";").map(Number);
    if (kind === 4) return report({ type: "textArea", width: width ?? 0, height: height ?? 0 });
    if (kind === 6) return report({ type: "cell", width: width ?? 0, height: height ?? 0 });
    return undefined;
  }
  if (final === "c" && params.startsWith("?")) return report({ type: "deviceAttributes" });
  if (final === "n" && params === "0") return report({ type: "status" });
  const letter = LETTER_KEYS[final];
  if (letter) return keyEvent(letter, params.split(";")[1], "", held);
  return undefined;
}

function report(value: Report): InputEvent {
  return { kind: "report", report: value };
}

// With cell, the terminal reports cells, which become the pixel at the cell's center.
function parseMouse(params: string, pressed: boolean, cell?: Cell): InputEvent | undefined {
  if (!params.startsWith("<")) return undefined;
  const [b = 0, column = 1, row = 1] = params.slice(1).split(";").map(Number);
  const x = cell ? (column - 1) * cell.width + Math.floor(cell.width / 2) + 1 : column;
  const y = cell ? (row - 1) * cell.height + Math.floor(cell.height / 2) + 1 : row;
  const mods: Mods = {
    shift: (b & 4) !== 0,
    alt: (b & 8) !== 0,
    ctrl: (b & 16) !== 0,
    meta: false,
  };
  // SGR coordinates start at 1.
  const px = x - 1;
  const py = y - 1;
  if (b & 64) {
    const dir = b & 3;
    return {
      kind: "wheel",
      dx: dir === 2 ? -1 : dir === 3 ? 1 : 0,
      dy: dir === 0 ? -1 : dir === 1 ? 1 : 0,
      x: px,
      y: py,
      mods,
    };
  }
  if (b & 32) return { kind: "mouse", action: "move", x: px, y: py, mods };
  const button = (["left", "middle", "right"] as const)[b & 3];
  // Button 3 without motion is a release whose button the terminal did not track.
  if (!button) return { kind: "mouse", action: "up", button: "left", x: px, y: py, mods };
  return { kind: "mouse", action: pressed ? "down" : "up", button, x: px, y: py, mods };
}

// The answer to OSC 11 looks like rgb:1e1e/1e1e/2e2e, with 1 to 4 hex digits per channel.
function parseLuminance(value: string): number | undefined {
  const match = /^rgb:([0-9a-f]+)\/([0-9a-f]+)\/([0-9a-f]+)$/i.exec(value);
  if (!match) return undefined;
  const [r, g, b] = match.slice(1).map((hex) => Number.parseInt(hex, 16) / (16 ** hex.length - 1));
  return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
}

const PASTE_START = `${ESC}[200~`;
const PASTE_END = `${ESC}[201~`;

// Alt, or Cmd on macOS, where Option types characters and kitty sends Cmd+z to tmux as Alt+z.
const ESC_MODIFIER = process.platform === "darwin" ? "meta" : "alt";

// The legacy encoding of one key at the start of rest, which carries no releases, so the key
// is pressed and released at once: the bytes the key types, a control byte for Ctrl and a
// letter, ESC before a key for Alt. An ESC with one byte after it, as in ESC [, is a key too,
// since tmux writes each key whole and every longer sequence it sends has more bytes.
function legacyKey(rest: string): { events: InputEvent[]; length: number } | undefined {
  const escaped = rest.length > 1 && rest[0] === ESC;
  const byte = escaped ? (rest[1] ?? "") : (rest[0] ?? "");
  if (escaped && rest.length > 2 && "[]_PO".includes(byte)) {
    const letter = byte === "O" ? LETTER_KEYS[rest[2] ?? ""] : undefined;
    return letter ? pressed(letter, "", NO_MODS, 3) : undefined;
  }
  const code = byte.charCodeAt(0);
  if (code >= 0x80) return undefined;
  const mods = { ...NO_MODS, [ESC_MODIFIER]: escaped };
  const length = escaped ? 2 : 1;
  const named = {
    "\r": "Enter",
    "\n": "Enter",
    "\t": "Tab",
    "\x7f": "Backspace",
    "\b": "Backspace",
  };
  const name = named[byte as keyof typeof named] ?? (byte === ESC ? "Escape" : undefined);
  if (name) return pressed(name, "", mods, length);
  if (byte === " ") return pressed("Space", " ", mods, length);
  if (code < 0x20) {
    const key = String.fromCharCode(code + 0x40).toLowerCase();
    return pressed(code === 0 ? "Space" : key, "", { ...mods, ctrl: true }, length);
  }
  const key = byte.toLowerCase();
  return pressed(key, escaped ? "" : byte, { ...mods, shift: key !== byte }, length);
}

function pressed(key: string, text: string, mods: Mods, length: number) {
  const events: InputEvent[] = [
    { kind: "key", action: "down", key, text, mods },
    { kind: "key", action: "up", key, text: "", mods },
  ];
  return { events, length };
}

export class InputParser {
  private buffer = "";
  private held: Held = new Set();
  // Keys in the legacy encoding, as tmux sends them.
  legacy = false;
  // Mouse positions in cells of this many pixels, as tmux sends them.
  cell?: Cell;

  feed(chunk: string): InputEvent[] {
    this.buffer += chunk;
    const events: InputEvent[] = [];
    let i = 0;
    while (i < this.buffer.length) {
      const rest = this.buffer.slice(i);
      const key = this.legacy ? legacyKey(rest) : undefined;
      if (key) {
        events.push(...key.events);
        i += key.length;
        continue;
      }
      if (rest.startsWith(PASTE_START)) {
        const end = rest.indexOf(PASTE_END);
        if (end === -1) break;
        events.push({ kind: "text", text: rest.slice(PASTE_START.length, end), paste: true });
        i += end + PASTE_END.length;
        continue;
      }
      if (rest.startsWith(`${ESC}]`)) {
        // OSC replies end with BEL or with ST (ESC \\).
        const bel = rest.indexOf("\u0007");
        const st = rest.indexOf(`${ESC}\\`);
        const ends = [bel, st].filter((at) => at > 0);
        if (ends.length === 0) break;
        const end = Math.min(...ends);
        const body = rest.slice(2, end);
        const separator = body.indexOf(";");
        if (body.slice(0, separator) === "11") {
          const luminance = parseLuminance(body.slice(separator + 1));
          if (luminance !== undefined) events.push(report({ type: "background", luminance }));
        }
        i += end + (end === st ? 2 : 1);
        continue;
      }
      if (rest.startsWith(`${ESC}_G`)) {
        const end = rest.indexOf(`${ESC}\\`);
        if (end === -1) break;
        // A reply such as i=31;OK, or i=32;EBADF:... for an error.
        const [control = "", message] = rest.slice(3, end).split(";");
        const id = Number(/(?:^|,)i=(\d+)/.exec(control)?.[1]);
        events.push(report({ type: "graphics", id, ok: message === "OK" }));
        i += end + 2;
        continue;
      }
      if (rest.startsWith(`${ESC}[`)) {
        const body = rest.slice(2);
        const match = /^([0-9:;<?]*)(\$?[A-Za-z~])/.exec(body);
        if (!match) {
          if (/^[0-9:;<?]*\$?$/.test(body)) break; // incomplete, wait for more bytes
          i += 2;
          continue;
        }
        const event = parseCsi(match[1] ?? "", match[2] ?? "", this.held, this.cell);
        if (this.legacy && event?.kind === "key") {
          // No release comes in the legacy encoding, so a key is released as soon as it is
          // pressed, and a release that comes anyway was already given.
          if (event.action === "down") {
            this.held.delete(event.key);
            events.push(event, { ...event, action: "up", text: "", repeat: undefined });
          }
        } else if (event) {
          events.push(event);
        }
        i += 2 + match[0].length;
        continue;
      }
      if (rest === ESC) break;
      // Plain bytes only arrive for IME commits; kitty keyboard mode encodes keys. In the legacy
      // encoding, an ASCII byte after the commit is a key of its own.
      let end = 0;
      for (const c of rest) {
        if (end > 0 && (c === ESC || (this.legacy && c < "\x80"))) break;
        end += c.length;
      }
      const text = rest.slice(0, end);
      if (rest.startsWith(ESC)) {
        i += 1;
        continue;
      }
      events.push({ kind: "text", text, paste: false });
      i += text.length;
    }
    this.buffer = this.buffer.slice(i);
    return events;
  }
}

export function isShortcut(event: InputEvent, key: string): boolean {
  return (
    event.kind === "key" &&
    ((event.action === "down" && !event.repeat) || event.swallowed === true) &&
    event.key.toLowerCase() === key &&
    (event.mods.ctrl || event.mods.meta)
  );
}

export { NO_MODS };

export type Press = { button: string; x: number; y: number; at: number; count: number };

// The terminal reports single presses. Count repeated presses the way a browser does, so a
// double-click on a shape starts editing its text.
export function countPress(
  last: Press,
  event: { button: string; x: number; y: number },
  at: number,
  slop: number,
): Press {
  const repeated =
    last.button === event.button &&
    at - last.at < 500 &&
    Math.abs(last.x - event.x) <= slop &&
    Math.abs(last.y - event.y) <= slop;
  return { button: event.button, x: event.x, y: event.y, at, count: repeated ? last.count + 1 : 1 };
}

// The terminal reports every pixel of mouse motion and each move takes the editor about a
// frame, so a move followed by another is stale. Excalidraw itself handles only the latest
// drag move in each animation frame, so a freehand stroke loses no more points than in a
// browser.
export function takeNext(queue: InputEvent[]): InputEvent | undefined {
  const stale = (event: InputEvent | undefined) =>
    event?.kind === "mouse" && event.action === "move";
  let event = queue.shift();
  while (stale(event) && stale(queue[0])) event = queue.shift();
  return event;
}

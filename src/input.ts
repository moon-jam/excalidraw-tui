// Turns the bytes kitty sends into events. The terminal is put in kitty keyboard
// mode (every key is a CSI ... u sequence with press/repeat/release) and SGR pixel
// mouse mode (CSI < b ; x ; y M/m with coordinates in pixels).

export type Mods = { shift: boolean; alt: boolean; ctrl: boolean; meta: boolean };
export type Button = "left" | "middle" | "right";

export type InputEvent =
  | { kind: "mouse"; action: "down" | "up"; button: Button; x: number; y: number; mods: Mods }
  // drag: a button is held, so every point counts (a freehand stroke bends at each one).
  | { kind: "mouse"; action: "move"; drag: boolean; x: number; y: number; mods: Mods }
  | { kind: "wheel"; dx: number; dy: number; x: number; y: number; mods: Mods }
  // key is a Playwright key name: "a", "Enter", "ArrowLeft", "Shift", ...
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
  | { type: "graphics"; ok: boolean }
  | { type: "textArea"; width: number; height: number }
  | { type: "cell"; width: number; height: number }
  | { type: "background"; luminance: number }
  | { type: "deviceAttributes" };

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

function parseCsi(params: string, final: string, held: Held): InputEvent | undefined {
  if (final === "u") {
    const [codes, modsField, textField] = params.split(";");
    const code = Number((codes ?? "").split(":")[0]);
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
  if (final === "M" || final === "m") return parseMouse(params, final === "M");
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
  const letter = LETTER_KEYS[final];
  if (letter) return keyEvent(letter, params.split(";")[1], "", held);
  return undefined;
}

function report(value: Report): InputEvent {
  return { kind: "report", report: value };
}

function parseMouse(params: string, pressed: boolean): InputEvent | undefined {
  if (!params.startsWith("<")) return undefined;
  const [b = 0, x = 1, y = 1] = params.slice(1).split(";").map(Number);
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
  if (b & 32) return { kind: "mouse", action: "move", drag: (b & 3) !== 3, x: px, y: py, mods };
  const button = (["left", "middle", "right"] as const)[b & 3];
  // Button 3 without motion is a release whose button the terminal did not track.
  if (!button) return { kind: "mouse", action: "up", button: "left", x: px, y: py, mods };
  return { kind: "mouse", action: pressed ? "down" : "up", button, x: px, y: py, mods };
}

// The answer to OSC 11 looks like rgb:1e1e/1e1e/2e2e, with 1 to 4 hex digits per channel.
export function parseLuminance(value: string): number | undefined {
  const match = /^rgb:([0-9a-f]+)\/([0-9a-f]+)\/([0-9a-f]+)$/i.exec(value);
  if (!match) return undefined;
  const [r, g, b] = match.slice(1).map((hex) => Number.parseInt(hex, 16) / (16 ** hex.length - 1));
  return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
}

const PASTE_START = `${ESC}[200~`;
const PASTE_END = `${ESC}[201~`;

export class InputParser {
  private buffer = "";
  private held: Held = new Set();

  feed(chunk: string): InputEvent[] {
    this.buffer += chunk;
    const events: InputEvent[] = [];
    let i = 0;
    while (i < this.buffer.length) {
      const rest = this.buffer.slice(i);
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
        const body = rest.slice(3, end);
        events.push(report({ type: "graphics", ok: body.split(";")[1] === "OK" }));
        i += end + 2;
        continue;
      }
      if (rest.startsWith(`${ESC}[`)) {
        const body = rest.slice(2);
        const match = /^([0-9:;<?]*)([A-Za-z~])/.exec(body);
        if (!match) {
          if (/^[0-9:;<?]*$/.test(body)) break; // incomplete, wait for more bytes
          i += 2;
          continue;
        }
        const event = parseCsi(match[1] ?? "", match[2] ?? "", this.held);
        if (event) events.push(event);
        i += 2 + match[0].length;
        continue;
      }
      if (rest === ESC) break;
      // Plain bytes only arrive for IME commits; kitty keyboard mode encodes keys.
      const next = rest.indexOf(ESC, 1);
      const text = next === -1 ? rest : rest.slice(0, next);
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

// Ctrl or Cmd with key, pressed, or released after an input method swallowed the press.
export function isShortcut(event: InputEvent, key: string): boolean {
  return (
    event.kind === "key" &&
    ((event.action === "down" && !event.repeat) || event.swallowed === true) &&
    event.key.toLowerCase() === key &&
    (event.mods.ctrl || event.mods.meta)
  );
}

export { NO_MODS };

// The last mouse press, and how many presses in a row landed on the same spot.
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

// The terminal reports every pixel of mouse motion and each move takes the editor about
// a frame, so a hover move followed by another is stale. Drag moves all count, since a
// freehand stroke bends at each one, unless latestDrag says the editor only needs a drag's
// latest position. Take the next event worth sending.
export function takeNext(queue: InputEvent[], latestDrag = false): InputEvent | undefined {
  const stale = (event: InputEvent | undefined) =>
    event?.kind === "mouse" && event.action === "move" && (latestDrag || !event.drag);
  let event = queue.shift();
  while (stale(event) && stale(queue[0])) event = queue.shift();
  return event;
}

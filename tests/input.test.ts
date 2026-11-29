import { describe, expect, it } from "vitest";
import { countPress, decodeMods, InputParser, isShortcut, takeNext } from "../src/input.ts";

const parse = (bytes: string) => new InputParser().feed(bytes);

describe("keys", () => {
  it("reads a press and a release in kitty keyboard mode", () => {
    expect(parse("\x1b[114u\x1b[114;1:3u")).toEqual([
      { kind: "key", action: "down", key: "r", text: "", mods: decodeMods(1) },
      { kind: "key", action: "up", key: "r", text: "", mods: decodeMods(1) },
    ]);
  });

  it("keeps the text a shifted key produces", () => {
    const [event] = parse("\x1b[97;2;65u");
    expect(event).toMatchObject({ key: "a", text: "A", mods: { shift: true } });
  });

  it("names functional keys the way a browser's KeyboardEvent.key does", () => {
    const keys = parse("\x1b[13u\x1b[27u\x1b[127u\x1b[1;1D\x1b[3~\x1b[57441u").map((e) =>
      e.kind === "key" ? e.key : e.kind,
    );
    expect(keys).toEqual(["Enter", "Escape", "Backspace", "ArrowLeft", "Delete", "Shift"]);
  });

  it("treats Command as Meta so Cmd+S saves", () => {
    const [event] = parse("\x1b[115;9u");
    expect(event).toMatchObject({ mods: { meta: true } });
    expect(event && isShortcut(event, "s")).toBe(true);
  });

  it("ignores private-use keys the editor cannot use", () => {
    expect(parse("\x1b[57358u")).toEqual([]);
  });
});

describe("mouse", () => {
  it("reads SGR pixel coordinates starting at zero", () => {
    expect(parse("\x1b[<0;401;301M\x1b[<32;600;420M\x1b[<0;600;420m")).toEqual([
      { kind: "mouse", action: "down", button: "left", x: 400, y: 300, mods: expect.any(Object) },
      { kind: "mouse", action: "move", x: 599, y: 419, mods: expect.any(Object) },
      { kind: "mouse", action: "up", button: "left", x: 599, y: 419, mods: expect.any(Object) },
    ]);
  });

  it("reads wheel direction and held Ctrl", () => {
    const [event] = parse("\x1b[<81;10;10M");
    expect(event).toMatchObject({ kind: "wheel", dx: 0, dy: 1, mods: { ctrl: true } });
  });
});

describe("parser", () => {
  it("waits for the rest of a sequence split across reads", () => {
    const parser = new InputParser();
    expect(parser.feed("\x1b[<0;40")).toEqual([]);
    expect(parser.feed("1;301M")).toHaveLength(1);
  });

  it("returns pasted and IME text as text", () => {
    expect(parse("\x1b[200~hello\nworld\x1b[201~中文")).toEqual([
      { kind: "text", text: "hello\nworld", paste: true },
      { kind: "text", text: "中文", paste: false },
    ]);
  });

  it("reads the terminal's answers to the capability query", () => {
    const reports = parse(
      "\x1b_Gi=31;OK\x1b\\\x1b_Gi=32;EBADF:Failed to read image file\x1b\\\x1b[4;800;1200t\x1b[6;32;16t\x1b[?62;c",
    ).map((e) => (e.kind === "report" ? e.report : undefined));
    expect(reports).toEqual([
      { type: "graphics", id: 31, ok: true },
      { type: "graphics", id: 32, ok: false },
      { type: "textArea", width: 1200, height: 800 },
      { type: "cell", width: 16, height: 32 },
      { type: "deviceAttributes" },
    ]);
  });

  it("reads the background color as luminance, with ST or BEL endings", () => {
    const [dark, light] = parse("\x1b]11;rgb:1e1e/1e1e/2e2e\x1b\\\x1b]11;rgb:ff/ff/ff\x07").map(
      (e) => (e.kind === "report" && e.report.type === "background" ? e.report.luminance : -1),
    );
    expect(dark).toBeLessThan(0.2);
    expect(light).toBeCloseTo(1);
  });
});

describe("inside tmux", () => {
  // tmux sends keys in the legacy encoding and the mouse in cells, here of 18x40 pixels.
  const tmux = (bytes: string) => {
    const parser = new InputParser();
    parser.legacy = true;
    parser.cell = { width: 18, height: 40 };
    return parser.feed(bytes);
  };
  const keys = (events: ReturnType<typeof parse>) =>
    events.map((e) => (e.kind === "key" ? `${e.action} ${e.key} ${e.text}` : e.kind));

  it("reads the answers that tell it apart from kitty", () => {
    expect(parse("\x1b[?1016;0$y\x1b[?31u").map((e) => e.kind === "report" && e.report)).toEqual([
      { type: "mode", mode: 1016, value: 0 },
      { type: "keyboard" },
    ]);
  });

  it("puts a mouse cell at the pixel at its center", () => {
    expect(tmux("\x1b[<0;10;5M\x1b[<32;11;5M")).toMatchObject([
      { kind: "mouse", action: "down", x: 9 * 18 + 9, y: 4 * 40 + 20 },
      { kind: "mouse", action: "move", x: 10 * 18 + 9, y: 4 * 40 + 20 },
    ]);
  });

  it("presses and releases each key at once, since no release comes", () => {
    expect(keys(tmux("rA \r\x7f\t\x1b[A"))).toEqual([
      "down r r",
      "up r ",
      "down a A",
      "up a ",
      "down Space  ",
      "up Space ",
      "down Enter ",
      "up Enter ",
      "down Backspace ",
      "up Backspace ",
      "down Tab ",
      "up Tab ",
      "down ArrowUp ",
      "up ArrowUp ",
    ]);
    expect(tmux("A")[0]).toMatchObject({ mods: { shift: true } });
  });

  it("reads Ctrl as a control byte, and ESC first as Alt, or Cmd on macOS", () => {
    const [save, , undo, , escapeKey] = tmux("\x13\x1bz\x1b");
    expect(save).toMatchObject({ key: "s", mods: { ctrl: true } });
    const command = process.platform === "darwin" ? "meta" : "alt";
    expect(undo).toMatchObject({ key: "z", text: "", mods: { [command]: true } });
    expect(escapeKey).toMatchObject({ key: "Escape", mods: { ctrl: false } });
    expect(save && isShortcut(save, "s")).toBe(true);
  });

  it("presses a key once when a release comes after all, as from a newer tmux", () => {
    expect(keys(tmux("\x1b[114u\x1b[114;1:3u"))).toEqual(["down r ", "up r "]);
  });

  it("keeps an input method's commit as text, and the key after it as a key", () => {
    expect(keys(tmux("中文r"))).toEqual(["text", "down r r", "up r "]);
  });
});

describe("event queue", () => {
  it("skips hover moves that a later move replaces, but keeps presses in order", () => {
    // Button code 35 is motion with no button held.
    const queue = parse("\x1b[<35;1;1M\x1b[<35;2;2M\x1b[<0;3;3M\x1b[<35;4;4M\x1b[<35;5;5M");
    const taken = [];
    for (let event = takeNext(queue); event; event = takeNext(queue)) taken.push(event);
    expect(taken.map((e) => (e.kind === "mouse" ? `${e.action}@${e.x}` : e.kind))).toEqual([
      "move@1",
      "down@2",
      "move@4",
    ]);
  });
});

describe("dragging", () => {
  it("keeps only the latest of several waiting moves", () => {
    const queue = parse("\x1b[<32;1;1M\x1b[<32;2;9M\x1b[<0;3;1m\x1b[<32;4;1M");
    const taken = [];
    for (let event = takeNext(queue); event; event = takeNext(queue)) taken.push(event);
    expect(taken.map((e) => (e.kind === "mouse" ? `${e.action}@${e.x}` : e.kind))).toEqual([
      "move@1",
      "up@2",
      "move@3",
    ]);
  });

  it("ignores an auto-repeated Ctrl+Q, so holding the key does not confirm a discard", () => {
    const [press, repeat] = parse("\x1b[113;5u\x1b[113;5:2u");
    expect(press && isShortcut(press, "q")).toBe(true);
    expect(repeat && isShortcut(repeat, "q")).toBe(false);
  });
});

describe("clicks", () => {
  const first = countPress(
    { button: "", x: 0, y: 0, at: 0, count: 0 },
    { button: "left", x: 100, y: 100 },
    1000,
    5,
  );

  it("counts a second press nearby and soon as a double-click", () => {
    expect(countPress(first, { button: "left", x: 104, y: 98 }, 1400, 5).count).toBe(2);
  });

  it("starts over after 500 ms, a move, or another button", () => {
    expect(countPress(first, { button: "left", x: 100, y: 100 }, 1500, 5).count).toBe(1);
    expect(countPress(first, { button: "left", x: 110, y: 100 }, 1100, 5).count).toBe(1);
    expect(countPress(first, { button: "right", x: 100, y: 100 }, 1100, 5).count).toBe(1);
  });
});

describe("input methods", () => {
  it("reads committed text that has no key behind it as text", () => {
    expect(parse("\x1b[0;;20013:25991u")).toEqual([{ kind: "text", text: "中文", paste: false }]);
  });
  it("takes text an input method commits on Enter or Space as text, as kitty sends it", () => {
    // Recorded in kitty with macOS Zhuyin: while composing only key releases arrive, then the
    // commit is an Enter repeat carrying the text, then Enter's release.
    const up = (key: string) => ({
      kind: "key",
      action: "up",
      key,
      text: "",
      mods: expect.any(Object),
    });
    // The input method swallowed these keys' presses.
    const swallowed = (key: string) => ({ ...up(key), swallowed: true });
    expect(parse("\x1b[12555;1:3u\x1b[711;1:3u\x1b[32;1:3u")).toEqual([
      swallowed(String.fromCodePoint(12555)),
      swallowed(String.fromCodePoint(711)),
      swallowed("Space"),
    ]);
    expect(parse("\x1b[13;1:2;20320:22909:19990:30028u\x1b[13;1:3u")).toEqual([
      { kind: "text", text: "你好世界", paste: false },
      up("Enter"),
    ]);
    expect(parse("\x1b[13;1:2;21704:25695u")).toEqual([
      { kind: "text", text: "哈摟", paste: false },
    ]);
    expect(parse("\x1b[13;1:2;21834:21834:21834:21834:21834u")).toEqual([
      { kind: "text", text: "啊啊啊啊啊", paste: false },
    ]);
    // Space or a digit that commits Chinese, and a dead key's composed é, are commits too.
    expect(parse("\x1b[32;1;20013u\x1b[49;1;36984u\x1b[101;1;233u").map((e) => e.kind)).toEqual([
      "text",
      "text",
      "text",
    ]);
  });

  it("marks a release whose press an input method swallowed, as kitty sends it", () => {
    // A release with no press before it, as kitty sends for a key an input method took.
    expect(parse("\x1b[114;1:3u")).toEqual([
      { kind: "key", action: "up", key: "r", text: "", mods: expect.any(Object), swallowed: true },
    ]);
    // In English mode the press comes first, so the release is an ordinary one.
    expect(
      parse("\x1b[114;;114u\x1b[114;1:3u").map((e) => e.kind === "key" && e.swallowed === true),
    ).toEqual([false, false]);
    // An input method's commit on Enter is followed by Enter's release, which is not a press.
    const commit = parse("\x1b[13;1:2;27298:26597:27169:25836u\x1b[13;1:3u");
    expect(commit).toEqual([
      { kind: "text", text: String.fromCodePoint(27298, 26597, 27169, 25836), paste: false },
      { kind: "key", action: "up", key: "Enter", text: "", mods: expect.any(Object) },
    ]);
  });

  it("takes Ctrl+S as a shortcut once, whether the input method swallowed the press or not", () => {
    // Zhuyin on: Ctrl's press, then only the release of s.
    expect(parse("\x1b[57442;5u\x1b[115;5:3u").filter((e) => isShortcut(e, "s"))).toHaveLength(1);
    // English: the press of s and its release.
    expect(
      parse("\x1b[57442;5u\x1b[115;5u\x1b[115;5:3u").filter((e) => isShortcut(e, "s")),
    ).toHaveLength(1);
    // Zhuyin on, Ctrl+Q twice: each release counts, so a second one confirms quitting.
    expect(parse("\x1b[113;5:3u\x1b[113;5:3u").filter((e) => isShortcut(e, "q"))).toHaveLength(2);
  });

  it("names a shortcut by its key on a US layout while Zhuyin types a symbol there", () => {
    // Recorded in kitty 0.50.0 with macOS Zhuyin on: Ctrl+Q comes as ㄆ with q as the base
    // layout key. Ctrl+S, by the same layout, would come as ㄋ with s.
    const ctrlQ = "\x1b[57442;5u\x1b[12550::113;5u\x1b[12550::113;5:3u";
    expect(parse(ctrlQ).filter((e) => isShortcut(e, "q"))).toHaveLength(1);
    expect(parse("\x1b[12555::115;5u").filter((e) => isShortcut(e, "s"))).toHaveLength(1);
    // Without Ctrl or Cmd, the key stays what the layout types: r's release comes as ㄐ, with no
    // base layout key, as a tool key does nothing in a browser while Zhuyin is on.
    expect(parse("\x1b[12560;1:3u\x1b[12551::97;1:3u")).toEqual([
      { kind: "key", action: "up", key: "ㄐ", text: "", mods: expect.any(Object), swallowed: true },
      { kind: "key", action: "up", key: "ㄇ", text: "", mods: expect.any(Object), swallowed: true },
    ]);
  });

  it("keeps a key's own text as a key press: Shift's capitals and symbols, Space, other layouts", () => {
    const keys = parse("\x1b[97;2;65u\x1b[49;2;33u\x1b[32;1;32u\x1b[20013;1;20013u\x1b[233;1;233u");
    expect(keys.map((e) => (e.kind === "key" ? `${e.key} ${e.text}` : e.kind))).toEqual([
      "a A",
      "1 !",
      "Space  ",
      "中 中",
      "é é",
    ]);
  });
});

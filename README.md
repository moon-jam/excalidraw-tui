# excalidraw-tui

English | [繁體中文](README.zh-TW.md)

Edit Excalidraw drawings inside the [kitty](https://sw.kovidgoyal.net/kitty/) terminal, with the real Excalidraw editor, so its tools and shortcuts work as they do on excalidraw.com. Excalidraw runs inside excalidraw-tui's own Node process, with no browser, and nothing leaves your machine.

excalidraw-tui is not affiliated with or endorsed by Excalidraw.

![How the terminal, the CLI, and the editor fit together](docs/diagrams/architecture.png)

## Requirements

- kitty, or another terminal with the kitty graphics protocol and the kitty keyboard protocol
- Node.js 24 or later

## Install

```bash
npm install -g github:moon-jam/excalidraw-tui
excalidraw-tui drawing.excalidraw
```

npm builds the CLI while it installs. Drawing uses the `@napi-rs/canvas` package, which npm installs with a prebuilt binary for your platform (about 30 MB on macOS, 37 MB on Linux). To work on excalidraw-tui itself, clone the repository and run `npm ci`, which installs the exact versions in `package-lock.json` and builds, then run `node dist/cli.js drawing.excalidraw`.

excalidraw-tui also runs on [Bun](https://bun.sh): `bun dist/cli.js drawing.excalidraw` from a clone, tested with Bun 1.4.4. It is as fast as on Node: in a pseudo-terminal that answers like kitty on a retina screen, a drag move reached the screen in 6.8 ms (median of 120 moves, three runs) on both Node 26 and Bun, the first frame came after 1.0 to 1.3 seconds on both, and Bun used about 80% of a CPU core while dragging where Node used about 115%.

## Usage

The file is created on the first save if it does not exist. Ctrl+S (or Cmd+S) saves, Ctrl+Q quits; with unsaved changes, press Ctrl+Q twice. Every other key and mouse action goes to Excalidraw, so its own shortcuts work: `r` rectangle, `t` text, `a` arrow, `l` line, double-click a shape to type in it.

- Excalidraw's controls are drawn in the terminal as on excalidraw.com: the toolbar with each tool's letter shortcut (`V` select, `R` rectangle, `D` diamond, `O` ellipse, `A` arrow, `L` line, `P` draw, `T` text, `E` eraser, `H` hand, and the tool lock), the properties panel for the selected shapes or the active tool with its color, arrowhead, and font pickers, the zoom and undo buttons, the context menu on a right-click, and the help on `?`, which lists every shortcut.
- Text: type in any language. Chinese, Japanese, and Korean text from an input method goes in as in a browser, and Excalidraw's hand-drawn font writes it with its Xiaolai font, as on excalidraw.com. Pastes go into the text being edited, or become a new text element.
- Copy in the context menu also puts the shapes on the system clipboard, so they paste into excalidraw.com, and shapes copied on excalidraw.com paste here.
  | Option      | Meaning                                                                        |
  | ----------- | ------------------------------------------------------------------------------ |
  | `--scale N` | Terminal pixels per CSS pixel. Defaults to 2 on retina screens and 1 elsewhere |

Export a drawing to PNG without opening the editor. Export runs Excalidraw's own export and writes the same bytes each time:

```bash
excalidraw-tui export drawing.excalidraw --out drawing.png --scale 2
```

## Limitations and known issues

- Left out: the main menu, the library, inserting images, and the "More tools" menu, which need dialogs or files. Without the main menu, the theme follows the terminal's background color, and a drawing's background color cannot be changed.
- Pinch-to-zoom on a trackpad does nothing: macOS does not pass pinch gestures to programs in a terminal, so kitty has nothing to send. Zoom with Ctrl and the wheel, or with the zoom buttons.
- With an input method such as Zhuyin on, the input method also takes the keys you press for tools and shortcuts, so kitty sends excalidraw-tui only their release; excalidraw-tui acts on the release, so the tool or shortcut still works. The key may stay in the input method's composition, which kitty shows at the cursor, until you clear it with Escape or Backspace: the input method runs in the system, where excalidraw-tui cannot reach it.

## Opening drawings from others

A .excalidraw file is data, and excalidraw-tui treats one from someone else that way:

- Nothing in a drawing runs as code. Excalidraw's own code runs in jsdom, which here never runs code that comes from a page: no `<script>` tags, no inline event handlers such as `onerror`, and no `javascript:` links. Excalidraw keeps a drawing's text as text, and excalidraw-tui starts no other program.
- Nothing leaves the machine. jsdom loads no URL, and excalidraw-tui blocks the network APIs it has. Embedded web pages are not loaded and links do not open.
- Images come only from the drawing itself. An image that names a file path or URL instead of embedding its data is shown as a placeholder, so a drawing cannot read a picture from your disk into an export.
- Text from a drawing or a file name cannot send the terminal escape sequences: the status line and error messages print control characters as `\x1b` and the like.
- The frames for kitty go to a temporary directory only you can enter, and saving writes a new file next to the drawing before replacing it, refusing a symlink planted at that name.

A huge or deeply nested drawing can still make excalidraw-tui slow or run out of memory, as it can in a browser.

## How it works

excalidraw-tui first ran Excalidraw in headless Chrome and showed screenshots of it, the quickest way to get the real editor with its exact drawing. That needed Chrome installed, and every frame went through a full-size screenshot, which was slow on retina screens. It now runs the same Excalidraw bundle in jsdom and draws with Skia, the graphics library Chrome uses, so nothing extra is installed, frames come straight from the canvases, and only the changed part of each frame goes to kitty.

[docs/architecture.md](docs/architecture.md) follows a key press through the terminal, the CLI, and Excalidraw running in a jsdom window, and back as a frame. [docs/parity.md](docs/parity.md) records the pixel-by-pixel comparison with Chrome made before excalidraw-tui stopped using a browser.

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) covers branches, commit messages, pull requests, and the checks. Run `scripts/check.sh main` before opening a pull request; it runs the same checks as CI.

`README.md` and `README.zh-TW.md` say the same thing in English and Traditional Chinese. Change both in the same pull request; `scripts/check.sh` fails when only one changes. If you do not read Chinese, write the Chinese with an AI translation and say so in the pull request; a reviewer checks it.

Coding agents read the skills in `.claude/skills/`: `excalidraw-tui-conventions` for repository rules, `excalidraw-tui-contribute` for pull requests, and `excalidraw-tui-review` for reviews.

## Licenses

excalidraw-tui is under the [MIT license](LICENSE). It bundles Excalidraw (MIT, Copyright (c) 2020 Excalidraw) and the packages Excalidraw uses, and ships Excalidraw's fonts: Excalifont, Virgil, Xiaolai, Assistant, Cascadia Code, Lilita One, and Nunito under the SIL Open Font License 1.1, Comic Shanns under the MIT license, and Liberation Sans 1.05 under Red Hat's GPL v2 license with font exceptions. The build writes the license and copyright of each one to `dist/THIRD_PARTY_LICENSES`, from the packages' license files and the font files themselves, with the upstream license texts kept in `licenses/`. excalidraw-tui is not affiliated with or endorsed by Excalidraw.

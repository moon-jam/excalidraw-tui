# excalidraw-tui

English | [繁體中文](README.zh-TW.md)

Edit Excalidraw drawings inside the [kitty](https://sw.kovidgoyal.net/kitty/) terminal, with the real Excalidraw editor, so its tools and shortcuts work as they do on excalidraw.com. Menu items that open a file dialog or download a file do nothing; save with Ctrl+S and export with `export` instead. The editor runs in a headless Chrome on 127.0.0.1 and nothing leaves your machine.

![How the terminal, the CLI, and the editor fit together](docs/diagrams/architecture.png)

## Requirements

- kitty, or another terminal with the kitty graphics protocol and the kitty keyboard protocol
- Node.js 24 or later
- Google Chrome, or any Chromium-based browser passed with `--browser`. `--native` needs no browser

## Install

```bash
npm install -g github:moon-jam/excalidraw-tui
excalidraw-tui drawing.excalidraw
```

npm builds the CLI while it installs. To work on excalidraw-tui itself, clone the repository and run `npm ci`, which installs the exact versions in `package-lock.json` and builds, then run `node dist/cli.js drawing.excalidraw`.

## Usage

The file is created on the first save if it does not exist. Ctrl+S (or Cmd+S) saves, Ctrl+Q quits; with unsaved changes, press Ctrl+Q twice. Every other key and mouse action goes to Excalidraw, so its own shortcuts work: `r` rectangle, `t` text, `a` arrow, `l` line, double-click a shape to type in it.

| Option           | Meaning                                                                                           |
| ---------------- | ------------------------------------------------------------------------------------------------- |
| `--scale N`      | Terminal pixels per CSS pixel. Defaults to 2 on retina screens and 1 elsewhere                    |
| `--browser PATH` | A Chromium-based browser to use instead of Google Chrome. Also read from `EXCALIDRAW_TUI_BROWSER` |
| `--native`       | Run Excalidraw inside excalidraw-tui instead of Chrome. See below                                 |

Export a drawing to PNG without opening the editor. Export runs Excalidraw's own export inside excalidraw-tui, as `--native` does, so it needs no browser and writes the same bytes each time:

```bash
excalidraw-tui export drawing.excalidraw --out drawing.png --scale 2
```

## Without a browser: `--native`

`excalidraw-tui --native drawing.excalidraw` runs the same Excalidraw editor inside excalidraw-tui's own Node process, so it needs no Chrome, starts faster, and shows every frame at the screen's full resolution. It is new and does less than the Chrome editor:

- Works: drawing rectangles, diamonds, ellipses, arrows, lines, and freehand strokes; typing text, including labels in shapes after a double-click, Chinese and other text from an input method, and pastes; selecting, moving, resizing, and deleting; panning with the wheel, Space and drag, or the hand tool; zooming with Ctrl and the wheel; undo and redo; saving with Ctrl+S. Text already in a drawing is shown.
- Excalidraw's controls are drawn in the terminal as on excalidraw.com: the toolbar with each tool's letter shortcut (`V` select, `R` rectangle, `D` diamond, `O` ellipse, `A` arrow, `L` line, `P` draw, `T` text, `E` eraser, `H` hand, and the tool lock), the properties panel for the selected shapes or the active tool with its color, arrowhead, and font pickers, the zoom and undo buttons, and the context menu on a right-click. Copy in the context menu also puts the shapes on the system clipboard, so they paste into excalidraw.com.
- Left out: the main menu, the library, inserting images, and the "More tools" menu.

`--native` draws with the `@napi-rs/canvas` package, which npm installs with a prebuilt binary for your platform.

## How it works

[docs/architecture.md](docs/architecture.md) follows a key press through the terminal, the CLI, and Chrome, and back as a frame, and explains how `--native` runs Excalidraw without Chrome.

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) covers branches, commit messages, pull requests, and the checks. Run `scripts/check.sh main` before opening a pull request; it runs the same checks as CI.

`README.md` and `README.zh-TW.md` say the same thing in English and Traditional Chinese. Change both in the same pull request; `scripts/check.sh` fails when only one changes.

Coding agents read the skills in `.claude/skills/`: `excalidraw-tui-conventions` for repository rules, `excalidraw-tui-contribute` for pull requests, and `excalidraw-tui-review` for reviews.

## License

[MIT](LICENSE)

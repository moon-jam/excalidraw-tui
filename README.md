# excalidraw-tui

English | [繁體中文](README.zh-TW.md)

Edit Excalidraw drawings inside the [kitty](https://sw.kovidgoyal.net/kitty/) terminal, with the real Excalidraw editor, so its tools and shortcuts work as they do on excalidraw.com. Menu items that open a file dialog or download a file do nothing; save with Ctrl+S and export with `export` instead. The editor runs in a headless Chrome on 127.0.0.1 and nothing leaves your machine.

![How the terminal, the CLI, and the editor fit together](docs/diagrams/architecture.png)

## Requirements

- kitty, or another terminal with the kitty graphics protocol and the kitty keyboard protocol
- Node.js 24 or later
- Google Chrome, or any Chromium-based browser passed with `--browser`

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

Export a drawing to PNG without opening the editor:

```bash
excalidraw-tui export drawing.excalidraw --out drawing.png --scale 2
```

## How it works

[docs/architecture.md](docs/architecture.md) follows a key press through the terminal, the CLI, and Chrome, and back as a frame.

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) covers branches, commit messages, pull requests, and the checks. Run `scripts/check.sh main` before opening a pull request; it runs the same checks as CI.

`README.md` and `README.zh-TW.md` say the same thing in English and Traditional Chinese. Change both in the same pull request; `scripts/check.sh` fails when only one changes.

Coding agents read the skills in `.claude/skills/`: `excalidraw-tui-conventions` for repository rules, `excalidraw-tui-contribute` for pull requests, and `excalidraw-tui-review` for reviews.

## License

[MIT](LICENSE)

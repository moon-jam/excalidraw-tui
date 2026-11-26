# excalidraw-tui

Edit Excalidraw drawings inside the [kitty](https://sw.kovidgoyal.net/kitty/) terminal, with the real Excalidraw editor, so its tools and shortcuts work as they do on excalidraw.com. Excalidraw runs inside excalidraw-tui's own Node process, with no browser, and nothing leaves your machine.

excalidraw-tui is not affiliated with or endorsed by Excalidraw.

![How the terminal, the CLI, and the editor fit together](docs/diagrams/architecture.png)

## Why

You could open excalidraw.com, run it on localhost, or squint at it through a terminal browser like [Carbonyl](https://github.com/fathyb/carbonyl). But the real Excalidraw in your terminal with no browser at all is so cool. Also, it runs smoothly, updates at over 100 fps, and opens in about a second. So here it is.

## Requirements

- kitty, or another terminal with the kitty graphics protocol and the kitty keyboard protocol, also inside tmux 3.3 or later
- Node.js 24 or later, or Bun 1.4.4 or later

## Install

With npm:

```bash
npm install -g @moon-jam/excalidraw-tui
excalidraw-tui drawing.excalidraw
```

With [Bun](https://bun.sh), which is as fast and takes less CPU: while you drag, Bun uses 99% of a CPU core where Node uses 130%, and memory averages about 500 MB on both ([benchmarks](docs/benchmarks.md)):

```bash
bunx --bun @moon-jam/excalidraw-tui drawing.excalidraw
```

`--bun` makes Bun run it instead of Node. The package comes built, with a prebuilt `@napi-rs/canvas` binary for your platform (about 30 MB on macOS, 37 MB on Linux), and on macOS koffi's 1.2 MB native module, which hands frames to kitty in shared memory. To work on excalidraw-tui itself, clone the repository and run `npm ci`, which installs the exact versions in `package-lock.json` and builds, then run `node dist/cli.js drawing.excalidraw`.

## Usage

Ctrl+S (or Cmd+S) saves, and creates the file on the first save. Ctrl+Q quits. With unsaved changes, press Ctrl+Q twice. Everything else works as on excalidraw.com. You can also copy and paste between the two. Press `?` to see every shortcut.

| Option      | Meaning                                                                        |
| ----------- | ------------------------------------------------------------------------------ |
| `--scale N` | Terminal pixels per CSS pixel. Defaults to 2 on retina screens and 1 elsewhere |

Export a drawing to PNG without opening the editor. Export runs Excalidraw's own export and writes the same bytes each time:

```bash
excalidraw-tui export drawing.excalidraw --out drawing.png --scale 2
```

## Limitations and known issues

Not there yet, and may come later:

- Inserting or pasting images. A drawing's images do show.
- The library, the command palette, and search.
- The main menu. Until then, the theme follows the terminal's background color, and a drawing's background color cannot be changed.
- The "More tools" menu.
- Turning a pasted Mermaid definition into shapes; for now it goes in as text. Excalidraw lays the diagram out in a browser, which jsdom cannot do, so this needs a conversion step of its own. Until then, convert it with Mermaid to Excalidraw in excalidraw.com's More tools menu and paste the shapes here.

Probably not coming:

- Pinch-to-zoom on a trackpad: macOS does not pass pinch gestures to programs in a terminal. Zoom with Ctrl and the wheel, or with the zoom buttons.
- Embedded web pages, live collaboration, and text to diagram: they need a browser or the network, and excalidraw-tui uses neither.

Inside tmux, which works from tmux 3.3 when tmux runs in kitty on the same machine:

- excalidraw-tui turns on tmux's `allow-passthrough` option for its own pane while it runs, so kitty's images get through, and sets it back on exit. It changes no other tmux setting.
- tmux reports the mouse in cells, not pixels, so a click lands on the center of the cell under the pointer.
- tmux passes keys on without their releases. Holding Space to pan does not work, so pan with the hand tool or the wheel; Ctrl+Shift+Z comes through as Ctrl+Z; and with an input method on, the keys it takes for itself, such as tool keys, do nothing. On macOS, Cmd shortcuts work.

Known issue:

- With an input method such as Zhuyin on, the input method also takes the keys you press for tools and shortcuts, so kitty sends excalidraw-tui only their release; excalidraw-tui acts on the release, so the tool or shortcut still works. The key may stay in the input method's composition, which kitty shows at the cursor, until you clear it with Escape or Backspace: the input method runs in the system, where excalidraw-tui cannot reach it.

## Security

A .excalidraw file is data, and excalidraw-tui treats one from someone else that way:

- Nothing in a drawing runs as code. Excalidraw's own code runs in jsdom, which here never runs code that comes from a page: no `<script>` tags, no inline event handlers such as `onerror`, and no `javascript:` links. Excalidraw keeps a drawing's text as text, and excalidraw-tui starts no other program.
- Nothing leaves the machine. jsdom loads no URL, and excalidraw-tui blocks the network APIs it has. Embedded web pages are not loaded and links do not open.
- Images come only from the drawing itself. An image that names a file path or URL instead of embedding its data is shown as a placeholder, so a drawing cannot read a picture from your disk into an export.
- Text from a drawing or a file name cannot send the terminal escape sequences: the status line and error messages print control characters as `\x1b` and the like.
- The frames for kitty go to shared memory objects only you can open, or to a temporary directory only you can enter, and saving writes a new file next to the drawing before replacing it, refusing a symlink planted at that name.

A huge or deeply nested drawing can still make excalidraw-tui slow or run out of memory, as it can in a browser.

## How it works

excalidraw-tui first ran Excalidraw in headless Chrome and showed screenshots of it, the quickest way to get the real editor with its exact drawing. That needed Chrome installed, and every frame went through a full-size screenshot, which was slow on retina screens. It now runs the same Excalidraw bundle in jsdom and draws with Skia, the graphics library Chrome uses, so nothing extra is installed, frames come straight from the canvases, and only the changed part of each frame goes to kitty.

[docs/architecture.md](docs/architecture.md) follows a key press through the terminal, the CLI, and Excalidraw running in a jsdom window, and back as a frame. [docs/parity.md](docs/parity.md) records the pixel-by-pixel comparison with Chrome made before excalidraw-tui stopped using a browser.

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) covers branches, commit messages, pull requests, and the checks. Run `scripts/check.sh main` before opening a pull request; it runs the same checks as CI.

Coding agents read the skills in `.claude/skills/`: `excalidraw-tui-conventions` for repository rules, `excalidraw-tui-contribute` for pull requests, and `excalidraw-tui-review` for reviews.

## Licenses

excalidraw-tui is under the [MIT license](LICENSE). It bundles Excalidraw (MIT, Copyright (c) 2020 Excalidraw) and the packages Excalidraw uses, and ships Excalidraw's fonts: Excalifont, Virgil, Xiaolai, Assistant, Cascadia Code, Lilita One, and Nunito under the SIL Open Font License 1.1, Comic Shanns under the MIT license, and Liberation Sans 1.05 under Red Hat's GPL v2 license with font exceptions. The build writes the license and copyright of each one to `dist/THIRD_PARTY_LICENSES`, from the packages' license files and the font files themselves, with the upstream license texts kept in `licenses/`. excalidraw-tui is not affiliated with or endorsed by Excalidraw.

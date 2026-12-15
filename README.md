# excalidraw-tui

[![npm](https://img.shields.io/npm/v/@moon-jam/excalidraw-tui)](https://www.npmjs.com/package/@moon-jam/excalidraw-tui)
[![License: MIT](https://img.shields.io/github/license/moon-jam/excalidraw-tui)](LICENSE)

Edit Excalidraw drawings inside [kitty](https://sw.kovidgoyal.net/kitty/) or [Ghostty](https://ghostty.org), with the real Excalidraw editor, so its tools and shortcuts work as they do on excalidraw.com. Excalidraw runs inside excalidraw-tui's own Node process, with no browser, and nothing leaves your machine.

![excalidraw-tui running in kitty](docs/demo.webp)

_excalidraw-tui is not affiliated with or endorsed by Excalidraw._

## Why

You could open excalidraw.com or run it on localhost in a browser. If you really want to open it in the terminal, a tool like [terminal-browser](https://github.com/zenbu-labs/terminal-browser) can run Chromium in the terminal and already shows Excalidraw sharp and responsive.

But if you just want Excalidraw itself in the terminal or find something cool to draw in the terminal, I think you've come to the right place. It can create or open an Excalidraw file and runs very smoothly (30 fps by default, can up to 80+ fps with no limit on a MacBook Air M4)! Also, it works independently without Chromium and takes about half the memory of terminal-browser, with affordable CPU usage ([benchmarks](docs/benchmarks.md#compared-with-excalidraw-in-terminal-browser)).

## Requirements

- kitty or Ghostty; it is also compatible with tmux 3.3 or later
- Node.js 24 or later, or Bun 1.4.4 or later. Node.js 22 also works, but it takes more CPU when you drag, because its V8 does not have an option that excalidraw-tui uses to run garbage collection less often.

It works best in kitty and Ghostty. On macOS, Ghostty can't show the move and diagonal resize pointers yet, so the pointer stays an arrow over a selected shape and at its corners ([discussion](https://github.com/ghostty-org/ghostty/discussions/15456)).

Other terminals that support the kitty graphics protocol can run it too, but not as well:

- iTerm2 can't update part of an image, so excalidraw-tui redraws the whole window on every change. As a result, drawing is a bit slower and blurrier. iTerm2 also knows fewer pointer names, so the mouse pointer only changes to some shapes, such as the hand and the resize arrows.
- WezTerm has the same problem, and it is also slow to show each image, so drawing lags. It is fine for viewing a drawing. The mouse pointer doesn't change its shape, because WezTerm doesn't support pointer shapes. You can turn on `enable_kitty_keyboard` in its config to get full keyboard support.
- VS Code's terminal, Terminal.app, and Alacritty can't show the images, so excalidraw-tui doesn't work there.

Other terminals haven't been tried yet. To see whether yours can run it, run `excalidraw-tui doctor` in it. It asks the terminal what excalidraw-tui needs, draws a few squares, asks what you see, and tells you what works and what excalidraw-tui does instead. Please include its output when you report a problem with a terminal.

excalidraw-tui has been tried on macOS and on Linux (Fedora), but not on Windows yet. If you run into any problems, welcome to [report them](https://github.com/moon-jam/excalidraw-tui/issues) or [contribute](#contributing) a PR.

## Install

To try it without installing anything:

```bash
npx @moon-jam/excalidraw-tui
```

To install it with npm:

```bash
npm install -g @moon-jam/excalidraw-tui
excalidraw-tui drawing.excalidraw
```

With [Bun](https://bun.sh), which takes less CPU than Node with about the same memory ([benchmarks](docs/benchmarks.md#results)):

```bash
bunx --bun @moon-jam/excalidraw-tui drawing.excalidraw
```

`--bun` makes Bun run it instead of Node. To type only `excalidraw-tui`, add `alias excalidraw-tui='bunx --bun @moon-jam/excalidraw-tui'` to your shell's startup file, such as `~/.zshrc`.

## Usage

Run `excalidraw-tui` or `excalidraw-tui <your-filename>` to start a new drawing or open one. Press Ctrl+S (or Cmd+S) to save, which creates the file if it doesn't exist. Press Ctrl+Q to quit, if existing unsaved changes, press Ctrl+Q twice to quit without saving. Everything else works as on excalidraw.com. You can also copy and paste between the two. Press `?` to see every shortcut.

| Option        | Meaning                                                                        |
| ------------- | ------------------------------------------------------------------------------ |
| `--scale N`   | Terminal pixels per CSS pixel. Defaults to 2 on retina screens and 1 elsewhere |
| `--max-fps N` | Frames a second at most: 30 unless set, 0 for no cap                           |

excalidraw-tui draws at most 30 fps by default, which is smooth enough for drawing. For smoother motion, you can raise it to 60 or higher, though it uses more CPU while dragging (see the [benchmarks](docs/benchmarks.md#frame-rate-caps) for how the frame rate affects CPU usage on my MacBook Air M4). Incidentally, the maximum fps doesn't slow down the first move after a pause; it is always quick, as the benchmarks show.

To set an option once, run `excalidraw-tui config maxFps 60`; `excalidraw-tui config` lists what is set, and `excalidraw-tui config maxFps default` goes back to the default. The settings live in `~/.config/excalidraw-tui/config.json`, or under `$XDG_CONFIG_HOME` when it is set. Options on the command line win.

To export a drawing as a PNG, run the `export` command:

```bash
excalidraw-tui export drawing.excalidraw --out drawing.png --scale 2
```

## Roadmap

Not there yet, and may come later:

- Adding images to a drawing, by inserting or pasting them.
- Maybe a Vim mode, not yet worked out: for example, typing commands after `:`, and Vim's keys while editing text.
- An AI agent that helps draw the diagram.
- Turning a pasted Mermaid definition into shapes. Until then, it goes in as text; convert it with Mermaid to Excalidraw in excalidraw.com's More tools menu and paste the shapes here.
- The library.
- The command palette.
- The main menu:
  - Opening another drawing.
  - Exporting images. Until then, run the `export` command.
  - Finding text on the canvas.
  - Resetting the canvas.
  - Switching the theme. Until then, it follows the terminal's background color.
  - Changing the canvas background color.
- The "More tools" menu:
  - The frame tool.
  - The laser pointer.
  - Mermaid to Excalidraw.

## Limitations

Probably not coming:

- Pinch-to-zoom on a trackpad: macOS does not pass pinch gestures to programs in a terminal. Zoom with Ctrl and the wheel, or with the zoom buttons.
- Embedded web pages: they need a browser.
- Live collaboration: it needs the network, and excalidraw-tui does not connect to it.
- Text to diagram, Excalidraw's AI that draws a diagram from a description: it needs the network too.

Planned:

- Custom keyboard shortcuts. Some Excalidraw shortcuts conflict with the terminal's own, so they never reach excalidraw-tui. For example, Cmd+Enter edits the points of a line in Excalidraw, but it opens a new window in kitty and toggles full screen in Ghostty. For now, right-click the line and choose "Edit line".

### Inside tmux

tmux works from 3.3, when it runs in kitty on the same machine:

- excalidraw-tui turns on tmux's `allow-passthrough` option for its own pane while it runs, so kitty's images get through, and sets it back on exit. It changes no other tmux setting.
- tmux reports the mouse in cells, not pixels, so a click lands on the center of the cell under the pointer.
- Holding Space to pan does not work, since tmux passes keys on without their releases. Pan with the hand tool or the wheel.
- Ctrl+Shift+Z comes through as Ctrl+Z. On macOS, Cmd shortcuts work.
- In tmux 3.8 and later, Alt (Option) and drag is seen as moving the tmux pane, so duplicating shapes does not work as expected in excalidraw-tui. To pass it on and keep moving panes everywhere else, you can add this to `~/.tmux.conf`:

  ```tmux
  bind -n M-MouseDrag1Pane if -F "#{mouse_any_flag}" { send -M } { move-pane -M }
  ```

## How it works

![How the terminal, the CLI, and the editor fit together](docs/diagrams/architecture.png)

When you press a key or move the mouse, kitty sends it to `InputParser`, and `Editor` hands it to Excalidraw as the DOM events a browser would send. Excalidraw draws the drawing on its canvases, and `Overlay` draws its toolbar, panels, and menus, which are HTML that jsdom cannot draw. `Editor` reads both as pixels, and `Terminal` sends kitty the parts that changed as two images, the controls over the drawing.

excalidraw-tui runs the Excalidraw bundle in jsdom and draws with Skia, the graphics library Chrome uses, so nothing extra is installed. It doesn't run Excalidraw in headless Chrome because that needs Chrome installed, and every frame would be a full-size screenshot, which is slow on retina screens.

[docs/architecture.md](docs/architecture.md) explains each step in detail, along with the optimizations that keep it smooth and what else was tried.

## Security

You can safely open a .excalidraw file from someone else.

- Nothing in a drawing runs as code. excalidraw-tui runs Excalidraw in jsdom with its `runScripts` option set to `"outside-only"`, so only the Excalidraw code excalidraw-tui loads itself runs: a `<script>` tag, an inline event handler such as `onerror`, or a `javascript:` link in the page does not. Excalidraw also shows a drawing's text as text, so a drawing cannot put any of these into the page. excalidraw-tui starts no other program.
- Nothing leaves the machine. jsdom loads no URL, and excalidraw-tui blocks the network APIs it has. Embedded web pages are not loaded and links do not open.
- Images come only from the drawing itself. An image that names a file path or URL instead of embedding its data is shown as a placeholder, so a drawing cannot read a picture from your disk into an export.
- Text from a drawing or a file name cannot send the terminal escape sequences: the status line and error messages print control characters as `\x1b` and the like.
- Frames for kitty go to shared memory, or to a temporary directory when kitty cannot read shared memory, and only you can open either. Saving writes a new file beside the drawing, then renames it over the drawing; it refuses a symlink already at the new file's name, so it cannot be tricked into overwriting another file.

A huge or deeply nested drawing can still make excalidraw-tui slow or run out of memory, as it can in a browser.

## Contributing

To work on excalidraw-tui, clone the repository and run `npm ci`, which installs the exact versions in `package-lock.json` and builds. Then `npm run dev drawing.excalidraw` opens the editor and reopens it each time you save a source file, which clears what you drew and did not save. [CONTRIBUTING.md](CONTRIBUTING.md) covers branches, commit messages, pull requests, and the checks. Run `scripts/check.sh main` before opening a pull request; it runs the same checks as CI.

Coding agents read the skills in `.claude/skills/`: `excalidraw-tui-conventions` for repository rules, `excalidraw-tui-contribute` for pull requests, and `excalidraw-tui-review` for reviews.

## Licenses

excalidraw-tui is under the [MIT license](LICENSE).

It bundles Excalidraw (MIT, Copyright (c) 2020 Excalidraw) and the packages Excalidraw uses. It also ships Excalidraw's fonts, which have their own licenses:

- Excalifont, Virgil, Xiaolai, Assistant, Cascadia Code, Lilita One, and Nunito are under the SIL Open Font License 1.1.
- Comic Shanns is under the MIT license.
- Liberation Sans 1.05 is under Red Hat's GPL v2 license with font exceptions.

The installed package has a `dist/THIRD_PARTY_LICENSES` file that lists the license and copyright of each one, and the full license texts are in the [`licenses`](licenses) folder of this repository.

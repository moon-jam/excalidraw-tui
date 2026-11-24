# Architecture

excalidraw-tui shows the real Excalidraw editor inside the kitty terminal. It does not reimplement any editing: a headless Chrome runs Excalidraw on 127.0.0.1, the terminal shows that page as images, and the CLI forwards the terminal's keys and mouse to the page.

![The kitty terminal, the Node CLI, and the Excalidraw page in headless Chrome](diagrams/architecture.png)

## The three layers

| Layer           | Code                                   | What it does                                                                                                                            |
| --------------- | -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| kitty terminal  | (kitty itself)                         | Shows PNG frames with the kitty graphics protocol and reports every key and mouse event in kitty keyboard mode and SGR pixel mouse mode |
| Node CLI        | `src/`                                 | Decodes terminal input, drives Chrome, draws frames, saves the file                                                                     |
| Excalidraw page | `web/main.tsx`, built into `dist/web/` | The unmodified `@excalidraw/excalidraw` editor, plus `window.tui`, a small bridge for saving and exporting                              |

## From a key press to a new frame

1. kitty sends bytes such as `ESC [ 114 u` (the `r` key pressed) or `ESC [ < 0 ; 401 ; 301 M` (left button down at pixel 400, 300) to the CLI's stdin.
2. `InputParser` in `src/input.ts` turns them into `InputEvent` values. Key names follow Playwright (`"r"`, `"Enter"`, `"ArrowLeft"`), and mouse positions stay in terminal pixels.
3. `run()` in `src/app.ts` queues the events and applies them one at a time. `takeNext()` drops a mouse move when a newer move is already waiting, because each move costs the browser about one frame.
4. `Editor.input()` in `src/editor.ts` divides pixel positions by the scale and sends the event through Playwright. It holds Shift, Ctrl, Alt, and Meta to match each event, and counts repeated clicks so a double-click reaches Excalidraw as one.
5. Chrome repaints and sends a screencast frame over CDP. `Editor` draws it at once; it is at the page's CSS size, which kitty scales up. Once the page has been still for 120 ms, `Editor.settle()` captures one frame at full resolution, so a retina screen ends up sharp.
6. `Terminal.draw()` in `src/terminal.ts` writes the PNG to a temporary file and tells kitty to show it over the editor's cells. kitty reads the file and deletes it.

## Saving

Ctrl+S (or Cmd+S) calls `window.tui.serialize()`, which uses Excalidraw's own `serializeAsJSON`, and `writeScene()` in `src/scene.ts` writes a sibling file and renames it over the drawing, so a crash never leaves half a file. The terminal view draws a transparent background so the drawing sits on the terminal's own background; saving and exporting write the drawing's original `viewBackgroundColor` instead.

## Start and exit

At start the CLI asks the terminal whether it supports the kitty graphics protocol, how large the window and a cell are in pixels, and what its background color is. A dark background selects Excalidraw's dark theme. Cells taller than 28 pixels mean a retina screen, which renders at scale 2 unless `--scale` says otherwise.

On exit, `Terminal.leave()` deletes the images, pops the kitty keyboard flags, turns mouse reporting and bracketed paste off, leaves the alternate screen, and restores the cursor. `Editor.close()` closes Chrome and the local server.

## Glossary

| Term                 | Meaning                                                                                                               |
| -------------------- | --------------------------------------------------------------------------------------------------------------------- |
| frame                | One PNG of the editor page, shown in the terminal                                                                     |
| draft frame          | A screencast frame at the page's CSS size, drawn while the page changes                                               |
| scale                | Terminal pixels per CSS pixel. 2 on a retina screen                                                                   |
| viewport             | The editor page's size in CSS pixels: the terminal minus the status line, divided by the scale                        |
| kitty keyboard mode  | The terminal mode where every key arrives as `CSI code ; modifiers : event u`, with separate press and release events |
| SGR pixel mouse mode | The terminal mode where mouse events arrive as `CSI < button ; x ; y M` with x and y in pixels                        |
| bridge               | `window.tui` in the page: `serialize()`, `version()`, `exportPng()`                                                   |

# Architecture

excalidraw-tui shows the real Excalidraw editor inside the kitty terminal. It does not reimplement any editing: a headless Chrome runs Excalidraw on 127.0.0.1, the terminal shows that page as images, and the CLI forwards the terminal's keys and mouse to the page. With `--native`, Excalidraw runs inside the CLI's own process instead; see [The native editor](#the-native-editor).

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
3. `run()` in `src/app.ts` queues the events and applies them one at a time through the `Editor` interface in `src/editor.ts`, which `ChromeEditor` and `NativeEditor` implement. `takeNext()` drops a mouse move when a newer move is already waiting, because each move costs the browser about one frame.
4. `ChromeEditor.input()` in `src/editor.ts` divides pixel positions by the scale and sends the event through Playwright. It holds Shift, Ctrl, Alt, and Meta to match each event, and counts repeated clicks so a double-click reaches Excalidraw as one.
5. Chrome repaints and sends a screencast frame over CDP. `ChromeEditor` draws it at once; it is at the page's CSS size, which kitty scales up. Once the page has been still for 120 ms, `ChromeEditor.sharpen()` captures one frame at full resolution, so a retina screen ends up sharp.
6. `Terminal.draw()` in `src/terminal.ts` writes the frame to a temporary file and tells kitty to show it over the editor's cells. kitty reads the file and deletes it.

## Saving

Ctrl+S (or Cmd+S) calls `window.tui.serialize()`, which uses Excalidraw's own `serializeAsJSON`, and `writeScene()` in `src/scene.ts` writes a sibling file and renames it over the drawing, so a crash never leaves half a file. The terminal view draws a transparent background so the drawing sits on the terminal's own background; saving and exporting write the drawing's original `viewBackgroundColor` instead. `excalidraw-tui export` opens the drawing in `NativeEditor` without a terminal and calls `window.tui.exportPng()`, which runs Excalidraw's `exportToBlob`; @napi-rs/canvas encodes the PNG.

## Start and exit

At start the CLI asks the terminal whether it supports the kitty graphics protocol, how large the window and a cell are in pixels, and what its background color is. A dark background selects Excalidraw's dark theme. Cells taller than 28 pixels mean a retina screen, which renders at scale 2 unless `--scale` says otherwise.

On exit, `Terminal.leave()` deletes the images, pops the kitty keyboard flags, turns mouse reporting and bracketed paste off, leaves the alternate screen, and restores the cursor. `ChromeEditor.close()` closes Chrome and the local server.

## The native editor

`excalidraw-tui --native` runs the same page bundle, `dist/web/main.js` built from `web/main.tsx`, inside the CLI's own Node process. `NativeEditor` in `src/native.ts` gives it a [jsdom](https://github.com/jsdom/jsdom) window to run in and [@napi-rs/canvas](https://github.com/Brooooooklyn/canvas), a binding to Skia (the graphics library Chrome draws with), to draw with, so no browser starts.

![The kitty terminal and the Node CLI, with Excalidraw in a jsdom window inside it](diagrams/native.png)

1. `openPage()` creates the jsdom window and evaluates the bundle with `window.eval`. jsdom runs no `<script>` and loads no images, styles, or frames, has no `fetch`, and `stubBrowser()` makes `XMLHttpRequest` and `WebSocket` throw, so nothing reaches the network.
2. jsdom has no layout, so `stubBrowser()` reports the viewport's size for every element and adds what Excalidraw needs and jsdom lacks: `matchMedia`, `ResizeObserver`, `FontFace`, `document.fonts`, and `Path2D` from @napi-rs/canvas, which draws freehand strokes. `navigator.platform` follows the machine, so Excalidraw takes Cmd on macOS and Ctrl elsewhere, as in Chrome.
3. `Scheduler` gives the page `requestAnimationFrame` and `setImmediate`. A frame runs as soon as something asks for one rather than on a 60 Hz clock, so a mouse move is drawn at once; a request made during frame callbacks waits 16 ms, as in a browser, because Excalidraw keeps one animation asking for every frame.
4. `NativeEditor.input()` turns an `InputEvent` into the DOM events a browser sends: pointer, mouse, click, and dblclick events on the interactive canvas, wheel events with `ctrlKey` for zoom, and keyboard events on the focused element with `key` and `code` as on a US layout (`domKey()` and `domCode()`). It then waits until React and Excalidraw have nothing left to run and the frame has gone out. Because each move costs about a frame, `takeNext()` keeps only the latest of several waiting drag moves for this editor. Excalidraw itself handles only the latest drag move in each animation frame, so a freehand stroke loses no more points than in a browser.
5. Any paint on a canvas queues a flush. `flush()` draws Excalidraw's canvases (static, new element, interactive) onto one, reads its pixels, and sends them as a raw RGBA frame if they differ from the last one. Excalidraw's dark theme is a CSS filter on its canvases, `invert(93%) hue-rotate(180deg)`, which jsdom does not apply, so `flush()` draws the canvases through the same filter.
6. `Terminal.draw()` writes the raw pixels to a temporary file and sends them with `f=32` and their size, so no PNG is encoded. Raw frames are about 14.6 MB at 2394x1520, which took about 7 ms to write; encoding the same frame as a PNG took node-canvas, the canvas library used before, about 100 ms even at its fastest setting.

Excalidraw's controls are HTML, which jsdom keeps but does not lay out or draw. `Overlay` in `src/ui.ts` places the toolbar, the properties panel and the color, arrowhead, and font pickers it opens, the zoom and undo buttons, and the context menu where Excalidraw's CSS puts them on excalidraw.com, from the HTML as it is (which controls exist, which is active), and draws them with Excalidraw's own SVG icons and CSS colors into a layer that `flush()` draws over the canvases. Each drawn control keeps the element it stands for. `NativeEditor.mouse()` sends a mouse event to the element under the pointer, as a browser does, so a click on a drawn button reaches Excalidraw's own handler and is undoable; a press keeps its element until release, a press on the opacity slider sets the input's value, a press on a text input such as the color picker's hex code focuses it, and a right press sends `contextmenu`. A `MutationObserver` on the page marks the layer stale whenever the HTML changes. The build also keeps Excalidraw in its desktop layout at any size (`NATIVE_PATCHES` in `scripts/build.ts`), since the overlay draws that layout.

Excalidraw copies with `navigator.clipboard.writeText`, which `stubBrowser()` keeps in memory for Excalidraw's own pastes and passes to `Terminal.copy()`, which puts the text on the system clipboard with OSC 52. Copy, cut, and paste shortcuts become `copy`, `cut`, and `paste` events, as in a browser.

`registerFonts()` registers Excalidraw's own WOFF2 fonts from `dist/web/fonts`. Excalidraw splits each font into files that each hold a range of characters, and a browser picks the file for each character. Skia uses one file per family name, so each file gets its own name, and `expandFont()` turns a family in `ctx.font` into the list of its files.

Excalidraw edits text in a `<textarea>` over the canvas and leaves the text being edited off the canvas. jsdom keeps the textarea but nothing draws it, so the build (`NATIVE_PATCHES` in `scripts/build.ts`) lets the page keep that text on the canvas when `window.__tuiNative` is set, and `drawCaret()` draws the caret and the selection over it from the textarea's selection and `window.tui.editingText()`. jsdom does not type into a textarea either: when the page does not handle a key, `editText()` does what a browser's textarea does (typing, Enter, Backspace, Delete, the arrows, Home, End, Shift to select, select all) and sends the `beforeinput` and `input` events Excalidraw listens for. A paste or IME commit goes into the textarea; a paste outside text editing goes to Excalidraw as a `paste` event, which adds a text element, or shapes when the text is Excalidraw's clipboard JSON.

The native editor leaves out the main menu, the library, inserting images, and the "More tools" menu.

## Glossary

| Term                 | Meaning                                                                                                               |
| -------------------- | --------------------------------------------------------------------------------------------------------------------- |
| frame                | One image of the editor shown in the terminal: a PNG from Chrome, or raw RGBA pixels from the native editor           |
| draft frame          | A screencast frame at the page's CSS size, drawn while the page changes                                               |
| scale                | Terminal pixels per CSS pixel. 2 on a retina screen                                                                   |
| viewport             | The editor page's size in CSS pixels: the terminal minus the status line, divided by the scale                        |
| kitty keyboard mode  | The terminal mode where every key arrives as `CSI code ; modifiers : event u`, with separate press and release events |
| SGR pixel mouse mode | The terminal mode where mouse events arrive as `CSI < button ; x ; y M` with x and y in pixels                        |
| bridge               | `window.tui` in the page: `serialize()`, `version()`, `exportPng()`, `editingText()`                                  |
| native editor        | `NativeEditor` in `src/native.ts`: Excalidraw in a jsdom window in the CLI's process, chosen with `--native`          |
| overlay              | `Overlay` in `src/ui.ts`: Excalidraw's HTML controls, placed and drawn into the native editor's frames                |

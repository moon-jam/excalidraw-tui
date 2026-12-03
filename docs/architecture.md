# Architecture

excalidraw-tui shows the real Excalidraw editor inside the kitty terminal. It does not reimplement any editing: Excalidraw's own bundle runs in a [jsdom](https://github.com/jsdom/jsdom) window inside the CLI's Node process, [@napi-rs/canvas](https://github.com/Brooooooklyn/canvas) (a binding to Skia, the graphics library Chrome draws with) draws its canvases, the terminal shows the pixels as images, and the CLI turns the terminal's keys and mouse into the DOM events a browser would send. No browser starts and nothing reaches the network.

![The kitty terminal, the Node CLI, and Excalidraw in a jsdom window inside it](diagrams/architecture.png)

## The three layers

| Layer           | Code                                   | What it does                                                                                                                                             |
| --------------- | -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| kitty terminal  | (kitty itself)                         | Shows raw RGBA frames with the kitty graphics protocol and reports every key and mouse event in kitty keyboard mode and SGR pixel mouse mode             |
| Node CLI        | `src/`                                 | Decodes terminal input, runs the Excalidraw page in jsdom, draws Excalidraw's controls, sends frames, saves the file                                     |
| Excalidraw page | `web/main.tsx`, built into `dist/web/` | The `@excalidraw/excalidraw` editor with two small build-time changes (`PATCHES` in `scripts/build.ts`), plus `window.tui`, a bridge for saving and more |

## From a key press to a new frame

1. kitty sends bytes such as `ESC [ 114 u` (the `r` key pressed) or `ESC [ < 0 ; 401 ; 301 M` (left button down at pixel 400, 300) to the CLI's stdin.
2. `InputParser` in `src/input.ts` turns them into `InputEvent` values. Key names follow a browser's `KeyboardEvent.key` (`"r"`, `"Enter"`, `"ArrowLeft"`), and mouse positions stay in terminal pixels. Text that arrives without a key of its own, a paste or an input method's commit, becomes a text event; see [Input methods](#input-methods).
3. `run()` in `src/app.ts` queues the events and applies them one at a time through `Editor.input()` in `src/editor.ts`. `takeNext()` drops a mouse move when a newer one is already waiting, because each move costs about a frame. Excalidraw itself handles only the latest drag move in each animation frame, so a freehand stroke loses no more points than in a browser.
4. `Editor.input()` turns the event into the DOM events a browser sends. A mouse event goes to the element under the pointer: one of Excalidraw's controls (see [Excalidraw's controls](#excalidraws-controls)) or the interactive canvas, as pointer, mouse, click, and dblclick events, with `contextmenu` on a right press; repeated presses on one spot count as a double-click, as in a browser (`countPress()`). The wheel sends wheel events, with `ctrlKey` for zoom. kitty reports the wheel in steps, even from a trackpad, and each step moves 60 CSS pixels (`WHEEL_STEP`), so a scroll moves in steps where a browser glides. terminal-browser glides because its `native-scroll-helper` reads macOS's own scroll events, with pixel deltas and momentum, which kitty does not pass to programs. Keys go to the focused element with `key` and `code` as on a US layout (`domKey()` and `domCode()`). It then waits until React and Excalidraw have nothing left to run and the frame has gone out.
5. Any paint on one of Excalidraw's canvases queues a flush. `flush()` draws the canvases (static, new element, interactive) onto one and reads its pixels. Excalidraw's dark theme is a CSS filter on its canvases, `invert(93%) hue-rotate(180deg)`, which jsdom does not apply, so `darken()` applies the same color matrix to the pixels that go to kitty: after the first frame, only the rectangle that changed.
6. The drawing and the controls are two kitty images: image 1, the drawing, and image 2, the controls above it, both under the text (negative z) so kitty's input method preedit shows above them. `flush()` sends the drawing as a raw RGBA frame, but after the first frame only the rectangle that changed (`changedRect()` in `src/frames.ts`); the controls go out only when they were redrawn. The CLI caps the drawings at 30 a second (`--max-fps N`, 0 for no cap): a drawing that changes within 1/N of a second of the last one sent waits for that slot, and the latest drawing goes out then; a change after a pause goes out at once, so the cap costs no time when you start to move. Composing and reading back the drawing is most of a frame's cost, while Excalidraw still handles every move. `Terminal.draw()` puts each frame in POSIX shared memory, or a temporary file where kitty cannot read shared memory (see [Shared memory frames](#shared-memory-frames)), and tells kitty to show it (`place()`), or to overwrite that rectangle of the image it has (`edit()`). An edit carries `X=1`, which makes kitty replace the pixels instead of blending over them. It also carries `C=1`, because kitty 0.45 to 0.48 read that mode from `C` instead ([kitty issue 10379](https://github.com/kovidgoyal/kitty/issues/10379)), and without `C=1` old selection boxes pile up in those versions. kitty reads the frame and removes it. A raw frame needs no PNG encoding, which took the canvas library used before about 100 ms for a 2394x1520 frame.

## Shared memory frames

kitty reads a frame from a POSIX shared memory object (`t=s`) or from a temporary file (`t=t`), and removes it after reading. `sharedMemory()` in `src/shm.ts` writes the object: on Linux a file in `/dev/shm`, which is where `shm_open()` keeps it; on macOS, which has no such directory, `shm_open()` and `mmap()` called through the prebuilt native module of [koffi](https://koffi.dev/) 3.3.7, an FFI library (`@koromix/koffi-darwin-arm64` and `-x64`, 1.2 MB, installed only on macOS). At start, `Terminal.query()` puts one pixel in shared memory and asks kitty to read it; frames use shared memory only when kitty does, and temporary files otherwise, such as on Windows or when the module fails to load. kitty does not read an object when it rejects the command first, such as an edit of an image it no longer has, and macOS keeps such an object until it restarts, so `Terminal` removes objects older than 30 seconds and every remaining one on exit.

`scripts/bench-frames.ts` writes frames of the sizes the editor sends, alternating between the two, at the rate it sends them. Five runs on an Apple M4 with macOS 26.5.1 at a load average of 2.7 to 3.8; each cell is the median, with the range in parentheses:

| Writing one frame            | Temporary file, median | 99th percentile     | Shared memory, median  | 99th percentile        |
| ---------------------------- | ---------------------- | ------------------- | ---------------------- | ---------------------- |
| Drag, 0.28 MB                | 0.36 ms (0.32 to 0.61) | 1.7 ms (1.1 to 5.4) | 0.09 ms (0.08 to 0.09) | 0.25 ms (0.23 to 0.33) |
| Help dialog scroll, 9.8 MB   | 5.0 ms (4.6 to 5.5)    | 25 ms (22 to 41)    | 1.5 ms (1.4 to 1.5)    | 2.5 ms (2.3 to 2.6)    |
| Whole 2394x1560 frame, 15 MB | 8.5 ms (7.8 to 10.7)   | 24 ms (18 to 45)    | 2.3 ms (2.2 to 2.5)    | 3.9 ms (3.5 to 4.8)    |

A file write sometimes stalls for tens of milliseconds while the file system catches up, which shows as a dropped frame; shared memory does not. kitty 0.50.0 also reads shared memory sooner: asked to load a 9.8 MB frame and reply, it replied after 6.0 ms instead of 7.3 ms, and after 0.45 ms instead of 0.87 ms for a drag frame (medians of 40 to 60 loads in three runs). Through the whole CLI, in a pseudo-terminal that answers like kitty and reads every frame as kitty does, a help dialog wheel tick took 133 ms (133 to 135) with shared memory against 157 ms (136 to 159) with files over five runs each; a drag move to its frame took 14.9 ms (14.1 to 20.2) against 15.8 ms (14.6 to 16.4), no measurable difference, since a drag frame is small.

## Excalidraw in jsdom

1. `openPage()` creates the jsdom window and runs the bundle in it as a `vm.Script`. V8's compiled code for the bundle, written after the first frame, and Node's module compile cache are kept in `excalidraw-tui` under the user's cache directory (`cacheDir()` in `src/cache.ts`), so a start after the first skips compiling; V8 rejects a cache that does not match the source, and it is then rewritten. jsdom runs no `<script>` and loads no images, styles, or frames, has no `fetch`, and `stubBrowser()` makes `XMLHttpRequest` and `WebSocket` throw, so nothing reaches the network. The page's `Image` decodes only base64 `data:` URLs, how Excalidraw stores a drawing's images, so a drawing cannot make it read a file path or a URL.
2. jsdom has no layout, so `stubBrowser()` reports the viewport's size for every element and adds what Excalidraw needs and jsdom lacks: `matchMedia`, `ResizeObserver`, `FontFace`, `document.fonts`, `elementFromPoint`, `scrollIntoView`, `DataTransfer` and `ClipboardEvent` for pastes, `navigator.clipboard`, and `Path2D` from @napi-rs/canvas, which draws freehand strokes. `navigator.platform` follows the machine, so Excalidraw takes Cmd on macOS and Ctrl elsewhere, as in a browser.
3. `Scheduler` gives the page `requestAnimationFrame` and `setImmediate`. A frame runs as soon as something asks for one rather than on a 60 Hz clock, so a mouse move is drawn at once; a request made during frame callbacks waits 16 ms, as in a browser, because Excalidraw keeps one animation asking for every frame.
4. Excalidraw switches to its phone layout in a small view; `PATCHES` in `scripts/build.ts` keeps the desktop layout at any size, since the overlay draws that layout. The build also leaves out `@excalidraw/mermaid-to-excalidraw`, which turns pasted Mermaid into shapes: mermaid lays out its SVG with `getBBox()`, which jsdom does not have, so a pasted Mermaid definition goes in as text either way, and leaving it out drops mermaid, KaTeX, and lodash-es from the 5 MB page bundle.

`registerFonts()` in `src/fonts.ts` registers Excalidraw's own WOFF2 fonts from `dist/web/fonts`, including Xiaolai, which Excalidraw's hand-drawn font falls back to for Chinese, Japanese, and Korean. Excalidraw splits each font into files that each hold a range of characters, and a browser picks the file for each character. Skia uses one file per family name, so each file gets its own name, and `expandFont()` turns a family in `ctx.font` into the list of its files. Decoding every file took about half a second at each start, most of it Xiaolai's 209 files, so the build records each file's unicode-range from Excalidraw's FontFace declarations in `dist/web/font-ranges.json`, and `loadGlyphs()` registers a file the first time text with one of its characters is measured or drawn; files without a range, such as Assistant for the controls, are registered at start. Text is drawn with the system's own font renderer, as Chrome does (CoreText on macOS). Excalidraw's Helvetica is the system font; where the system has none, Liberation Sans takes its place.

## Excalidraw's controls

Excalidraw's controls are HTML, which jsdom keeps but does not lay out or draw. `Overlay` in `src/ui.ts` places the toolbar, the properties panel and the color, arrowhead, and font pickers it opens, the zoom and undo buttons, the context menu, and the help dialog that `?` opens where Excalidraw's CSS puts them on excalidraw.com, from the HTML as it is (which controls exist, which is active), and draws them with Excalidraw's own SVG icons and CSS colors. Each drawn control keeps the element it stands for, and `Editor.mouse()` sends mouse events to the element under the pointer, so a click on a drawn button reaches Excalidraw's own handler and is undoable. A press keeps its element until release, a press on the opacity slider sets the input's value, and a press focuses the nearest focusable element, as a browser does: a text input such as the color picker's hex code, a button, or for the canvas Excalidraw's container, whose focus Excalidraw's copy and paste handlers need. A `MutationObserver` on the page marks the controls stale whenever the HTML changes, and `Overlay.render()` repaints them only when what it laid out looks different. It repaints the whole layer, and `Editor` sends kitty only the rectangle that changed. In the dark theme a color swatch gets Excalidraw's filter, `invert(93%) hue-rotate(180deg)`, which Skia applies to a temporary layer as large as the clip, so `paint()` clips a filtered control to its own box first: without the clip, every swatch filtered a layer the size of the window, and with the properties panel open a help dialog wheel tick took 70 ms instead of 23 ms.

While Excalidraw's eye dropper picks a color, its backdrop takes every mouse event, and Excalidraw reads the color from the canvas.

Excalidraw copies with `navigator.clipboard.writeText`, which `stubBrowser()` keeps in memory for Excalidraw's own pastes and passes to `Terminal.copy()`, which puts the text on the system clipboard with OSC 52. Copy, cut, and paste shortcuts become `copy`, `cut`, and `paste` events, as in a browser.

## Editing text

Excalidraw edits text in a `<textarea>` over the canvas and leaves the text being edited off the canvas. jsdom keeps the textarea but nothing draws it, so `PATCHES` in `scripts/build.ts` keeps that text on the canvas, and `drawCaretAndSelection()` draws the caret and the selection over it from the textarea's selection and `window.tui.editingText()`. jsdom does not type into a textarea either: when the page does not handle a key, `editText()` does what a browser's textarea does (typing, Enter, Backspace, Delete, the arrows, Home, End, Shift to select, select all) and sends the `beforeinput` and `input` events Excalidraw listens for. jsdom does not place the caret from a click either, so `pressText()` and `selectTo()` take a press on the text being edited, as a browser's textarea would: `textIndexAt()` lays the text out as `drawCaretAndSelection()` does and finds the index nearest the pointer, a drag selects from there, and a double-click selects the word around it (`wordAround()`, with `Intl.Segmenter`). A paste or input method commit goes into the textarea; a paste outside text editing goes to Excalidraw as a `paste` event, which adds a text element, or shapes when the text is Excalidraw's clipboard JSON.

## Input methods

With an input method such as macOS Zhuyin, kitty does not send the keys used to compose, only their releases, and sends the commit as a key event carrying the text, for example `ESC [ 13 ; 1:2 ; 20320:22909:19990:30028 u` (Enter, with 你好世界). `InputParser` turns a key event whose text is not what the key types into a text event (`typesItself()`), and marks a release whose press it never saw as swallowed: the input method took the press. Ctrl and Cmd shortcuts, the app's Ctrl+S and Ctrl+Q included, act on a swallowed release, as they do in a browser; any other swallowed key was the input method's and is dropped. Zhuyin types its own symbol on each key, so kitty names r as ㄐ and Ctrl+Q as ㄆ. The terminal asks for alternate keys (flag 4), and kitty then adds the key's place on a US layout to a key held with Ctrl or Cmd, such as `ESC [ 12550 : : 113 ; 5 u` for Ctrl+Q; `InputParser` names such a shortcut by that key, so saving, quitting, and Excalidraw's shortcuts work while Zhuyin is on. A tool key such as r does nothing then, as in a browser: switch to English for tool keys.

kitty draws the text being composed at the terminal cursor, which it places even while hidden. While text is being edited, `Editor.caret()` gives the caret's place in the frame and `Terminal.imeAt()` keeps the cursor in the cell under it after every write, so the preedit shows where the text goes.

## Inside tmux

When `$TMUX` is set, `Terminal` runs excalidraw-tui inside [tmux](https://github.com/tmux/tmux) 3.3 or later, in kitty on the same machine. tmux drops sequences it does not know, so `Terminal` wraps kitty's graphics commands, OSC 22 pointer shapes, and OSC 52 copies in tmux's passthrough, `ESC P tmux; ... ESC \`, with every ESC inside doubled. tmux passes them on only with its `allow-passthrough` option on, so `run()` in `src/app.ts` turns it on for its own pane (`$TMUX_PANE`) and gives the pane back its own setting on exit. That is the only tmux option it changes.

tmux answers most start-up queries itself: the pane's size in pixels, the cell size, the outer terminal's background color, and the device attributes, which come back before kitty has seen the graphics probes. It sends kitty's replies to the probes nowhere. kitty deletes the probe file and unlinks the shared memory object once it has read them, so `query()` waits up to a second for the file to go:

```text
Terminal                     tmux                         kitty
  |-- probes, in passthrough ->|-- probes ------------------>|
  |-- sizes, color, DA ------->|                             |
  |<-- answers, from tmux -----|                             |-- reads both probes,
  |                            |<-- replies, dropped --------|   removes them
  |-- probe file gone: kitty reads this machine's files -----|
```

A placement made at the cursor would not follow the pane, so the drawing (image 1) gets a virtual placement (`U=1`) and shows through Unicode placeholders: U+10EEEE in each cell of the pane, colored with the image's id, the first cell of each row marked with a row number (`placeholders()` in `src/kitty.ts`). tmux keeps them as text, so the image moves with the pane, hides with its window, and comes back. The controls (image 2) are placed relative to the drawing's placement (`placeOver()`), above it. A new whole drawing replaces image 1 and with it the controls' placement, so `Terminal.draw()` places the controls again.

tmux reports the mouse in cells: it does not know mode 1016 and answers DECRQM with 0, and `InputParser` then puts each cell at the pixel at its center. tmux sends keys in the legacy encoding: printable keys as their bytes, Ctrl and a letter as a control byte, Alt as ESC before the key, with no releases and no answer to the kitty keyboard query, so `InputParser` releases each key as soon as it is pressed. On macOS kitty sends Cmd to tmux as Alt, and Option types characters, so ESC before a key is Cmd there. Without releases, holding Space to pan and the input method handling in [Input methods](#input-methods) do not work, and Ctrl+Shift+Z arrives as Ctrl+Z.

## Saving and exporting

Ctrl+S (or Cmd+S) calls `window.tui.serialize()`, which uses Excalidraw's own `serializeAsJSON`, and `writeScene()` in `src/scene.ts` writes a sibling file and renames it over the drawing, so a crash never leaves half a file. Started without a file, the drawing is untitled, and the first save asks for a name at the status line (`promptInput()` in `src/prompt.ts`): a name without an extension gets `.excalidraw`, and a file already there is replaced only after a second Enter. A drawing starts unmodified, so quitting one that nothing changed takes one Ctrl+Q. The terminal view draws a transparent background so the drawing sits on the terminal's own background; saving and exporting write the drawing's original `viewBackgroundColor` instead. `excalidraw-tui export` opens the drawing in `Editor` without a terminal and calls `window.tui.exportPng()`, which runs Excalidraw's `exportToBlob`; @napi-rs/canvas encodes the PNG.

## Start, resize, and exit

At start, `Terminal.query()` asks the terminal to read one pixel from a temporary file and one from shared memory, which tells whether it shows images from this machine and how to send them, how large the window and a cell are in pixels, what its background color is, and whether it reports the mouse in pixels and keys in kitty keyboard mode. A dark background selects Excalidraw's dark theme. Cells taller than 28 pixels mean a retina screen, which renders at scale 2 unless `--scale` says otherwise. When the terminal resizes, `Terminal.clear()` clears the screen and the images, and the editor sends whole frames of both images at the new size.

`excalidraw-tui doctor` (`doctor()` in `src/doctor.ts`) runs the same `Terminal.query()`, then draws through `Terminal.draw()` what no reply can tell and asks the person what shows: a green square over a red one (the two layers, or the placeholders inside tmux), the green one removed by an edit (or by a whole frame where the terminal did not answer the edit probe, as the editor would send it) to see whether an edit replaces pixels or blends over them, a blue square to click to see whether mouse pixels match the window's, and, if the person agrees, an OSC 52 copy to paste back. It leaves out the pointer shape (OSC 22), which changes how the editor looks but not what works. Each question waits 30 seconds at most, and Ctrl+C keeps the answers so far. `summary()` then lists each feature with what the editor does there.

On exit, `Terminal.leave()` deletes the images, pops the kitty keyboard flags, turns mouse reporting and bracketed paste off, leaves the alternate screen, and restores the cursor. `Editor.close()` stops the page's timers and closes the jsdom window.

## Memory

At a retina view of 2394x1560 pixels on an M4, the CLI holds about 200 MB while idle and grows to 550 to 650 MB while you drag, sometimes briefly over 800 MB. Under Bun the peak is often lower and the average about the same. Most of the growth is native memory. While a shape is drawn, Excalidraw's `generateElementCanvas()` makes two new canvases for it on every frame, as it does in a browser. Chrome tells V8 how much memory a canvas holds, so V8 collects old canvases early. @napi-rs/canvas does not, so V8 treats them as small and they pile up until a full collection. Freed memory also stays with the process.

What was tried, measured over 300 drag moves:

- Without `--external-memory-accounted-in-global-limit`, the peak drops by about 180 MB, and a drag takes twice the CPU. Node 22's V8 does not have the flag, so there excalidraw-tui leaves it off and says so before the editor opens.
- A minor collection after every frame drops the peak by about 190 MB, and a drag takes about 70% more CPU. Every 10 frames makes no difference, because the canvases outlive a minor collection.
- Reading back the drawing once instead of on every frame lowered the peak by about 60 MB, within the noise. `canvas.data()` copies as `getImageData()` does, so there is no buffer to reuse.
- Shrinking a replaced canvas to 0x0 or 1x1 frees nothing: @napi-rs/canvas keeps its pixels until the canvas is collected. Memory freed by a collection is reused by later canvases rather than returned, so the footprint is a high-water mark and only fewer canvases alive at once lowers it.
- Drawing the shape being created straight onto the canvas, as Excalidraw does when it exports, instead of through a cached canvas made on every frame, saved about 20 MB on average and 4% CPU, and the median drag latency went from 14.4 to 16.0 ms, so it was left out. Most of the growth is the 15 MB read back on every frame and Excalidraw's paths, both freed only by a collection.

Each of these trades smoothness for memory, so excalidraw-tui keeps the current behavior.

## Left out

The main menu, the library, inserting images, and the "More tools" menu need dialogs or files this editor does not have.

## Parity with Chrome

Until commit 919f460, excalidraw-tui could also run Excalidraw in a headless Chrome, and `scripts/compare-engines.ts` compared the two engines pixel by pixel. [parity.md](parity.md) records the method and the result: every drawing fixture differed in under 1% of its pixels, all on edges.

## Glossary

| Term                 | Meaning                                                                                                               |
| -------------------- | --------------------------------------------------------------------------------------------------------------------- |
| frame                | Raw RGBA pixels for one of the two kitty images, the drawing or the controls, whole or a changed rectangle            |
| scale                | Terminal pixels per CSS pixel. 2 on a retina screen                                                                   |
| viewport             | The editor page's size in CSS pixels: the terminal minus the status line, divided by the scale                        |
| kitty keyboard mode  | The terminal mode where every key arrives as `CSI code ; modifiers : event u`, with separate press and release events |
| SGR pixel mouse mode | The terminal mode where mouse events arrive as `CSI < button ; x ; y M` with x and y in pixels                        |
| bridge               | `window.tui` in the page: `serialize()`, `version()`, `exportPng()`, `editingText()`                                  |
| overlay              | `Overlay` in `src/ui.ts`: Excalidraw's HTML controls, placed and drawn into the controls image                        |
| passthrough          | tmux's wrapping, `ESC P tmux; ... ESC \`, that passes a sequence on to the terminal outside tmux                      |
| Unicode placeholder  | U+10EEEE in a cell, colored with an image's id, where kitty shows that image; tmux keeps it as text                   |
| legacy encoding      | Keys as the bytes they type, as tmux sends them: Ctrl and a letter as a control byte, Alt as ESC first, no releases   |

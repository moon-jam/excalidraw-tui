# Parity with Chrome

Before excalidraw-tui dropped its Chrome engine, every drawing and control the jsdom engine draws was compared pixel by pixel with what headless Chrome drew for the same drawing and the same input. This page records how, at which commit, and the result.

## Method

`scripts/compare-engines.ts` at commit 4b2fc0664e0dd77929f34f3a22cc1e9139bfa0ce (4b2fc06) opens the same drawing in `ChromeEditor` (headless Google Chrome 158.0.8127.88 through playwright-core 1.65.0) and in `NativeEditor` (jsdom 31.0.0 with @napi-rs/canvas 1.1.0), on macOS 26.5.1 with an Apple M4.

- Both editors run at a viewport of 1200 x 800 CSS pixels at scale 2, so each picture is 2400 x 1600 pixels, and both get the same terminal bytes for the same clicks and keys.
- Chrome's picture is a screenshot over CDP; the native picture is its two frames, the drawing and the controls, composed as kitty shows them (`tests/screen.ts`). Both are composed over the theme's background: white for light, #121212 for dark.
- A drawing case compares the canvas area: x 240 to 1184 and y 100 to 736 in CSS pixels, right of the properties panel and between the toolbar's hint and the zoom buttons. The drawings are the fixtures in `tests/fixtures/compare/` at 4b2fc06: every shape with every fill and stroke style, arrows with each arrowhead and lines, text in each of Excalidraw's fonts with Chinese, Japanese, and Korean and a label in a box, and freehand strokes, each in the light and the dark theme.
- A control case finds each control in both engines by its HTML (Chrome's bounding box, the native overlay's box) and compares the two crops, wherever each engine put the control.
- A pixel differs when any of its red, green, and blue values differs by more than 8 of 255. A differing pixel is off an edge when, in neither picture, any channel spans more than 16 levels within 2 pixels of it: such a difference is not anti-aliasing. A thin feature that is missing entirely, such as a line of text, still counts as on an edge, so missing or misplaced elements were checked by looking at each image and by searching for the offset that best aligns the two crops (0, 0 for every row but the undo buttons, see below).

To rerun it, with Google Chrome installed:

```bash
git checkout 4b2fc06 && npm ci && npm run build && node scripts/compare-engines.ts
```

It writes one image per row to `.scratch/compare/`. The images below are copies, the drawing ones cut to the drawing's bounds: Chrome on the left, the native engine in the middle, and on the right the diff, gray where the two agree, orange where they differ on an edge, red where they differ off an edge. The 22 images in `docs/parity/` take 2.2 MB.

## Drawings

The pass bar, from the task that removed Chrome: the canvas area differs in under 1% of its pixels, the differences are only edge anti-aliasing (none off an edge), and no element is missing or misplaced.

| Fixture  | Theme | Differ | Off an edge | Result | Image                                                   |
| -------- | ----- | ------ | ----------- | ------ | ------------------------------------------------------- |
| shapes   | light | 0.594% | 0.000%      | pass   | [shapes-light](parity/shapes-light-canvas-area.png)     |
| shapes   | dark  | 0.534% | 0.000%      | pass   | [shapes-dark](parity/shapes-dark-canvas-area.png)       |
| arrows   | light | 0.250% | 0.000%      | pass   | [arrows-light](parity/arrows-light-canvas-area.png)     |
| arrows   | dark  | 0.246% | 0.000%      | pass   | [arrows-dark](parity/arrows-dark-canvas-area.png)       |
| text     | light | 0.093% | 0.000%      | pass   | [text-light](parity/text-light-canvas-area.png)         |
| text     | dark  | 0.089% | 0.000%      | pass   | [text-dark](parity/text-dark-canvas-area.png)           |
| freedraw | light | 0.323% | 0.000%      | pass   | [freedraw-light](parity/freedraw-light-canvas-area.png) |
| freedraw | dark  | 0.317% | 0.000%      | pass   | [freedraw-dark](parity/freedraw-dark-canvas-area.png)   |

Every element is in place in every image. The remaining differences are the edges of strokes, hachure lines, and glyphs, where Chrome's and @napi-rs/canvas's Skia anti-alias slightly differently; in the dark theme, also Excalidraw's color filter, which Chrome applies in its compositor and excalidraw-tui in `darken()`, the two rounding to within 2 levels of each other. Chinese, Japanese, and Korean text is drawn with Excalidraw's Xiaolai font in both engines.

Two fixes came from this comparison: text drawn with FreeType (the @napi-rs/canvas default) differed in 1.23% of the text fixture's pixels, and the system renderer, as Chrome uses, brought it to 0.09% (commit 0ce191a).

## Controls

The task set no numeric bar for the controls. Each control is measured over its own box, where text and icon edges are a large share of the pixels, so the share that differs is higher than for a drawing even when nothing but anti-aliasing differs. The rows below pass when nothing differs off an edge beyond scattered pixels, the crops align without an offset, and nothing is missing apart from what excalidraw-tui leaves out on purpose.

| Control          | Theme | Differ | Off an edge | Result | Image                                                            |
| ---------------- | ----- | ------ | ----------- | ------ | ---------------------------------------------------------------- |
| toolbar buttons  | light | 1.885% | 0.000%      | pass   | [toolbar-light](parity/controls-light-toolbar-buttons.png)       |
| toolbar buttons  | dark  | 1.755% | 0.000%      | pass   | [toolbar-dark](parity/controls-dark-toolbar-buttons.png)         |
| properties panel | light | 1.061% | 0.000%      | pass   | [panel-light](parity/controls-light-properties-panel.png)        |
| properties panel | dark  | 1.056% | 0.000%      | pass   | [panel-dark](parity/controls-dark-properties-panel.png)          |
| zoom buttons     | light | 0.552% | 0.000%      | pass   | [zoom-light](parity/controls-light-zoom-buttons.png)             |
| zoom buttons     | dark  | 0.547% | 0.000%      | pass   | [zoom-dark](parity/controls-dark-zoom-buttons.png)               |
| undo buttons     | light | 2.575% | 0.000%      | pass   | [undo-light](parity/controls-light-undo-buttons.png)             |
| undo buttons     | dark  | 2.614% | 0.000%      | pass   | [undo-dark](parity/controls-dark-undo-buttons.png)               |
| context menu     | light | 2.155% | 0.000%      | pass   | [menu-light](parity/menu-light-context-menu.png)                 |
| context menu     | dark  | 1.370% | 0.003%      | pass   | [menu-dark](parity/menu-dark-context-menu.png)                   |
| color picker     | light | 3.352% | 0.002%      | pass   | [colors-light](parity/colors-light-color-picker.png)             |
| color picker     | dark  | 3.376% | 0.000%      | pass   | [colors-dark](parity/colors-dark-color-picker.png)               |
| arrowhead picker | light | 0.765% | 0.000%      | pass   | [arrowheads-light](parity/arrowheads-light-arrowhead-picker.png) |
| arrowhead picker | dark  | 0.727% | 0.000%      | pass   | [arrowheads-dark](parity/arrowheads-dark-arrowhead-picker.png)   |

- Toolbar buttons: compared button by button, since the native toolbar leaves out the image tool and the "More tools" menu and so is narrower. The hand tool carries an H badge that Excalidraw does not draw; the task asked for it.
- Undo buttons: the icons sit at x 167.6, between screen pixels. Chrome draws the SVG there; excalidraw-tui draws the icon rasterized once and placed there, which spreads it by part of a pixel, so the best alignment is one pixel left.
- Context menu: compared over its first rows, Cut to "Wrap selection in frame", since the native menu leaves out "Copy to clipboard as PNG", "Copy to clipboard as SVG", and "Add to library" and so is placed lower. The 0.003% off an edge are single pixels on the 11-pixel shortcut text.
- Color picker: the 0.002% off an edge are single pixels on the swatch corners. In the dark theme, Chrome's color filter makes the black swatch 18, 18, 18 and excalidraw-tui's 17, 17, 17, under the threshold.
- The comparison found three real differences, fixed before this run in commit c7368a7: the color picker's eye dropper was missing, the transparent swatch's checker was one pixel off, and the dark context menu's text was the wrong gray.

Left out on purpose and so not compared: the main menu, the library, the help button, the image tool, the "More tools" menu, and the three context menu items above.

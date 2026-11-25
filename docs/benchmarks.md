# Benchmarks

`scripts/bench.ts` measures the editor as a retina kitty window of 133x40 cells drives it, at 2394x1560 pixels: the time to the first frame, the time from a drag move to its frame, the frame rate and CPU while moves arrive at 120 a second, and memory. It drives the editor in-process with the bytes kitty sends and leaves out writing frames to kitty. Run it from a clone after `npm run build`:

```bash
node scripts/bench.ts
bun scripts/bench.ts
```

## Results

Five runs on each runtime, alternating, on an Apple M4 with macOS 26.5.1 at a load average of 1.5 to 2.4. Each cell is the median, with the range in parentheses.

|                                                                               | Node 26.13.1        | Bun 1.4.4           |
| ----------------------------------------------------------------------------- | ------------------- | ------------------- |
| First frame                                                                   | 701 ms (660 to 742) | 743 ms (680 to 910) |
| Drag move to frame, median of 120 moves                                       | 7.0 ms (6.9 to 7.2) | 7.3 ms (7.1 to 7.4) |
| Drag move to frame, 90th percentile                                           | 8.2 ms (8.0 to 8.5) | 9.0 ms (8.5 to 9.4) |
| Frames a second at 120 moves a second                                         | 115 (115 to 115)    | 113 (113 to 114)    |
| CPU while dragging, share of one core                                         | 130% (129 to 132)   | 99% (98 to 99)      |
| Memory (RSS) after opening                                                    | 230 MB (204 to 234) | 196 MB (195 to 201) |
| Memory (RSS) average while dragging, from a later run at a load of 4.5 to 5.2 | 523 MB (494 to 554) | 481 MB (477 to 527) |
| Memory (RSS) peak while dragging                                              | 781 MB (717 to 788) | 608 MB (587 to 643) |
| Memory (RSS) 2 seconds after the drag                                         | 433 MB (423 to 448) | 403 MB (377 to 462) |

Every move drew a frame in every run. Bun used about a quarter less CPU while dragging, at nearly the same latency. Memory averaged about the same on both while dragging. The peak depends on when a garbage collection happens, so it varies more from run to run: in the later run it was 670 MB on Node and 569 MB on Bun. At that load, a drag move took about 14 ms to reach its frame on both, at about 65 frames a second. [architecture.md](architecture.md#memory) explains where the memory goes and what was tried.

## Compared with excalidraw.com in Chrome

`scripts/bench-chrome.mjs` makes the same two drags in a real Chrome 158 tab on excalidraw.com, driven through the Chrome DevTools Protocol's input events, with the tab's viewport fixed at 1197x780 CSS pixels at a device pixel ratio of 2. It samples the physical footprint of all that Chrome's processes every 0.3 seconds with macOS's `footprint` tool, the number Chrome's task manager shows as Memory Footprint. RSS would overstate Chrome, because each of its processes maps the same Chromium framework. For excalidraw-tui, a single process, the footprint and RSS agree within the run-to-run spread, so its row comes from `scripts/bench.ts`. Ranges of four Chrome runs and five excalidraw-tui runs, all at a load of about 4 to 5:

|                                           | Average while dragging | Peak while dragging | 2 seconds after |
| ----------------------------------------- | ---------------------- | ------------------- | --------------- |
| Chrome, all processes of its own instance | 583 to 603 MB          | 651 to 679 MB       | 461 to 572 MB   |
| Chrome, the excalidraw.com tab alone      |                        | 96 to 112 MB        |                 |
| excalidraw-tui on Node                    | 494 to 554 MB          | 634 to 750 MB       | 448 to 579 MB   |
| excalidraw-tui on Bun                     | 477 to 527 MB          | 541 to 665 MB       | 396 to 508 MB   |

excalidraw-tui takes a little less memory on average than a Chrome started just for Excalidraw, with about the same peak. It takes far more than one more tab in a Chrome that is already open: Chrome keeps canvas pixels in its GPU process, so the tab itself stays near 100 MB. excalidraw.com also carries more than the editor excalidraw-tui bundles, such as collaboration and its own storage.

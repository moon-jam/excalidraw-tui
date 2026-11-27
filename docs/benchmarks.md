# Benchmarks

`scripts/bench.ts` measures the editor as a retina kitty window of 133x40 cells drives it, at 2394x1560 pixels: the time to the first frame, the time from a drag move to its frame, the frame rate and CPU while moves arrive at 120 a second, and memory. It drives the editor in-process with the bytes kitty sends and leaves out writing frames to kitty. Run it from a clone after `npm run build`:

```bash
node scripts/bench.ts
bun scripts/bench.ts
```

## Results

Five runs on each runtime, alternating, on an Apple M4 with macOS 26.5.1 at a load average of 2.7 to 3.7. Each cell is the median, with the range in parentheses.

|                                         | Node 26.13.1        | Bun 1.4.5           |
| --------------------------------------- | ------------------- | ------------------- |
| First frame                             | 669 ms (593 to 696) | 777 ms (683 to 802) |
| Drag move to frame, median of 120 moves | 6.4 ms (6.3 to 6.4) | 6.7 ms (6.6 to 6.9) |
| Drag move to frame, 90th percentile     | 7.4 ms (7.2 to 7.6) | 8.3 ms (8.0 to 8.7) |
| Frames a second at 120 moves a second   | 121 (121 to 121)    | 118 (118 to 119)    |
| CPU while dragging, share of one core   | 127% (125 to 128)   | 92% (91 to 93)      |
| Memory (RSS) after opening              | 224 MB (204 to 230) | 197 MB (195 to 199) |
| Memory (RSS) average while dragging     | 561 MB (549 to 585) | 473 MB (463 to 480) |
| Memory (RSS) peak while dragging        | 696 MB (685 to 732) | 587 MB (539 to 607) |
| Memory (RSS) 2 seconds after the drag   | 598 MB (595 to 609) | 368 MB (364 to 398) |

Every move drew a frame in every run. Bun used about a quarter less CPU while dragging, at nearly the same latency, and about 90 MB less memory on average. The peak depends on when a garbage collection happens, so it varies more from run to run. [architecture.md](architecture.md#memory) explains where the memory goes and what was tried.

## Compared with excalidraw.com in Chrome

`scripts/bench-chrome.mjs` makes the same two drags in a real Chrome 158 tab on excalidraw.com, driven through the Chrome DevTools Protocol's input events, with the tab's viewport fixed at 1197x780 CSS pixels at a device pixel ratio of 2. It samples the physical footprint of all that Chrome's processes every 0.3 seconds with macOS's `footprint` tool, the number Chrome's task manager shows as Memory Footprint. RSS would overstate Chrome, because each of its processes maps the same Chromium framework. For excalidraw-tui, a single process, the footprint and RSS agree within the run-to-run spread, so its row comes from `scripts/bench.ts`. Ranges of four Chrome runs and five excalidraw-tui runs, all at a load of about 4 to 5:

|                                           | Average while dragging | Peak while dragging | 2 seconds after |
| ----------------------------------------- | ---------------------- | ------------------- | --------------- |
| Chrome, all processes of its own instance | 583 to 603 MB          | 651 to 679 MB       | 461 to 572 MB   |
| Chrome, the excalidraw.com tab alone      |                        | 96 to 112 MB        |                 |
| excalidraw-tui on Node                    | 494 to 554 MB          | 634 to 750 MB       | 448 to 579 MB   |
| excalidraw-tui on Bun                     | 477 to 527 MB          | 541 to 665 MB       | 396 to 508 MB   |

excalidraw-tui takes a little less memory on average than a Chrome started just for Excalidraw, with about the same peak. It takes far more than one more tab in a Chrome that is already open: Chrome keeps canvas pixels in its GPU process, so the tab itself stays near 100 MB. excalidraw.com also carries more than the editor excalidraw-tui bundles, such as collaboration and its own storage.

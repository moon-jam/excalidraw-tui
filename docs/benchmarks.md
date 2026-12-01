# Benchmarks

`scripts/bench.ts` measures the editor as a retina kitty window of 133x40 cells drives it, at 2394x1560 pixels: the time to the first frame, the time from a drag move to its frame, the frame rate and CPU while moves arrive at 120 a second, and memory. It drives the editor in-process with the bytes kitty sends and leaves out writing frames to kitty. Run it from a clone after `npm run build`:

```bash
node scripts/bench.ts
bun scripts/bench.ts
```

It runs with no frame cap, while the CLI caps at 30 frames a second unless told otherwise; `--max-fps N` caps it as the CLI's option does.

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

At the 30 frames a second the CLI caps at by default (`--max-fps 30`), five more runs on each runtime, alternating, at a load average of 1.9 to 2.9: a drag took 52% of a CPU core (50 to 53) on Node and 42% (41 to 43) on Bun, and memory averaged 456 MB (436 to 463) on Node and 401 MB (397 to 415) on Bun, while both drew 29 to 30 frames a second. In a kitty window with `scripts/bench-terminal.py` (the `tui` and `tui-bun` cases, five rounds at a load average of 2.6 to 3.9), Bun also took less CPU, 48% (46 to 51) against 58% (57 to 60), but its physical footprint averaged about the same while dragging, 527 MB (502 to 544) against 518 MB (499 to 535), and peaked higher, at 642 MB against 582 MB. The RSS above leaves out memory that macOS counts in the footprint.

## Compared with excalidraw.com in Chrome

`scripts/bench-chrome.mjs` makes the same two drags in a real Chrome 158 tab on excalidraw.com, driven through the Chrome DevTools Protocol's input events, with the tab's viewport fixed at 1197x780 CSS pixels at a device pixel ratio of 2. It samples the physical footprint of all that Chrome's processes every 0.3 seconds with macOS's `footprint` tool, the number Chrome's task manager shows as Memory Footprint. RSS would overstate Chrome, because each of its processes maps the same Chromium framework. For excalidraw-tui, a single process, the footprint and RSS agree within the run-to-run spread, so its row comes from `scripts/bench.ts`. Ranges of four Chrome runs and five excalidraw-tui runs, all at a load of about 4 to 5:

|                                           | Average while dragging | Peak while dragging | 2 seconds after |
| ----------------------------------------- | ---------------------- | ------------------- | --------------- |
| Chrome, all processes of its own instance | 583 to 603 MB          | 651 to 679 MB       | 461 to 572 MB   |
| Chrome, the excalidraw.com tab alone      |                        | 96 to 112 MB        |                 |
| excalidraw-tui on Node                    | 494 to 554 MB          | 634 to 750 MB       | 448 to 579 MB   |
| excalidraw-tui on Bun                     | 477 to 527 MB          | 541 to 665 MB       | 396 to 508 MB   |

excalidraw-tui takes a little less memory on average than a Chrome started just for Excalidraw, with about the same peak. It takes far more than one more tab in a Chrome that is already open: Chrome keeps canvas pixels in its GPU process, so the tab itself stays near 100 MB. excalidraw.com also carries more than the editor excalidraw-tui bundles, such as collaboration and its own storage.

## Compared with Excalidraw in terminal-browser

[terminal-browser](https://github.com/zenbu-labs/terminal-browser) 0.15.4 runs Chromium in the terminal, so it can show excalidraw.com in kitty too. `scripts/bench-terminal.py` opens a kitty window and runs these cases in it in turn: excalidraw-tui as it starts, at 30 frames a second, with `--max-fps 60`, with no cap (`--max-fps 0`), and on Bun, then terminal-browser with excalidraw.com, and terminal-browser with a localhost page that holds only the `@excalidraw/excalidraw` excalidraw-tui bundles. It sits in a pseudo-terminal between kitty and the editor and times each input, from writing it to the first kitty graphics command the editor writes back, after 50 ms without output: the drags `scripts/bench.ts` makes, ten right-clicks that open the context menu, and 30 wheel ticks in the help dialog. CPU and memory are summed over every process of each editor, and memory is the physical footprint. Run it from kitty on macOS, with terminal-browser installed, after `npm run build`; `--cases` picks some of them:

```bash
python3 scripts/bench-terminal.py
python3 scripts/bench-terminal.py --cases tui,tui-60,tui-nocap
```

`--terminal ghostty`, `wezterm`, or `iterm` runs the cases in that terminal instead of kitty. It times what excalidraw-tui sends, not how long the terminal takes to show it.

Five rounds on an Apple M4 with macOS 26.5.1, in a kitty 0.50.0 window of 2820x1710 pixels, at a load average of 3.0 to 3.3, except 7.5 at the start of the first round. Each cell is the median, with the range in parentheses:

|                                       | excalidraw-tui, no cap | terminal-browser, excalidraw.com | terminal-browser, localhost |
| ------------------------------------- | ---------------------- | -------------------------------- | --------------------------- |
| Drag move to frame                    | 9.3 ms (9.1 to 9.9)    | 28.1 ms (27.1 to 32.3)           | 49.0 ms (48.6 to 49.9)      |
| Frames a second at 120 moves a second | 84 (48 to 89)          | 60 (59 to 60)                    | 59 (29 to 60)               |
| CPU while dragging, share of one core | 151% (131 to 154)      | 37% (36 to 80)                   | 39% (22 to 74)              |
| Right-click to context menu           | 22.6 ms (21.3 to 24.9) | 31.9 ms (18.7 to 34.1)           | 27.5 ms (26.2 to 29.0)      |
| Help dialog wheel tick                | 23.9 ms (23.7 to 24.9) | 16.2 ms (14.8 to 23.1)           | 30.4 ms (27.6 to 33.7)      |
| Memory after opening                  | 272 MB (271 to 286)    | 816 MB (792 to 850)              | 762 MB (761 to 784)         |
| Memory average while dragging         | 529 MB (522 to 540)    | 1025 MB (875 to 1083)            | 1198 MB (1075 to 1203)      |
| Memory peak while dragging            | 599 MB (575 to 606)    | 1150 MB (1133 to 1306)           | 1264 MB (1259 to 1270)      |

Every run ended with the shapes it drew. On excalidraw.com, 7 or 8 of the 10 right-clicks in each run drew no frame, so its context menu cell covers the rest. In the first round, at the higher load, excalidraw-tui drew 48 frames a second, and the localhost page missed 70 of the 120 drag moves.

With no cap, excalidraw-tui answers a drag move in a third of the time and draws more frames, at half the memory. terminal-browser takes far less CPU, because Chromium draws on the GPU, which the CPU column does not count, and it draws at most about 60 frames a second. Its main process holds about 620 to 700 MB and its GPU process 420 to 480 MB. Neither CPU column counts kitty.

The wheel ticks here are the line-sized steps kitty sends. On a trackpad, terminal-browser also scrolls in pixels with momentum: its `native-scroll-helper` reads macOS's own scroll events, which kitty does not pass to programs. excalidraw-tui moves 60 CSS pixels a tick.

### Frame rate caps

The CLI sends a drawing at most 30 times a second unless `--max-fps` or the config file sets another rate, and `--max-fps 0` turns the cap off. A change after a pause goes out at once, and changes closer together wait for the next slot. Five rounds of the three excalidraw-tui cases, in the same window, at a load average of 2.2 at the start and 7.9 at the end:

|                                       | No cap, `--max-fps 0`  | `--max-fps 60`         | 30, the default        |
| ------------------------------------- | ---------------------- | ---------------------- | ---------------------- |
| Drag move to frame, after a pause     | 9.4 ms (9.1 to 9.9)    | 9.3 ms (9.2 to 9.5)    | 9.6 ms (9.0 to 12.1)   |
| Frames a second at 120 moves a second | 83 (71 to 86)          | 57 (57 to 58)          | 30 (29 to 30)          |
| CPU while dragging, share of one core | 150% (141 to 150)      | 99% (98 to 104)        | 62% (54 to 63)         |
| Right-click to context menu           | 22.3 ms (22.2 to 29.7) | 23.6 ms (21.0 to 25.3) | 23.7 ms (20.8 to 23.8) |
| Help dialog wheel tick                | 24.8 ms (23.8 to 39.1) | 23.8 ms (23.4 to 24.5) | 24.0 ms (23.4 to 24.2) |
| Memory average while dragging         | 521 MB (507 to 532)    | 517 MB (513 to 522)    | 521 MB (512 to 525)    |

A cap leaves the first frame of a move as quick and takes a third less CPU at 60 frames a second, and three fifths less at 30. While the pointer keeps moving, the drawing on screen trails it by up to one slot, 17 ms at 60 and 33 ms at 30. `scripts/bench.ts --max-fps N` sends each move as soon as the last frame is out, so its latency shows that slot.

---

name: excalidraw-tui-conventions
description: Rules for changing this repository - what a finished change looks like, which checks to run, how to keep diagrams in sync, how to write for teammates, and which actions need the user's approval. Use when editing code in this repository, committing, or deciding whether a change is done.
---

# excalidraw-tui conventions

`CONTRIBUTING.md` is the single source for branches, commit messages, pull requests, and merging. Read it before your first commit. This skill adds what an agent needs and CONTRIBUTING does not say.

## How the pieces fit

[docs/architecture.md](../../../docs/architecture.md) explains the three layers: the kitty terminal, the Node CLI in `src/`, and the Excalidraw page in `web/` that the CLI runs in a jsdom window. Read it before you touch input handling, frames, Excalidraw's controls, or saving.

## Done means

A change is done when all of these hold:

1. `scripts/check.sh` prints `failed gates: none`. The Claude Code Stop hook runs it for you; other agents run it themselves.
2. Changed behavior has a test, or the pull request names the existing test that covers it. Tests drive the real editor through `InputParser` with the bytes kitty sends, so prefer that over calling internals.
3. A change to what the user sees or types has been tried in kitty: `npm run build && node dist/cli.js <file>`.
4. After committing, `node scripts/check-commits.ts main` prints nothing, and `scripts/check.sh main` passes its `benchmarks` gate: a change that can move a number in `docs/benchmarks.md` reruns the script named there and updates the table, and any other change to `src/` says why in a `Benchmarks:` trailer.

When the same check fails twice in a row, write down the assumption both fixes relied on and test it directly before the next fix.

## Never lose a drawing

The user's `.excalidraw` file is the one thing that cannot be rebuilt. Writes go through `writeScene`, which writes a sibling file and renames it. The terminal view draws a transparent background, and saving must write the drawing's own `viewBackgroundColor`; `tests/editor.test.ts` checks this. Keep both properties when you change saving or the page.

## Diagrams

The diagrams in `docs/diagrams/` let contributors and reviewers see the architecture without reading the code, so they change with the code:

- When a change touches something a diagram draws (a process, a channel between them, the input or frame path), update that diagram in the same pull request. If no diagram fits, add one and link it from the README or `docs/architecture.md`. One diagram, one idea.
- The `.excalidraw` file is the source. Edit it with `node dist/cli.js docs/diagrams/<name>.excalidraw`, or edit its JSON directly: an arrow label is a text element whose `containerId` is the arrow, placed at the arrow's midpoint. Diagram text is English.
- Run `npm run build && npm run diagrams` to export the `.png`, and commit both. `scripts/check.sh` fails when only one of them changed.
- Open the exported `.png` and check that no label sits on a line and every arrow points at the right box.

## Writing for teammates

Pull request descriptions, review comments, commit messages, branch names, and docs are read by someone who has only this repository and the pull request. Reread what you wrote as that person: every name, file, version, number, and term must be findable there or explained on the spot. Rewrite what is not.

What stops readers most often:

- A description instead of a name. Write `Editor.capture()` and its exact location, not "the capture loop" or "the code above". On GitHub, write locations so they become links: code lines as permalinks (`https://github.com/<owner>/<repo>/blob/<full hash>/<path>#L10-L12`; on its own line GitHub embeds the snippet), commit hashes bare with spaces around them, pull requests as `#1`, and "this line" for the line an inline comment sits on. `src/editor.ts:120` is not clickable on GitHub.
- References only you can find: local file names, run IDs, private version names, scripts or data that are not in the repository. Use a commit hash or a path in the repository, or commit the data.
- Words the reader does not know. Use the names in the glossary of `docs/architecture.md`, and add a new term there in the same pull request.
- A tone like a rule list. Review comments are a conversation between teammates: suggest, do not order. Name the subject instead of "it". Put thanks first ("Thanks for fixing ..."), and delete sentences that only sound friendly without telling the reader anything.
- Ordering described only in prose. When two actors are involved (the terminal and the editor, two async callbacks), draw a timeline in a code block.

## Ask the user first

These actions affect others or are hard to undo. Show the user what you will do and wait for approval:

- pushing, opening a pull request, commenting on GitHub, or changing repository settings (see `excalidraw-tui-contribute` for pull requests)
- publishing to npm
- deleting files outside the task

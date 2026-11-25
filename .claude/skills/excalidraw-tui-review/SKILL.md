---

name: excalidraw-tui-review
description: Review a pull request, branch, or uncommitted change in this repository - split the work across reviewers by lens, verify every finding at the head, and report in reading order. Use when reviewing a pull request, a branch, or a diff in this repository, or deciding whether a pull request can merge.
---

# excalidraw-tui review

Green CI means lint, types, and tests pass. A review looks for what the tests do not ask: can a drawing be lost, does the terminal come back after exit, does every key and mouse action still reach the editor, does anything reach the network. A wrong finding costs the author a round trip, so every finding is verified before it goes in the report.

The report is for the user only. Nothing goes to GitHub until the user picks what to post.

| File                                     | Contents                                                                                        |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------- |
| [lenses.md](lenses.md)                   | The brief every reviewer gets, the questions each lens asks, and when to use several reviewers  |
| [comments.md](comments.md)               | Rules for comments, dead code, and duplicated logic, used by the `register` lens and by authors |
| [false-positives.md](false-positives.md) | Findings this project has gotten wrong before, and categories never to raise                    |

## 1. Scope and checklist

- Pull request: `gh pr view <N> --json title,body,commits,files,headRefOid,reviews,comments`, `gh pr diff <N>`, then the whole conversation: `gh pr view <N> --comments` and `gh api repos/{owner}/{repo}/pulls/<N>/comments`. Results the author posted and questions already answered are not missing or open. Check out the head in a worktree: `git fetch origin pull/<N>/head:pr-<N>`, `git worktree add --detach <dir> pr-<N>`. Branch: `git diff main...<branch>`.
- Turn every behavioral claim in the description ("fixes", "prevents", "faster") into a checklist item with its trigger.
- Run `npm ci && scripts/check.sh main` at the head and record the result.

Done when the checklist is written and the `check.sh` result is recorded.

## 2. Sources

Check every part the change touches against the original source, not a summary:

| The change touches                                 | Source                                                                                                                                                                                                                                           |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Keyboard or mouse decoding, terminal modes, images | [kitty keyboard protocol](https://sw.kovidgoyal.net/kitty/keyboard-protocol/), [kitty graphics protocol](https://sw.kovidgoyal.net/kitty/graphics-protocol/), [xterm control sequences](https://invisible-island.net/xterm/ctlseqs/ctlseqs.html) |
| The Excalidraw page, saving, exporting             | The types in `node_modules/@excalidraw/excalidraw/dist/types/`                                                                                                                                                                                   |
| The jsdom window, drawing                          | The types in `node_modules/jsdom/` (`@types/jsdom`) and `node_modules/@napi-rs/canvas/index.d.ts`                                                                                                                                                |
| Architecture, terms                                | [docs/architecture.md](../../../docs/architecture.md)                                                                                                                                                                                            |
| Commits, pull request description                  | [CONTRIBUTING.md](../../../CONTRIBUTING.md)                                                                                                                                                                                                      |

Done when every part names its source, or says it has none.

## 3. Reviewers

Assign reviewers per [lenses.md](lenses.md). Every lens reports, an empty result included. Every file in the diff is read by some lens, or the report says why it was skipped.

## 4. Verify

A reviewer's finding is a lead. Before it goes in the report, read the code and the trigger path at the head yourself and give a verdict:

- **confirmed**: the trigger path works at the head; cite the evidence `file:line`. Run it when you can: a test, or a script that calls the real code, with the command and output.
- **refuted**: a line or a checked fact at the head contradicts the claim; cite it.
- **unproven**: neither.

Refuting needs evidence. "Could not verify" or "unlikely" is unproven, not refuted. These subjects cost the most when a defect slips through, so an unproven finding about them stays in the report as a question that says how to confirm it:

- losing or corrupting a drawing on save, or saving the terminal view's transparent background
- leaving the terminal in raw mode, the alternate screen, or with images on it after exit or a crash
- input that reaches the editor out of order, twice, or not at all
- anything the page or the CLI sends over the network
- a frame written after the terminal was restored

Each change usually stays safe because of one fact, such as "every save goes through `writeScene`". Find that fact and prove it with a run where you can, not only by citing code.

Then filter with [false-positives.md](false-positives.md). Defects in unchanged code go to a separate issue unless a changed line causes them. A finding that only asks to "double-check" is a question. Merge duplicates of one claim and keep the strongest wording and the highest level. Several reviewers raising the same thing does not raise its level; a concrete failure does.

When the diff is over 500 lines, run one more round: give the confirmed findings to a new reviewer ("do not repeat these") and ask it to cover the protected subjects no verdict has covered yet. Only one round.

Done when every finding is confirmed, refuted with evidence, or an unproven question. List the refuted ones with reasons, and add recurring wrong findings to false-positives.md.

## 5. Report

| Level | Meaning in this project                                                                                                                 | Before merge                    |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| P0    | A drawing is lost or corrupted, the terminal is unusable after exit, data leaves the machine, or the CLI does not start                 | Blocks merge                    |
| P1    | An editing action stops working, a regression in what the user sees, a hard CONTRIBUTING rule is broken, or CI stops checking something | Fix in this PR                  |
| P2    | A test gap, a path that fails silently, or duplicated logic                                                                             | Fix in this PR or open an issue |
| P3    | Readability that the tools do not check                                                                                                 | Optional                        |

Write in this order so the reader understands it top to bottom in one pass:

1. **What this PR does**: two or three sentences on what changed and why, then where the description and the diff disagree.
2. **Checklist**: every item from step 1, marked met, partly met, missing, or needs a run, with `file:line` or evidence.
3. **Walkthrough**: follow the change in execution order from the entry point, with `file:line`, what each part does, and why. Explain a term the first time it appears.
4. **Findings**: the count per level, then the most severe first. Each with `file:line`, the input or state that breaks, and the suggested fix.
5. **Questions**: unproven findings and what the author needs to answer.
6. **Coverage**: lenses and reviewers that ran, those skipped and why, files skipped, what was not verified (such as a live run in kitty), and the remaining risk.

End with the verdict: can merge, can merge after the P0 and P1 fixes, or cannot merge.

## 6. Post

Only after the user picks the findings to post, put them on GitHub as a pending review with inline comments, and show the user the content first. GitHub comments carry no levels and follow "Writing for teammates" in `excalidraw-tui-conventions`. Persuade with what the change actually does, not with "the rules forbid it". The author has only the PR's base and head, so put anything that lives only on a local branch into the comment itself.

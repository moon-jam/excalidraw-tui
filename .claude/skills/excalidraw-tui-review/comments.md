# Comments, dead code, and duplicated logic

The review's `register` lens finds problems with these rules. Authors use them on their own diff before opening a pull request and delete comments that do not qualify.

## Comments

Delete by default. Only these five kinds stay:

1. License notices.
2. Behavior forced by an external system that the code cannot show. External systems are things we cannot change: kitty, Chrome, Playwright, Excalidraw, the terminal protocols. For example, "screencast frames come at CSS pixel size, so capture each repaint with a screenshot".
3. Docstrings on public interfaces, saying what callers can rely on.
4. Markers a tool requires.
5. A link to the source of a constraint the code cannot express, such as a protocol spec section.

When unsure whether a comment is one of these, delete it.

Always delete:

- Comments that restate the next line.
- Commented-out code.
- Section dividers and banners.
- Notes about this change's discussion ("changed because the review said ..."). Those belong in the pull request.
- Surprising behavior of our own code. Such a comment means the code should change: rename, split a function, or restructure until the behavior needs no comment. Delete the comment and raise the symbol as a finding with the change it needs.

`IMPORTANT`, "do not remove", "temporary", and long justifications are leads, not reasons. Read the nearby code and follow the call they mention. Keep the comment only if it is true on today's code path and is kind 2.

Keep a lint suppression only when the rule misfires. If the suppressed rule can catch a real bug, delete the suppression and fix the code.

## Dead code and duplication

- Functions, parameters, constants, and imports with no callers after the change go in the same pull request. Grep before calling something unused.
- Two pieces of code doing the same thing become one source, and the other place calls it. Changing only one makes the two compute different results.
- A wrapper with one caller that only forwards gets inlined.

## Commit series

A merge keeps every commit. List commits that should be squashed, such as "fix typo" or "fix the previous commit", and commits whose subject does not say what they do.

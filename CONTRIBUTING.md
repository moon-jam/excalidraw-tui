# Contributing

`main` is the shared version. Work on your own branch and open a pull request, so at least one other person sees the change and its verification before it merges.

## Branches and merging

1. Update `main` and start a branch named after its purpose. One pull request handles one problem: a fix together with its tests and docs is one problem; an unrelated cleanup is another pull request.

   ```bash
   git switch main
   git pull --ff-only
   git switch -c fix/restore-terminal-on-crash
   ```

2. Push the branch and open a pull request against `main`. Merge after approval, once the review comments are resolved and `Tests` passes.
3. Merge with **Create a merge commit**, which keeps every commit as it was tested. Do not use squash or rebase merging.

## Commit messages

Write commit messages in English, including the merge commit GitHub creates; check its title and body before merging.

- The subject is at most 50 characters, starts with a capital letter, and has no trailing period. With a type prefix such as `feat:`, the description after it starts with a capital letter.
- The subject is in the imperative mood: `Add`, `Fix`, `Update`.
- A blank line separates the subject from the body. Body lines are at most 72 characters and say what changed and why.
- A commit that changes more than 20 lines needs a body. Fold formatting-only commits into the commit that produced the code.

For example:

```text
feat: Count repeated clicks as a double-click

Excalidraw starts editing a shape's text on a double-click, but the
terminal reports single presses. Count presses on the same spot within
500 ms the way a browser does.
```

`Tests` runs `scripts/check-commits.ts` on every non-merge commit in a pull request, checking the format and that larger commits have a body. `npm ci` also points git at `.githooks/`, whose `commit-msg` hook runs the same check as you commit, so a message that would fail CI is refused before the commit exists. Whether a subject is in the imperative, whether the message makes sense to a teammate, and whether a commit does one thing is up to the reviewer.

## Pull requests

Each pull request says what changed, why, where it sits on the diagrams, and how it was verified. GitHub fills in [`.github/pull_request_template.md`](.github/pull_request_template.md) when you open a pull request in the browser; `gh pr create --body` does not, so fill in its sections yourself.

When you change behavior, name the test that verifies it, and add one in the same pull request if none does. The editor tests in `tests/editor.test.ts` drive the real Excalidraw page in a jsdom window with the bytes kitty sends, so they need a build; `tests/screen.ts` composes the frames the editor sends the way kitty shows them. A change to what the user sees or types should also be tried in kitty. While you work, `npm run dev drawing.excalidraw` opens the editor and reopens it each time you save a source file, after rebuilding `dist/`; reopening clears what you drew and did not save. A build error closes the editor and shows the error until you fix it, and quitting the editor ends `npm run dev`. Options for the editor go after `--`, as in `npm run dev -- --max-fps 60 drawing.excalidraw`, since npm takes options before it for itself.

When you work with an AI agent, `.claude/skills/` (other agents read the same files from `.agents/skills/`) holds this repository's rules for changing code, opening pull requests, and reviewing. Claude Code also runs `scripts/check.sh` before an agent finishes.

## Checks

```bash
npm ci
scripts/check.sh main
```

`scripts/check.sh` runs Biome (lint and format), `tsc`, the build, and the tests, which is what CI runs. The build also writes `dist/THIRD_PARTY_LICENSES` (`scripts/licenses.ts`) and fails when a bundled package ships no license file and `licenses/packages/` has none for it, or when a font folder has no license recorded; add the upstream license text there, with its source. Given a base, it also checks commit messages, that each diagram's `.excalidraw` and `.png` changed together, and that a change to `src/`, `scripts/build.ts`, or a dependency's version either updates [`docs/benchmarks.md`](docs/benchmarks.md) or carries a `Benchmarks:` trailer in a commit message saying why its numbers still hold. `npx biome check --write` fixes formatting.

## Diagrams

`docs/diagrams/` holds the architecture diagrams. The `.excalidraw` file is the source; edit it with `node dist/cli.js docs/diagrams/<name>.excalidraw`, then run `npm run build && npm run diagrams` to export the `.png`, and commit both. When a change alters something a diagram draws, update the diagram in the same pull request.

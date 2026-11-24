---

name: excalidraw-tui-contribute
description: Turn a finished change into a pull request and handle review comments on it. Use when opening a pull request, writing a PR description, pushing a branch for review, or addressing review comments on this repository.
---

# excalidraw-tui contribute

Before opening a pull request, the change must meet the done criteria in `excalidraw-tui-conventions`.

## Open a pull request

1. Check that the branch starts from the latest `main` and does one thing. If it mixes two, tell the user and propose a split.
2. Go through `git diff main...` with [comments.md](../excalidraw-tui-review/comments.md): fix comments, dead code, and duplicated logic, then run `scripts/check.sh` again.
3. Write the description with the sections of `.github/pull_request_template.md`. `gh pr create --body` skips the template, so fill in every section yourself:
   - **What and why**: the reason is the user's. If the diff does not show it, ask; do not invent one.
   - **How it works**: explain it to a teammate reading this code for the first time, including why this approach and not another.
   - **Where it sits on the diagrams**: the box or arrow in `docs/diagrams/` the change touches, or "none".
   - **Verification**: name the tests, and say what you tried in kitty.
4. Show the user the repository, branch, commit list, title, and full description at once. Push and run `gh pr create` only after the user approves. "Send it with title X" counts as approval.

## Handle review comments

1. Read every comment: `gh pr view <N> --comments` and `gh api repos/{owner}/{repo}/pulls/<N>/comments`.
2. Judge each one. Fix the correct ones and say what you fixed in the commit message. When you disagree, give the user your reasons and let the user decide how to reply.
3. After fixing, run `scripts/check.sh main`, and show the user the reply drafts before posting them.

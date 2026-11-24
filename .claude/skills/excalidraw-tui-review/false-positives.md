# Findings not to raise

Every reviewer and the verify step read this. A wrong finding costs the author a round trip and costs the next correct finding some trust. When verification refutes a finding and the same kind of mistake shows up again, add it here.

## Wrong before in this project

- **Screencast frames should always be full resolution.** `Editor` draws the CSS-size screencast frames on purpose while the page changes, because a full-resolution PNG takes Chrome about 50 ms on a retina screen, and captures one sharp frame after the page settles. Do not suggest capturing every repaint at full resolution.

## Never raise

- What `scripts/check.sh` reports: formatting, lint, types, commit message format.
- Defects in unchanged code, unless a changed line causes them. These go to a separate issue.
- Claims about tool behavior (kitty, Chrome, Playwright, Excalidraw) made without checking the spec, the types, or a run. Check first.
- Stale findings: the file was reverted, the cause was fixed at a lower layer, or the test was replaced. Reread the head, not the first diff you saw.

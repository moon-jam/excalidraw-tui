# Findings not to raise

Every reviewer and the verify step read this. A wrong finding costs the author a round trip and costs the next correct finding some trust. When verification refutes a finding and the same kind of mistake shows up again, add it here.

## Wrong before in this project

- **Use Skia's `ctx.filter` for the dark theme.** `flush()` darkens the pixels with `darken()` on purpose: the same filter through `ctx.filter` took about 35 ms a frame on a retina screen. Do not suggest moving it back to `ctx.filter`.

## Never raise

- What `scripts/check.sh` reports: formatting, lint, types, commit message format.
- Defects in unchanged code, unless a changed line causes them. These go to a separate issue.
- Claims about tool behavior (kitty, jsdom, @napi-rs/canvas, Excalidraw) made without checking the spec, the types, or a run. Check first.
- Stale findings: the file was reverted, the cause was fixed at a lower layer, or the test was replaced. Reread the head, not the first diff you saw.

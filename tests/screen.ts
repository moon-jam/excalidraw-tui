import type { Frame } from "../src/editor.ts";

type Image = { data: Buffer; width: number; height: number };

// What kitty shows from the raw frames the native editor sends: the drawing with every partial
// update applied, and the controls drawn over it.
export class Screen {
  private scene?: Image;
  private controls?: Image;

  apply(frame: Frame): void {
    if (frame.format !== "rgba") throw new Error("expected a raw frame");
    const { width, height, rect } = frame;
    if (!rect) {
      this[frame.layer] = { data: Buffer.from(frame.data), width, height };
      return;
    }
    const image = this[frame.layer];
    if (!image) throw new Error(`a partial ${frame.layer} frame came before a full one`);
    for (let row = 0; row < rect.height; row++) {
      const from = row * rect.width * 4;
      frame.data.copy(
        image.data,
        ((rect.y + row) * width + rect.x) * 4,
        from,
        from + rect.width * 4,
      );
    }
  }

  // The screen as one raw frame, the controls blended over the drawing.
  frame(): Frame {
    if (!this.scene) throw new Error("no frame yet");
    const { width, height } = this.scene;
    const out = Buffer.from(this.scene.data);
    const top = this.controls?.data;
    if (top) {
      for (let at = 0; at < out.length; at += 4) {
        const a = (top[at + 3] ?? 0) / 255;
        if (a === 0) continue;
        const b = ((out[at + 3] ?? 0) / 255) * (1 - a);
        const alpha = a + b;
        for (let c = 0; c < 3; c++) {
          out[at + c] = Math.round(((top[at + c] ?? 0) * a + (out[at + c] ?? 0) * b) / alpha);
        }
        out[at + 3] = Math.round(alpha * 255);
      }
    }
    return { format: "rgba", layer: "scene", data: out, width, height };
  }
}

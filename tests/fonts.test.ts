import { describe, expect, it } from "vitest";
import { expandFont, loadGlyphs, registerFonts } from "../src/fonts.ts";

// Needs `npm run build` first for dist/web; scripts/check.sh does that.
describe("Excalidraw's fonts", () => {
  it("draw a character in Xiaolai once text needs it, not in a system font", async () => {
    const canvas = await import("@napi-rs/canvas");
    registerFonts(canvas, "dist/web/fonts");
    const draw = () => {
      const context = canvas.createCanvas(60, 60).getContext("2d");
      context.font = expandFont("48px Xiaolai, sans-serif");
      context.fillText("鬱", 4, 50);
      return context.getImageData(0, 0, 60, 60).data.join();
    };
    const fallback = draw();
    loadGlyphs("鬱");
    const xiaolai = draw();
    expect(xiaolai).not.toBe(fallback);
    loadGlyphs("鬱");
    expect(draw()).toBe(xiaolai);
  });
});

import { describe, expect, it } from "vitest";
import { changedRect, crop } from "../src/frames.ts";

// A 6x4 image whose pixels are all 0, with the given pixels set to 255.
const image = (...pixels: [number, number][]) => {
  const data = Buffer.alloc(6 * 4 * 4);
  for (const [x, y] of pixels) data.fill(255, (y * 6 + x) * 4, (y * 6 + x) * 4 + 4);
  return data;
};

describe("changed rectangles", () => {
  it("is undefined when nothing changed", () => {
    expect(changedRect(image([1, 1]), image([1, 1]), 6, 4)).toBeUndefined();
  });

  it("covers every changed pixel and nothing more", () => {
    expect(changedRect(image(), image([1, 1], [4, 2]), 6, 4)).toEqual({
      x: 1,
      y: 1,
      width: 4,
      height: 2,
    });
  });

  it("finds a change in a single channel of a single pixel", () => {
    const after = image();
    after[(3 * 6 + 5) * 4 + 3] = 1;
    expect(changedRect(image(), after, 6, 4)).toEqual({ x: 5, y: 3, width: 1, height: 1 });
  });

  it("cuts out exactly the rectangle's pixels", () => {
    const pixels = image([2, 1], [3, 2]);
    expect([...crop(pixels, 6, { x: 2, y: 1, width: 2, height: 2 })]).toEqual([
      255, 255, 255, 255, 0, 0, 0, 0, 0, 0, 0, 0, 255, 255, 255, 255,
    ]);
  });
});

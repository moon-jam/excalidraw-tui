// Partial updates for raw RGBA frames: kitty can overwrite a rectangle of an image it already
// has, so a frame only needs the pixels that changed.

export type Rect = { x: number; y: number; width: number; height: number };

function words(pixels: Buffer): Uint32Array {
  // Uint32Array needs 4-byte alignment; getImageData's buffers have it, copies may not.
  const aligned = pixels.byteOffset % 4 === 0 ? pixels : Buffer.from(pixels);
  return new Uint32Array(aligned.buffer, aligned.byteOffset, aligned.byteLength / 4);
}

// The smallest rectangle covering every pixel that differs between two images of the same size,
// or undefined when they are the same.
export function changedRect(
  previous: Buffer,
  next: Buffer,
  width: number,
  height: number,
): Rect | undefined {
  const rowBytes = width * 4;
  const rowDiffers = (y: number) =>
    previous.compare(next, y * rowBytes, (y + 1) * rowBytes, y * rowBytes, (y + 1) * rowBytes) !==
    0;
  let top = 0;
  while (top < height && !rowDiffers(top)) top++;
  if (top === height) return undefined;
  let bottom = height - 1;
  while (!rowDiffers(bottom)) bottom--;
  const before = words(previous);
  const after = words(next);
  let left = width;
  let right = -1;
  for (let y = top; y <= bottom; y++) {
    const row = y * width;
    for (let x = 0; x < left; x++) {
      if (before[row + x] !== after[row + x]) {
        left = x;
        break;
      }
    }
    for (let x = width - 1; x > right; x--) {
      if (before[row + x] !== after[row + x]) {
        right = x;
        break;
      }
    }
  }
  return { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };
}

// The pixels of rect, cut out of an image width pixels wide.
export function crop(pixels: Buffer, width: number, rect: Rect): Buffer {
  const out = Buffer.allocUnsafe(rect.width * rect.height * 4);
  const rowBytes = rect.width * 4;
  for (let row = 0; row < rect.height; row++) {
    const from = ((rect.y + row) * width + rect.x) * 4;
    pixels.copy(out, row * rowBytes, from, from + rowBytes);
  }
  return out;
}

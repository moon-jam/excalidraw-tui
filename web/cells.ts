// Inside tmux a mouse report names a cell, read as its center, up to half a cell from the
// pointer, while Excalidraw catches a selected shape's handles and resize edges within a few CSS
// pixels. These widen that to a cell, reaching into the shape only as far as leaves a cell free
// across its middle, so some cell over a small shape still drags it. cell is in CSS pixels, 0 where
// the mouse reports pixels, which gives Excalidraw's own areas; the rest is in scene units, as
// Excalidraw passes it.

type Shape = { width: number; height: number };

const inward = (cell: number, shape: Shape, zoom: number) =>
  Math.max(
    0,
    Math.min(cell / 2, (Math.min(Math.abs(shape.width), Math.abs(shape.height)) * zoom - cell) / 2),
  );

// Excalidraw's resizeTest() catches an edge within threshold of a line threshold past the shape.
// This moves the line and widens the reach so the area spans a cell, inward as far as allowed.
export function edgeReach(
  cell: number,
  shape: Shape,
  zoom: number,
  threshold: number,
): [line: number, reach: number] {
  const inner = inward(cell, shape, zoom);
  const outer = Math.max(2 * threshold, cell - inner);
  return [(outer - inner) / 2 / zoom, (outer + inner) / 2 / zoom];
}

// Excalidraw's isInsideTransformHandle() for a handle [x, y, width, height], grown toward a cell.
export function catchesHandle(
  cell: number,
  handle: readonly number[],
  x: number,
  y: number,
  shape: Shape,
  zoom: number,
): boolean {
  const [left = 0, top = 0, width = 0, height = 0] = handle;
  const pad = Math.max(0, Math.min((cell - width * zoom) / 2, inward(cell, shape, zoom))) / zoom;
  return x >= left - pad && x <= left + width + pad && y >= top - pad && y <= top + height + pad;
}

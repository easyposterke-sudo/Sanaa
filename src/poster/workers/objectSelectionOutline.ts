export interface ObjectSelectionOutline {
  width: number;
  height: number;
  path: string;
}

// Clockwise segments between the top, right, bottom, and left edge midpoints.
// A cell's bits describe selected corners, starting at the top left and moving clockwise.
const CELL_SEGMENTS = [
  [], [0, 3], [1, 0], [1, 3],
  [2, 1], [0, 3, 2, 1], [2, 0], [2, 3],
  [3, 2], [0, 2], [1, 0, 3, 2], [1, 2],
  [3, 1], [0, 1], [3, 0], [],
];

/** Trace the 50% alpha boundary of the same mask used to apply the selection. */
export function traceSelectionOutline(rgba: Uint8ClampedArray, width: number, height: number): ObjectSelectionOutline {
  const stride = 2 * width + 3;
  const segments = new Map<number, number>();
  const selected = (x: number, y: number) =>
    x >= 0 && x < width && y >= 0 && y < height && rgba[4 * (y * width + x) + 3] >= 128;

  // Include a transparent border so contours close even where the subject touches the edge.
  for (let y = -1; y < height; y++) {
    let topLeft = false;
    let bottomLeft = false;
    for (let x = -1; x < width; x++) {
      const topRight = selected(x + 1, y);
      const bottomRight = selected(x + 1, y + 1);
      const code = Number(topLeft) | (Number(topRight) << 1) | (Number(bottomRight) << 2) | (Number(bottomLeft) << 3);
      topLeft = topRight;
      bottomLeft = bottomRight;

      const edges = CELL_SEGMENTS[code];
      if (edges.length === 0) continue;
      const top = (2 * y + 1) * stride + 2 * x + 2;
      const midpoints = [top, top + stride + 1, top + 2 * stride, top + stride - 1];
      for (let i = 0; i < edges.length; i += 2) {
        segments.set(midpoints[edges[i]], midpoints[edges[i + 1]]);
      }
    }
  }

  const coordinate = (point: number) => `${(point % stride) / 2} ${Math.floor(point / stride) / 2}`;
  const paths: string[] = [];
  for (const start of segments.keys()) {
    let previous = start;
    let point = segments.get(start);
    let path = `M ${coordinate(start)}`;
    segments.delete(start);
    while (point !== undefined && point !== start) {
      const next = segments.get(point);
      // Consecutive steps with the same direction form one straight segment.
      if (next !== undefined && point - previous !== next - point) path += ` L ${coordinate(point)}`;
      segments.delete(point);
      previous = point;
      point = next;
    }
    if (point === start) paths.push(`${path} Z`);
  }

  return { width, height, path: paths.join(' ') };
}

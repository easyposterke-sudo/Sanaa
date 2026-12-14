// Treat transparency as missing data, never as white or black paint.
const OPAQUE = 245;

function adjacent(i: number, w: number, length: number, visit: (index: number) => void) {
  if (i % w) visit(i - 1);
  if ((i + 1) % w) visit(i + 1);
  if (i >= w) visit(i - w);
  if (i + w < length) visit(i + w);
}

function lightness(data: Uint8ClampedArray, i: number) {
  return (data[4 * i] + data[4 * i + 1] * 2 + data[4 * i + 2]) >> 2;
}

/** Follow one transparent opening, including partially erased edge pixels.
 * Refuse the outside of a cutout so a click can't replace its entire surround. */
export function gapMask(data: Uint8ClampedArray, w: number, h: number, x: number, y: number, margin: number) {
  const count = w * h;
  const start = Math.floor(y) * w + Math.floor(x);
  if (x < 0 || x >= w || y < 0 || y >= h || data[start * 4 + 3] >= OPAQUE) {
    throw new Error('Click inside a transparent opening on the Background layer, or use Brush for a visible mark.');
  }
  const mask = new Uint8Array(count);
  const queue = new Uint32Array(count);
  let tail = 0;
  function add(i: number) {
    if (mask[i]) return;
    mask[i] = 255;
    queue[tail++] = i;
  }
  function visitGap(i: number) {
    if (data[i * 4 + 3] < OPAQUE) add(i);
  }
  add(start);
  for (let j = 0; j < tail; j++) {
    const i = queue[j];
    if (i < w || i >= count - w || i % w === 0 || i % w === w - 1) {
      throw new Error('This opening reaches the image boundary. Use Brush to correct just the area you paint.');
    }
    adjacent(i, w, count, visitGap);
  }
  const core = tail;
  let head = 0;
  function expand(i: number) {
    // A second opening across a narrow divider is a separate correction.
    if (data[i * 4 + 3] >= OPAQUE) add(i);
  }
  for (let radius = 0; radius < margin; radius++) {
    const end = tail;
    for (; head < end; head++) adjacent(queue[head], w, count, expand);
  }

  // Estimate the typical background from the outside rim, ignoring small
  // patches of contrasting ink or trim that would streak into a smooth poster.
  const histogram = new Uint32Array(256);
  let samples = 0;
  function sample(i: number) {
    if (mask[i] || data[i * 4 + 3] < OPAQUE) return;
    histogram[lightness(data, i)]++;
    samples++;
  }
  for (let j = head; j < tail; j++) adjacent(queue[j], w, count, sample);
  function middle(bins: Uint32Array) {
    let total = 0;
    for (let l = 0; l < 256; l++) {
      total += bins[l];
      if (total >= samples / 2) return l;
    }
    return 255;
  }
  const median = middle(histogram);
  const deviations = new Uint32Array(256);
  for (let l = 0; l < 256; l++) deviations[Math.abs(l - median)] += histogram[l];
  const tolerance = Math.max(22, 3 * middle(deviations));
  // Keep high-contrast artwork connected to the unmarked side of the rim.
  // Isolated fringe pixels inside the rim are still cleaned away.
  function protect(i: number) {
    if (data[i * 4 + 3] < OPAQUE || Math.abs(lightness(data, i) - median) <= tolerance) return;
    adjacent(i, w, count, neighbor => {
      if (!mask[neighbor] && Math.abs(lightness(data, neighbor) - lightness(data, i)) < 32) mask[i] = 0;
    });
  }
  for (let j = tail - 1; j >= core; j--) protect(queue[j]);
  return { mask, median, tolerance };
}

// Build a pyramid of valid samples, then interpolate back down. Neighbors
// close to the stroke carry fine gradients; coarse levels bridge large gaps.
function interpolate(rgb: Uint8ClampedArray, w: number, h: number) {
  if (w === 1 && h === 1) throw new Error('Leave some visible image around the correction to sample.');
  const cw = Math.ceil(w / 2), ch = Math.ceil(h / 2);
  const coarse = new Uint8ClampedArray(cw * ch * 4);
  let missing = false;
  for (let y = 0; y < h; y += 2) {
    for (let x = 0; x < w; x += 2) {
      let r = 0, g = 0, b = 0, n = 0;
      for (let v = y; v < Math.min(h, y + 2); v++) {
        for (let u = x; u < Math.min(w, x + 2); u++) {
          const k = (v * w + u) * 4;
          if (!rgb[k + 3]) continue;
          r += rgb[k]; g += rgb[k + 1]; b += rgb[k + 2]; n++;
        }
      }
      if (!n) { missing = true; continue; }
      const j = (y / 2 * cw + x / 2) * 4;
      coarse[j] = r / n;
      coarse[j + 1] = g / n;
      coarse[j + 2] = b / n;
      coarse[j + 3] = 255;
    }
  }
  if (missing) interpolate(coarse, cw, ch);
  for (let y = 0; y < h; y++) {
    const v = Math.floor(y / 2);
    const vy = Math.max(0, Math.min(ch - 1, v + (y % 2 ? 1 : -1)));
    for (let x = 0; x < w; x++) {
      const k = (y * w + x) * 4;
      if (rgb[k + 3]) continue;
      const u = Math.floor(x / 2);
      const ux = Math.max(0, Math.min(cw - 1, u + (x % 2 ? 1 : -1)));
      const a = 4 * (v * cw + u), dx = 4 * (ux - u), dy = 4 * cw * (vy - v);
      for (let c = 0; c < 3; c++) {
        const j = a + c;
        rgb[k + c] = (9 * coarse[j] + 3 * coarse[j + dx] + 3 * coarse[j + dy] + coarse[j + dx + dy]) / 16;
      }
    }
  }
  // Relax the boundary against the exact surrounding pixels in both directions.
  for (const step of [1, -1]) {
    for (let i = step > 0 ? 0 : w * h - 1; i >= 0 && i < w * h; i += step) {
      const k = i * 4;
      if (rgb[k + 3]) continue;
      const left = i % w ? k - 4 : k, right = (i + 1) % w ? k + 4 : k;
      const top = i >= w ? k - 4 * w : k, bottom = i < w * (h - 1) ? k + 4 * w : k;
      for (let c = 0; c < 3; c++) {
        rgb[k + c] = (rgb[left + c] + rgb[right + c] + rgb[top + c] + rgb[bottom + c]) / 4;
      }
    }
  }
}

/** Replace only the painted pixels, including any missing opacity. */
export function correctPixels(
  data: Uint8ClampedArray, w: number, h: number,
  { mask, median, tolerance }: { mask: Uint8Array; median?: number; tolerance?: number },
) {
  const samples = data.slice();
  let marked = false;
  for (let i = 0; i < mask.length; i++) {
    if (mask[i]) marked = true;
    const alpha = i * 4 + 3;
    if (mask[i] || data[alpha] < OPAQUE ||
        (median !== undefined && tolerance !== undefined && Math.abs(lightness(data, i) - median) > tolerance)) {
      samples[alpha] = 0;
    }
  }
  if (!marked) throw new Error('Paint inside the selected image.');
  interpolate(samples, w, h);
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    const k = 4 * i;
    const weight = mask[i] / 255;
    const retained = (1 - weight) * data[k + 3] / 255;
    for (let c = 0; c < 3; c++) {
      data[k + c] = (data[k + c] * retained + samples[k + c] * weight) / (weight + retained);
    }
    data[k + 3] = (weight + retained) * 255;
  }
}

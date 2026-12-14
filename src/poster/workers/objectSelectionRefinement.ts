/** Only borrow detail from the salient-object model when it found the boxed object.
 * A nearby person, a logo or a smaller part of a subject must remain selectable. */
export function sameSubject(mask: Uint8ClampedArray, salient: Uint8ClampedArray) {
  let overlap = 0;
  let union = 0;
  for (let i = 3; i < mask.length; i += 4) {
    const a = mask[i] >= 128;
    const b = salient[i] >= 128;
    if (a || b) union++;
    if (a && b) overlap++;
  }
  return union > 0 && overlap / union >= 0.8;
}

// Remove specks detached from the main subject. Leave substantial islands and
// enclosed negative space (such as the gap between an arm and a body) intact.
function cleanIslands(binary: Uint8Array, width: number, mask: Uint8ClampedArray) {
  const queue = new Uint32Array(binary.length);
  const count = binary.reduce((total, pixel) => total + pixel, 0);
  const minimum = Math.min(512, Math.floor(count * 0.01));
  let tail = 0;
  function visit(index: number) {
    if (binary[index] !== 1) return;
    binary[index] = 2;
    queue[tail++] = index;
  }
  for (let i = 0; i < binary.length; i++) {
    if (binary[i] !== 1) continue;
    tail = 0;
    visit(i);
    let supported = 0;
    for (let j = 0; j < tail; j++) {
      const index = queue[j];
      if (mask[index * 4 + 3] >= 128) supported++;
      if (index % width) visit(index - 1);
      if ((index + 1) % width) visit(index + 1);
      visit(index - width);
      visit(index + width);
    }
    // Never import a second, disconnected object from the image-wide model.
    if (tail < minimum || supported === 0) {
      for (let j = 0; j < tail; j++) binary[queue[j]] = 0;
    }
  }
}

// Estimate the edge from nearby foreground/background colours, retaining the
// model boundary when the two colours are indistinguishable.
function edgeAlpha(binary: Uint8Array, rgb: Uint8ClampedArray, width: number, height: number, x: number, y: number) {
  let n = 0, selected = 0;
  let fr = 0, fg = 0, fb = 0, br = 0, bg = 0, bb = 0;
  for (let v = Math.max(0, y - 6); v <= Math.min(height - 1, y + 6); v += 2) {
    for (let u = Math.max(0, x - 6); u <= Math.min(width - 1, x + 6); u += 2) {
      const i = v * width + u;
      const j = i * 4;
      n++;
      if (binary[i]) {
        selected++;
        fr += rgb[j];
        fg += rgb[j + 1];
        fb += rgb[j + 2];
      } else {
        br += rgb[j];
        bg += rgb[j + 1];
        bb += rgb[j + 2];
      }
    }
  }
  const center = binary[y * width + x] ? 1 : 0;
  if (!selected || selected === n) return center * 255;
  br /= n - selected;
  bg /= n - selected;
  bb /= n - selected;
  const dr = fr / selected - br;
  const dg = fg / selected - bg;
  const db = fb / selected - bb;
  const i = (y * width + x) * 4;
  const projection = (rgb[i] - br) * dr + (rgb[i + 1] - bg) * dg + (rgb[i + 2] - bb) * db;
  const contrast = dr * dr + dg * dg + db * db;
  const prior = 0.65 * selected / n + 0.35 * center;
  const colour = Math.max(0, Math.min(1, projection / Math.max(contrast, 1)));
  const weight = 0.68 * contrast / (contrast + 2400);
  const confidence = prior + weight * (colour - prior);
  return (confidence - 0.31) * (255 / 0.38);
}

export function refineObjectMask(
  mask: Uint8ClampedArray, pixels: Uint8ClampedArray, width: number, height: number,
  salient?: Uint8ClampedArray,
) {
  const binary = new Uint8Array(width * height);
  const corroborated = salient && sameSubject(mask, salient);
  for (let i = 0; i < binary.length; i++) {
    const a = i * 4 + 3;
    const score = corroborated ? 0.7 * salient[a] + 0.3 * mask[a] : mask[a];
    binary[i] = Number(score >= 127.5);
  }
  cleanIslands(binary, width, mask);

  // Coverage is only meaningful along the boundary. Model confidence is not
  // opacity, otherwise even unselected background shows through the cutout.
  const band = new Uint8Array(binary.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if ((x && binary[i] !== binary[i - 1]) || (y && binary[i] !== binary[i - width])) {
        for (let row = Math.max(0, y - 5); row <= Math.min(height - 1, y + 4); row++) {
          band.fill(1, row * width + Math.max(0, x - 5), row * width + Math.min(width, x + 5));
        }
      }
    }
  }
  const coverage = new Uint8ClampedArray(binary.length);
  for (let i = 0; i < binary.length; i++) {
    coverage[i] = band[i]
      ? edgeAlpha(binary, pixels, width, height, i % width, Math.floor(i / width))
      : binary[i] ? 255 : 0;
  }
  // Subpixel antialiasing on the contour without feathering the whole mask.
  for (let i = 0; i < binary.length; i++) {
    const x = i % width;
    const center = coverage[i];
    const neighbors = (x ? coverage[i - 1] : center) + (x + 1 < width ? coverage[i + 1] : center)
      + (coverage[i - width] ?? center) + (coverage[i + width] ?? center);
    mask[4 * i + 3] = (center * 6 + neighbors) / 10;
  }
}

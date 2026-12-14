// Coarse-to-fine patch synthesis. Only unmasked, opaque areas can supply texture.
// The worker bounds this search to the selection mask resolution.
interface Level {
  w: number;
  h: number;
  pixels: Uint8ClampedArray;
  hole: Uint8Array;
}

function reduce({ w, h, pixels, hole }: Level): Level {
  const width = Math.ceil(w / 2);
  const height = Math.ceil(h / 2);
  const data = new Uint8ClampedArray(width * height * 4);
  const hidden = new Uint8Array(width * height);
  for (let y = 0; y < h; y += 2) {
    for (let x = 0; x < w; x += 2) {
      const i = y * w + x;
      const j = (y / 2) * width + x / 2;
      const right = i + Number(x + 1 < w);
      const down = y + 1 < h ? w : 0;
      hidden[j] = hole[i] | hole[right] | hole[i + down] | hole[right + down];
      for (let c = 0; c < 4; c++) {
        data[4 * j + c] = (pixels[4 * i + c] + pixels[4 * right + c]
          + pixels[4 * (i + down) + c] + pixels[4 * (right + down) + c]) / 4;
      }
    }
  }
  return { w: width, h: height, pixels: data, hole: hidden };
}

// Seed each pixel with a nearby valid sample, even for gaps touching an edge.
function nearestSamples(valid: Uint8Array, w: number) {
  const field = new Int32Array(valid.length).fill(-1);
  const queue = new Int32Array(valid.length);
  let tail = 0;
  for (let i = 0; i < valid.length; i++) {
    if (valid[i]) {
      field[i] = i;
      queue[tail++] = i;
    }
  }
  if (!tail) return null;
  function spread(i: number, from: number) {
    if (field[i] !== -1) return;
    field[i] = field[from];
    queue[tail++] = i;
  }
  for (let j = 0; j < tail; j++) {
    const i = queue[j];
    if (i % w) spread(i - 1, i);
    if ((i + 1) % w) spread(i + 1, i);
    spread(i - w, i);
    spread(i + w, i);
  }
  return field;
}

// For a large gap, seed the search with overlapping blocks of real texture.
// Starting only with the nearest color tends to leave a flat silhouette.
function seedTexture({ w, h, pixels, hole }: Level, valid: Uint8Array, field: Int32Array) {
  const radius = 7;
  const offsets: number[] = [];
  for (let y = -radius; y <= radius; y++) {
    for (let x = -radius; x <= radius; x++) offsets.push(y * w + x);
  }
  const donors: number[] = [];
  for (let y = radius; y < h - radius; y++) {
    for (let x = radius; x < w - radius; x++) {
      const i = y * w + x;
      if (valid[i] && offsets.every(d => valid[i + d])) donors.push(i);
    }
  }
  if (!donors.length) return false;
  const known = valid.slice();
  const useCount = new Uint16Array(w * h);
  for (let y = 0; y < h + radius; y += 10) {
    for (let x = 0; x < w + radius; x += 10) {
      const i = y * w + x;
      const overlap: number[] = [], gaps: number[] = [];
      for (let dy = Math.max(-y, -radius); dy <= Math.min(radius, h - 1 - y); dy++) {
        for (let dx = Math.max(-x, -radius); dx <= Math.min(radius, w - 1 - x); dx++) {
          const d = dy * w + dx;
          if (known[i + d]) overlap.push(d);
          else if (hole[i + d]) gaps.push(d);
        }
      }
      if (!gaps.length) continue;
      let best = Infinity;
      let chosen = donors[0];
      for (const donor of donors) {
        const dx = x - donor % w;
        const dy = y - Math.floor(donor / w);
        // Penalize overlap with whole previously copied blocks. A one-pixel
        // shift of the center must not let a distinctive motif win repeatedly.
        let reuse = 0;
        for (let v = -5; v <= 5; v += 5) {
          for (let u = -5; u <= 5; u += 5) reuse += useCount[donor + v * w + u];
        }
        let error = (dx * dx + dy * dy * 0.25 + reuse * 480) * Math.max(1, overlap.length);
        for (const d of overlap) {
          const a = 4 * (i + d), b = 4 * (donor + d);
          error += (pixels[a] - pixels[b]) ** 2 + (pixels[a + 1] - pixels[b + 1]) ** 2
            + (pixels[a + 2] - pixels[b + 2]) ** 2;
          if (error >= best) break;
        }
        if (error < best) {
          best = error;
          chosen = donor;
        }
      }
      for (const d of gaps) {
        known[i + d] = 1;
        field[i + d] = chosen + d;
        useCount[chosen + d]++;
        for (let c = 0; c < 3; c++) pixels[4 * (i + d) + c] = pixels[4 * (chosen + d) + c];
      }
    }
  }
  return true;
}

function synthesize(level: Level) {
  const { w, h, pixels, hole } = level;
  const valid = hole.map((value, i) => Number(!value && pixels[4 * i + 3] >= 245));
  const nearest = nearestSamples(valid, w);
  if (!nearest) return null;
  const field = nearest;
  const patch = new Uint8Array(w * h);
  const donors: number[] = [];
  const offsets: number[] = [];
  for (let y = -2; y <= 2; y++) {
    for (let x = -2; x <= 2; x++) offsets.push(y * w + x);
  }
  for (let y = 2; y < h - 2; y++) {
    for (let x = 2; x < w - 2; x++) {
      const i = y * w + x;
      if (valid[i] && offsets.every(d => valid[i + d])) {
        patch[i] = 1;
        donors.push(i);
      }
    }
  }

  const seeded = Math.max(w, h) <= 160 && Math.max(w, h) > 80 &&
    hole.reduce((count, value) => count + value, 0) > hole.length * 0.1 && seedTexture(level, valid, field);
  const smaller = !seeded && Math.max(w, h) > 32 && Math.min(w, h) > 8 && donors.length ? reduce(level) : null;
  const coarse = smaller && synthesize(smaller);
  const targets: number[] = [];
  for (let i = 0; i < hole.length; i++) {
    if (!hole[i]) continue;
    targets.push(i);
    const x = i % w;
    const y = Math.floor(i / w);
    const parent = smaller && coarse ? Math.floor(y / 2) * smaller.w + Math.floor(x / 2) : 0;
    if (smaller && coarse) {
      const sample = coarse[parent];
      const sx = (sample % smaller.w) * 2 + x % 2;
      const sy = Math.floor(sample / smaller.w) * 2 + y % 2;
      if (sx < w && sy < h && patch[sy * w + sx]) field[i] = sy * w + sx;
    }
    for (let c = 0; c < 3; c++) {
      pixels[4 * i + c] = smaller && coarse ? smaller.pixels[4 * parent + c] : pixels[4 * field[i] + c];
    }
  }
  if (!donors.length) return field;

  // Propagate coherent offsets from neighbors, then try random alternatives.
  // A fixed seed makes reapplying the same selection reproducible.
  let seed = 1729;
  function random(n: number) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor(seed / 4294967296 * n);
  }
  function match(i: number, step: number) {
    const x = i % w;
    const y = Math.floor(i / w);
    const left = Math.max(-2, -x);
    const right = Math.min(2, w - 1 - x);
    const top = Math.max(-2, -y);
    const bottom = Math.min(2, h - 1 - y);
    let best = Infinity;
    function consider(sample: number) {
      if (!patch[sample]) return;
      let error = 0;
      for (let dy = top; dy <= bottom; dy++) {
        for (let dx = left; dx <= right; dx++) {
          const offset = dy * w + dx;
          const a = (i + offset) * 4;
          const b = (sample + offset) * 4;
          const r = pixels[a] - pixels[b];
          const g = pixels[a + 1] - pixels[b + 1];
          const blue = pixels[a + 2] - pixels[b + 2];
          error += (r * r + g * g + blue * blue) * (hole[i + offset] ? 1 : 4);
          if (error >= best) return;
        }
      }
      best = error;
      field[i] = sample;
    }
    consider(field[i]);
    if (x - step >= 0 && x - step < w) consider(field[i - step] + step);
    if (hole[i - step * w]) consider(field[i - step * w] + step * w);
    consider(donors[random(donors.length)]);
    consider(field[i] + (random(9) - 4) * w + random(9) - 4);
  }

  const passes = Math.max(w, h) > 256 ? 2 : 5;
  for (let pass = 0; pass < passes; pass++) {
    const step = pass % 2 ? -1 : 1;
    for (let j = 0; j < targets.length; j++) {
      match(targets[step === 1 ? j : targets.length - 1 - j], step);
    }
    // Overlapping patches vote for each repaired pixel, reducing seams.
    for (const i of targets) {
      let r = 0, g = 0, b = 0, n = 0;
      for (const d of offsets) {
        if (!hole[i + d] || Math.abs((i + d) % w - i % w) > 2) continue;
        const source = (field[i + d] - d) * 4;
        r += pixels[source];
        g += pixels[source + 1];
        b += pixels[source + 2];
        n++;
      }
      pixels[i * 4] = r / n;
      pixels[i * 4 + 1] = g / n;
      pixels[i * 4 + 2] = b / n;
    }
  }
  return field;
}

/** Expand past hair and anti-aliased pixels, feathering only the outer margin. */
export function repairArea(source: Uint8ClampedArray, mask: Uint8ClampedArray, w: number, h: number) {
  const distance = new Uint16Array(w * h).fill(65535);
  for (let i = 0; i < distance.length; i++) {
    if (mask[4 * i + 3] > 0) distance[i] = 0;
    if (i % w) distance[i] = Math.min(distance[i], distance[i - 1] + 1);
    if (i >= w) distance[i] = Math.min(distance[i], distance[i - w] + 1);
  }
  for (let i = distance.length - 1; i >= 0; i--) {
    if ((i + 1) % w) distance[i] = Math.min(distance[i], distance[i + 1] + 1);
    if (i + w < distance.length) distance[i] = Math.min(distance[i], distance[i + w] + 1);
  }
  const margin = Math.max(2, Math.round(Math.max(w, h) * 0.016));
  const hole = new Uint8Array(w * h);
  const alpha = new Uint8ClampedArray(w * h);
  let samples = 0;
  for (let i = 0; i < distance.length; i++) {
    hole[i] = Number(distance[i] <= margin);
    const opacity = source[4 * i + 3];
    if (!hole[i] && opacity >= 245) samples++;
    const blend = Math.min(1, Math.max(0, (margin + 1 - distance[i]) / (margin * 0.5)));
    alpha[i] = opacity * blend;
  }
  if (!samples) throw new Error('Too little visible background to sample. Turn off Auto-fill background or refine the selection.');
  return { hole, alpha };
}

export function contentAwareFill(source: Uint8ClampedArray, mask: Uint8ClampedArray, w: number, h: number) {
  const pixels = new Uint8ClampedArray(source);
  const { hole, alpha } = repairArea(source, mask, w, h);
  if (!synthesize({ w, h, pixels, hole })) {
    throw new Error('Too little visible background to sample. Turn off Auto-fill background or refine the selection.');
  }
  for (let i = 0; i < alpha.length; i++) pixels[4 * i + 3] = alpha[i];
  return pixels;
}

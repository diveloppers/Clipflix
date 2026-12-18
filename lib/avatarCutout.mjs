// Small, dependency-free background cutout for uploaded presenter images.
// It flood-fills from the border and clears pixels that are close to the
// border color, so a character on a plain background becomes transparent.
// Works on any {data, width, height} ImageData-shaped object (browser or test).

export function colorDistance(r1, g1, b1, r2, g2, b2) {
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

export function removeBackgroundPixels({data, width, height}, {tolerance = 34, feather = 18} = {}) {
  const w = Math.max(1, Number(width) || 1);
  const h = Math.max(1, Number(height) || 1);
  const src = data instanceof Uint8ClampedArray ? new Uint8ClampedArray(data) : new Uint8ClampedArray(data || []);
  const total = w * h;
  if (src.length < total * 4) return {data: src, width: w, height: h, removed: 0};

  const visited = new Uint8Array(total);
  const queue = [];
  const push = (x, y, r, g, b) => {
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    const idx = y * w + x;
    if (visited[idx]) return;
    const o = idx * 4;
    if (src[o + 3] === 0) { visited[idx] = 1; return; }
    const d = colorDistance(src[o], src[o + 1], src[o + 2], r, g, b);
    if (d > tolerance) return;
    visited[idx] = 1;
    queue.push({idx, r, g, b});
  };

  for (let x = 0; x < w; x++) {
    for (const y of [0, h - 1]) {
      const o = (y * w + x) * 4;
      push(x, y, src[o], src[o + 1], src[o + 2]);
    }
  }
  for (let y = 0; y < h; y++) {
    for (const x of [0, w - 1]) {
      const o = (y * w + x) * 4;
      push(x, y, src[o], src[o + 1], src[o + 2]);
    }
  }

  let removed = 0;
  for (let head = 0; head < queue.length; head++) {
    const {idx, r, g, b} = queue[head];
    const o = idx * 4;
    const d = colorDistance(src[o], src[o + 1], src[o + 2], r, g, b);
    // Soft edge: keep partially transparent pixels near the tolerance edge.
    const alpha = d > tolerance - feather ? Math.round(255 * Math.max(0, (tolerance - d) / Math.max(1, feather))) : 0;
    src[o + 3] = Math.min(src[o + 3], alpha);
    if (src[o + 3] === 0) removed += 1;
    const x = idx % w;
    const y = Math.floor(idx / w);
    push(x - 1, y, r, g, b);
    push(x + 1, y, r, g, b);
    push(x, y - 1, r, g, b);
    push(x, y + 1, r, g, b);
  }
  return {data: src, width: w, height: h, removed};
}

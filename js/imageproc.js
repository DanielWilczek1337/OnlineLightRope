// Image processing: binary image -> 1-pixel-wide centre-line skeleton.
// All masks are Uint8Array(w*h) with 1 = ink (black line), 0 = background.

const N8 = [[0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1]]; // N, NE, E, SE, S, SW, W, NW (ring order)

/** Grayscale + threshold. Transparent pixels count as white. */
export function toBinary(imageData, threshold) {
  const { width: w, height: h, data } = imageData;
  const bin = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const a = data[i * 4 + 3] / 255;
    const r = data[i * 4] * a + 255 * (1 - a);
    const g = data[i * 4 + 1] * a + 255 * (1 - a);
    const b = data[i * 4 + 2] * a + 255 * (1 - a);
    bin[i] = 0.299 * r + 0.587 * g + 0.114 * b < threshold ? 1 : 0;
  }
  // keep a 1px empty frame so neighbourhood lookups never leave the image
  for (let x = 0; x < w; x++) { bin[x] = 0; bin[(h - 1) * w + x] = 0; }
  for (let y = 0; y < h; y++) { bin[y * w] = 0; bin[y * w + w - 1] = 0; }
  return bin;
}

/** 8-connected component labelling. Returns { labels: Int32Array (-1 = background), comps: [{pixels, minX, minY, maxX, maxY}] } */
export function components(mask, w, h) {
  const labels = new Int32Array(w * h).fill(-1);
  const comps = [];
  const stack = [];
  for (let i = 0; i < w * h; i++) {
    if (!mask[i] || labels[i] !== -1) continue;
    const id = comps.length;
    const c = { pixels: [], minX: w, minY: h, maxX: 0, maxY: 0 };
    labels[i] = id; stack.push(i);
    while (stack.length) {
      const p = stack.pop();
      c.pixels.push(p);
      const x = p % w, y = (p / w) | 0;
      if (x < c.minX) c.minX = x; if (x > c.maxX) c.maxX = x;
      if (y < c.minY) c.minY = y; if (y > c.maxY) c.maxY = y;
      for (const [dx, dy] of N8) {
        const q = p + dy * w + dx;
        if (mask[q] && labels[q] === -1) { labels[q] = id; stack.push(q); }
      }
    }
    comps.push(c);
  }
  return { labels, comps };
}

/** Chamfer (3-4) distance transform: approx. Euclidean distance (px) from each ink pixel to the nearest background pixel. */
export function distanceTransform(mask, w, h) {
  const INF = 1e9;
  const d = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) d[i] = mask[i] ? INF : 0;
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x; if (!d[i]) continue;
    d[i] = Math.min(d[i], d[i - 1] + 3, d[i - w] + 3, d[i - w - 1] + 4, d[i - w + 1] + 4);
  }
  for (let y = h - 2; y > 0; y--) for (let x = w - 2; x > 0; x--) {
    const i = y * w + x; if (!d[i]) continue;
    d[i] = Math.min(d[i], d[i + 1] + 3, d[i + w] + 3, d[i + w + 1] + 4, d[i + w - 1] + 4);
  }
  for (let i = 0; i < w * h; i++) d[i] /= 3;
  return d;
}

/** Zhang-Suen thinning (in place on a copy). */
export function zhangSuen(mask, w, h) {
  const img = mask.slice();
  const del = [];
  let changed = true;
  while (changed) {
    changed = false;
    for (let pass = 0; pass < 2; pass++) {
      del.length = 0;
      for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
        const i = y * w + x; if (!img[i]) continue;
        const p2 = img[i - w], p3 = img[i - w + 1], p4 = img[i + 1], p5 = img[i + w + 1];
        const p6 = img[i + w], p7 = img[i + w - 1], p8 = img[i - 1], p9 = img[i - w - 1];
        const B = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9;
        if (B < 2 || B > 6) continue;
        const seq = [p2, p3, p4, p5, p6, p7, p8, p9, p2];
        let A = 0; for (let k = 0; k < 8; k++) if (!seq[k] && seq[k + 1]) A++;
        if (A !== 1) continue;
        if (pass === 0 ? (p2 * p4 * p6 || p4 * p6 * p8) : (p2 * p4 * p8 || p2 * p6 * p8)) continue;
        del.push(i);
      }
      for (const i of del) img[i] = 0;
      if (del.length) changed = true;
    }
  }
  return img;
}

/**
 * Remove redundant skeleton pixels (staircase corners) so every line pixel has
 * exactly 2 neighbours. Removes only "simple" non-end pixels: removal keeps
 * foreground 8-connectivity and background 4-connectivity.
 */
export function minimalSkeleton(skel, w, h) {
  let changed = true;
  while (changed) {
    changed = false;
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const i = y * w + x; if (!skel[i]) continue;
      const ring = N8.map(([dx, dy]) => skel[i + dy * w + dx]);
      const n = ring.reduce((a, b) => a + b, 0);
      if (n < 2) continue; // keep end points
      if (fgGroups(ring) === 1 && bgGroups(ring) === 1) { skel[i] = 0; changed = true; }
    }
  }
  return skel;
}

// number of 8-connected foreground groups among the 8 neighbours
function fgGroups(ring) {
  const parent = [0, 1, 2, 3, 4, 5, 6, 7];
  const find = a => (parent[a] === a ? a : (parent[a] = find(parent[a])));
  const join = (a, b) => { parent[find(a)] = find(b); };
  for (let k = 0; k < 8; k++) {
    if (!ring[k]) continue;
    if (ring[(k + 1) % 8]) join(k, (k + 1) % 8);
    if (k % 2 === 0 && ring[(k + 2) % 8]) join(k, (k + 2) % 8); // N-E, E-S, S-W, W-N touch diagonally
  }
  const roots = new Set();
  for (let k = 0; k < 8; k++) if (ring[k]) roots.add(find(k));
  return roots.size;
}

// number of 4-connected background runs in the ring that touch a 4-neighbour of the centre
function bgGroups(ring) {
  if (ring.every(v => !v)) return 1;
  let start = ring.findIndex(v => v); // rotate so we start on foreground
  let groups = 0, inRun = false, touches = false;
  for (let k = 1; k <= 8; k++) {
    const idx = (start + k) % 8;
    if (!ring[idx]) {
      if (!inRun) { inRun = true; touches = false; }
      if (idx % 2 === 0) touches = true;
    } else if (inRun) {
      inRun = false; if (touches) groups++;
    }
  }
  return groups;
}

/**
 * Full pipeline: binary mask -> skeleton.
 * Filled blobs (e.g. a solid eye dot) are replaced by their outline ring
 * when `filledToOutline` is set, otherwise removed.
 * Returns { skel, strokeHalfWidth, filledCount }.
 */
export function skeletonize(bin, w, h, { filledToOutline = true, filledFactor = 2.5, minPixels = 8 } = {}) {
  const work = bin.slice();
  const { comps } = components(work, w, h);
  for (const c of comps) if (c.pixels.length < minPixels) for (const p of c.pixels) work[p] = 0;

  // typical stroke half width = median distance value along the first skeleton
  const dt = distanceTransform(work, w, h);
  let skel = zhangSuen(work, w, h);
  const vals = [];
  for (let i = 0; i < w * h; i++) if (skel[i]) vals.push(dt[i]);
  vals.sort((a, b) => a - b);
  const half = Math.max(1, vals.length ? vals[vals.length >> 1] : 1);

  // detect filled blobs: components whose thickest point is far above the typical stroke
  let filledCount = 0;
  const { comps: comps2 } = components(work, w, h);
  for (const c of comps2) {
    let maxD = 0;
    for (const p of c.pixels) if (dt[p] > maxD) maxD = dt[p];
    if (maxD < Math.max(3, filledFactor * half)) continue;
    // a filled shape is wide all over (an eye dot); a brush stroke that only
    // swells in places is long compared with its area, so it stays a line
    let skelPx = 0;
    for (const p of c.pixels) if (skel[p]) skelPx++;
    const meanHalf = c.pixels.length / (2 * Math.max(1, skelPx));
    if (meanHalf < filledFactor * half) continue;
    filledCount++;
    for (const p of c.pixels) work[p] = 0;
    if (filledToOutline) drawRing(work, w, h, c, Math.max(2, Math.round(half)));
  }
  if (filledCount) skel = zhangSuen(work, w, h);
  minimalSkeleton(skel, w, h);
  return { skel, strokeHalfWidth: half, filledCount };
}

// Replace a filled component by a ring along its outer border (holes filled first).
function drawRing(work, w, h, c, ringWidth) {
  const x0 = Math.max(0, c.minX - 1), y0 = Math.max(0, c.minY - 1);
  const x1 = Math.min(w - 1, c.maxX + 1), y1 = Math.min(h - 1, c.maxY + 1);
  const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
  // local region mask: 1 = component
  const region = new Uint8Array(bw * bh);
  for (const p of c.pixels) region[((p / w | 0) - y0) * bw + (p % w - x0)] = 1;
  // flood the outside from the bbox frame; everything not reached is the filled shape
  const outside = new Uint8Array(bw * bh);
  const stack = [];
  for (let x = 0; x < bw; x++) { stack.push(x, (bh - 1) * bw + x); }
  for (let y = 0; y < bh; y++) { stack.push(y * bw, y * bw + bw - 1); }
  while (stack.length) {
    const p = stack.pop();
    if (outside[p] || region[p]) continue;
    outside[p] = 1;
    const x = p % bw, y = (p / bw) | 0;
    if (x > 0) stack.push(p - 1); if (x < bw - 1) stack.push(p + 1);
    if (y > 0) stack.push(p - bw); if (y < bh - 1) stack.push(p + bw);
  }
  const filled = new Uint8Array(bw * bh);
  for (let i = 0; i < bw * bh; i++) filled[i] = outside[i] ? 0 : 1;
  const d = distanceTransform(filled, bw, bh);
  for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
    const v = d[y * bw + x];
    if (v > 0 && v <= ringWidth) work[(y + y0) * w + (x + x0)] = 1;
  }
}

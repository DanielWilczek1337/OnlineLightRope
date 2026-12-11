// Small mesh toolkit: profile sweeps, polygon triangulation, transforms,
// binary STL and a store-only ZIP writer. A mesh is { pos: number[] (xyz...), idx: number[] (triangles) }.
// Parts may consist of several overlapping closed shells; slicers merge those.

export const newMesh = () => ({ pos: [], idx: [] });

export function append(dst, src) {
  const base = dst.pos.length / 3;
  for (const v of src.pos) dst.pos.push(v);
  for (const i of src.idx) dst.idx.push(i + base);
  return dst;
}

// ---------- vectors ----------
export const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const len = a => Math.hypot(a[0], a[1], a[2]);
export const unit = a => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

// ---------- polygons ----------

/** Signed area of a 2D polygon (positive = counter-clockwise). */
export function area2(poly) {
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x0, y0] = poly[i], [x1, y1] = poly[(i + 1) % poly.length];
    s += x0 * y1 - x1 * y0;
  }
  return s / 2;
}

/** Ear-clipping triangulation of a simple CCW polygon. Returns index triples. */
export function triangulate(poly) {
  const n = poly.length;
  const V = [...Array(n).keys()];
  const tris = [];
  const isConvex = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]) > 1e-12;
  const inside = (p, a, b, c) => {
    const d1 = (p[0] - b[0]) * (a[1] - b[1]) - (a[0] - b[0]) * (p[1] - b[1]);
    const d2 = (p[0] - c[0]) * (b[1] - c[1]) - (b[0] - c[0]) * (p[1] - c[1]);
    const d3 = (p[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (p[1] - a[1]);
    return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0));
  };
  let guard = 0;
  while (V.length > 3 && guard++ < 10000) {
    let clipped = false;
    for (let k = 0; k < V.length; k++) {
      const i0 = V[(k + V.length - 1) % V.length], i1 = V[k], i2 = V[(k + 1) % V.length];
      const a = poly[i0], b = poly[i1], c = poly[i2];
      if (!isConvex(a, b, c)) continue;
      let ear = true;
      for (const j of V) {
        if (j === i0 || j === i1 || j === i2) continue;
        if (inside(poly[j], a, b, c)) { ear = false; break; }
      }
      if (!ear) continue;
      tris.push([i0, i1, i2]);
      V.splice(k, 1);
      clipped = true;
      break;
    }
    if (!clipped) { // degenerate leftovers: fan them
      for (let k = 1; k + 1 < V.length; k++) tris.push([V[0], V[k], V[k + 1]]);
      return tris;
    }
  }
  if (V.length === 3) tris.push([V[0], V[1], V[2]]);
  return tris;
}

/**
 * Sweep a 2D profile (CCW, [σ, ν]) along frames { o, s, v } (origin, lateral axis,
 * up axis; tangent = s × v). Closed shell with end caps.
 */
export function sweep(frames, profile) {
  const m = newMesh();
  if (frames.length < 2) return m;
  const n = profile.length;
  for (const f of frames) {
    for (const [a, b] of profile) {
      m.pos.push(f.o[0] + a * f.s[0] + b * f.v[0], f.o[1] + a * f.s[1] + b * f.v[1], f.o[2] + a * f.s[2] + b * f.v[2]);
    }
  }
  for (let i = 0; i + 1 < frames.length; i++) {
    for (let k = 0; k < n; k++) {
      const A = i * n + k, B = i * n + ((k + 1) % n), C = (i + 1) * n + ((k + 1) % n), D = (i + 1) * n + k;
      m.idx.push(A, B, C, A, C, D);
    }
  }
  const tris = triangulate(profile);
  const last = (frames.length - 1) * n;
  for (const [a, b, c] of tris) {
    m.idx.push(a, c, b);                   // start cap faces backwards
    m.idx.push(last + a, last + b, last + c); // end cap faces forwards
  }
  return m;
}

/** Axis-aligned box as a closed mesh. */
export function box(min, max) {
  const [x0, y0, z0] = min, [x1, y1, z1] = max;
  const pos = [x0, y0, z0, x1, y0, z0, x1, y1, z0, x0, y1, z0, x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1];
  const idx = [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7];
  return { pos, idx };
}

// ---------- transforms ----------

export function transform(mesh, fn) {
  const pos = [];
  for (let i = 0; i < mesh.pos.length; i += 3) {
    const p = fn([mesh.pos[i], mesh.pos[i + 1], mesh.pos[i + 2]]);
    pos.push(p[0], p[1], p[2]);
  }
  return { pos, idx: mesh.idx.slice() };
}

export function bounds(mesh) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < mesh.pos.length; i += 3) {
    for (let a = 0; a < 3; a++) {
      const v = mesh.pos[i + a];
      if (v < min[a]) min[a] = v;
      if (v > max[a]) max[a] = v;
    }
  }
  return { min, max };
}

/** Rotation matrix (rows) that turns unit vector a onto unit vector b. */
function rotationOnto(a, b) {
  const v = cross(a, b), c = dot(a, b);
  if (c < -0.999999) { // opposite: rotate 180° around any perpendicular axis
    const p = Math.abs(a[0]) < 0.9 ? unit(cross(a, [1, 0, 0])) : unit(cross(a, [0, 1, 0]));
    return [[2 * p[0] * p[0] - 1, 2 * p[0] * p[1], 2 * p[0] * p[2]], [2 * p[1] * p[0], 2 * p[1] * p[1] - 1, 2 * p[1] * p[2]], [2 * p[2] * p[0], 2 * p[2] * p[1], 2 * p[2] * p[2] - 1]];
  }
  const k = 1 / (1 + c);
  return [
    [v[0] * v[0] * k + c, v[0] * v[1] * k - v[2], v[0] * v[2] * k + v[1]],
    [v[1] * v[0] * k + v[2], v[1] * v[1] * k + c, v[1] * v[2] * k - v[0]],
    [v[2] * v[0] * k - v[1], v[2] * v[1] * k + v[0], v[2] * v[2] * k + c],
  ];
}
const apply = (M, p) => [dot(M[0], p), dot(M[1], p), dot(M[2], p)];

/**
 * Orient a part for printing: `down` becomes -Z, then the part is turned about Z
 * so it fits the bed best, and placed on the bed (z = 0, centred).
 * Returns { mesh, size: [x, y, z], fits }.
 */
export function layFlat(mesh, down, bed) {
  const M = rotationOnto(unit(down), [0, 0, -1]);
  let m = transform(mesh, p => apply(M, p));
  // best rotation about Z
  const xy = [];
  for (let i = 0; i < m.pos.length; i += 3) xy.push([m.pos[i], m.pos[i + 1]]);
  const hull = convexHull(xy);
  let best = null;
  for (let deg = 0; deg < 180; deg += 3) {
    const a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const [x, y] of hull) {
      const u = x * c - y * s, w = x * s + y * c;
      if (u < x0) x0 = u; if (u > x1) x1 = u; if (w < y0) y0 = w; if (w > y1) y1 = w;
    }
    const W = x1 - x0, H = y1 - y0;
    const ratio = Math.min(Math.max(W / bed[0], H / bed[1]), Math.max(W / bed[1], H / bed[0]));
    if (!best || ratio < best.ratio) best = { ratio, a, swap: Math.max(W / bed[0], H / bed[1]) > Math.max(W / bed[1], H / bed[0]) };
  }
  const a = best.a + (best.swap ? Math.PI / 2 : 0), c = Math.cos(a), s = Math.sin(a);
  m = transform(m, ([x, y, z]) => [x * c - y * s, x * s + y * c, z]);
  const b = bounds(m);
  const off = [-(b.min[0] + b.max[0]) / 2, -(b.min[1] + b.max[1]) / 2, -b.min[2]];
  m = transform(m, p => add(p, off));
  const size = sub(b.max, b.min);
  return { mesh: m, size, fits: size[0] <= bed[0] + 1e-6 && size[1] <= bed[1] + 1e-6 && size[2] <= bed[2] + 1e-6 };
}

export function convexHull(points) {
  const p = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const crossO = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [], upper = [];
  for (const q of p) { while (lower.length >= 2 && crossO(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop(); lower.push(q); }
  for (let i = p.length - 1; i >= 0; i--) { const q = p[i]; while (upper.length >= 2 && crossO(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop(); upper.push(q); }
  upper.pop(); lower.pop();
  return lower.concat(upper);
}

/** How well a 2D point set (plus margin) fits a bed: <= 1 means it fits (best rotation). */
export function fitRatio(points, margin, bed) {
  const hull = convexHull(points);
  let best = Infinity;
  for (let deg = 0; deg < 180; deg += 6) {
    const a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const [x, y] of hull) {
      const u = x * c - y * s, w = x * s + y * c;
      if (u < x0) x0 = u; if (u > x1) x1 = u; if (w < y0) y0 = w; if (w > y1) y1 = w;
    }
    const W = x1 - x0 + 2 * margin, H = y1 - y0 + 2 * margin;
    best = Math.min(best, Math.max(W / bed[0], H / bed[1]), Math.max(W / bed[1], H / bed[0]));
  }
  return best;
}

// ---------- files ----------

/** Binary STL. */
export function toSTL(mesh, name = 'part') {
  const nTri = mesh.idx.length / 3;
  const buf = new ArrayBuffer(84 + nTri * 50);
  const dv = new DataView(buf);
  const header = ('Light Rope Frame Generator: ' + name).slice(0, 80);
  for (let i = 0; i < header.length; i++) dv.setUint8(i, header.charCodeAt(i) & 0x7f);
  dv.setUint32(80, nTri, true);
  let o = 84;
  const P = mesh.pos;
  for (let t = 0; t < nTri; t++) {
    const a = mesh.idx[3 * t] * 3, b = mesh.idx[3 * t + 1] * 3, c = mesh.idx[3 * t + 2] * 3;
    const u = [P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]];
    const v = [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]];
    const nrm = unit(cross(u, v));
    for (const x of nrm) { dv.setFloat32(o, x, true); o += 4; }
    for (const q of [a, b, c]) for (let k = 0; k < 3; k++) { dv.setFloat32(o, P[q + k], true); o += 4; }
    dv.setUint16(o, 0, true); o += 2;
  }
  return new Uint8Array(buf);
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** ZIP archive (no compression) from [{ name, data: Uint8Array }]. */
export function zip(files) {
  const enc = new TextEncoder();
  const chunks = [], central = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.name), crc = crc32(f.data), size = f.data.length;
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true); local.setUint16(4, 20, true); local.setUint16(6, 0x0800, true);
    local.setUint16(8, 0, true); local.setUint32(14, crc, true); local.setUint32(18, size, true);
    local.setUint32(22, size, true); local.setUint16(26, name.length, true);
    chunks.push(new Uint8Array(local.buffer), name, f.data);
    const cd = new DataView(new ArrayBuffer(46));
    cd.setUint32(0, 0x02014b50, true); cd.setUint16(4, 20, true); cd.setUint16(6, 20, true); cd.setUint16(8, 0x0800, true);
    cd.setUint32(16, crc, true); cd.setUint32(20, size, true); cd.setUint32(24, size, true);
    cd.setUint16(28, name.length, true); cd.setUint32(42, offset, true);
    central.push(new Uint8Array(cd.buffer), name);
    offset += 30 + name.length + size;
  }
  const cdSize = central.reduce((s, c) => s + c.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
  return new Blob([...chunks, ...central, new Uint8Array(end.buffer)], { type: 'application/zip' });
}

// Stage 2: turn the stage-1 route (pixels) into a physical 3D rope path (mm)
// that never bends tighter than the rope's minimum bend radius R.
//
// Coordinates: x, y in the picture plane (y down, like the image), z = depth
// (+z towards the front viewer, -z towards the back).
//
// Steps
//  1. Scale to mm. Small closed rings that hang only on links (e.g. the eye)
//     become circles of radius R.
//  2. Lines the rope runs twice get strands one behind the other in depth
//     (first pass in front, second behind), so from each side they look like
//     one line. Single passes stay at z = 0.
//  3. At a dead end the rope turns around in a loop standing in depth: a
//     keyhole of three arcs of radius R in the plane of the line and z.
//     Seen from the front it lies exactly on the line.
//  4. Relaxation: wherever the local 3D bend radius is < R, points are pulled
//     sideways towards their neighbours until every bend is >= R (with a
//     limit on how far anything may move, and a spring back to the drawing).
//  5. Report spots still too tight, where the rope left the drawing (in the
//     picture plane) and where it touches or crosses itself.

export const KIND = ['line', 'double', 'bridge', 'bulb'];
const K_LINE = 0, K_DOUBLE = 1, K_BRIDGE = 2, K_BULB = 3;

export function smoothRoute(res, { mmPerPx: k, ropeD, bendR, noRelax = false, force = false }) {
  const g = res.graph, segs = res.route.segments;
  const h = ropeD / 2;
  const R = Math.max(bendR, h * 1.05);
  // sample spacing (mm): fine enough for smooth arcs, never finer than 2 image pixels
  // (otherwise the pixel staircase of the traced lines looks like real zigzags)
  const ds = clamp(Math.max(R / 8, 2 * k), 0.5, 8);

  // 1. geometry in mm, small isolated rings -> circles of radius R
  const geom = g.edges.map(e => e.pts.map(([x, y]) => [x * k, y * k]));
  const enlarged = enlargeLoops(g, geom, R);
  const oriented = segs.map(s => (s.rev ? geom[s.edge].slice().reverse() : geom[s.edge].slice()));

  // reference = the drawing as the rope should follow it (picture plane, for deviation)
  const ref = [];
  for (const p of oriented) for (const q of resample(p, ds / 2)) ref.push(q);

  // 2. depth level of every pass: strands of a twice-run line sit one behind the other
  const passNo = new Map();
  const zLevel = segs.map(s => {
    if (s.times < 2) return 0;
    const n = passNo.get(s.edge) || 0;
    passNo.set(s.edge, n + 1);
    return ((s.times - 1) / 2 - n) * 2 * h; // 2 passes: +h (front), -h (back)
  });

  // 3. dead ends: the pair of consecutive passes out and back along the same line
  const turn = new Map(); // index of the outgoing segment -> keyhole info
  for (let i = 0; i + 1 < segs.length; i++) {
    const s = segs[i], nx = segs[i + 1], e = g.edges[s.edge];
    if (nx.edge !== s.edge || nx.rev === s.rev || e.a === e.b || s.times !== 2) continue;
    const L = polyLen(oriented[i]);
    // The line must hold the split of the strands to front/back (an S-bend of
    // ~2*sqrt(R*hh)) plus the keyhole itself. Strands normally sit ±h; on a
    // short line, spreading them further makes the keyhole shorter: use the
    // spread that needs the least length.
    let hh = h, need = deadEndLength(h, R);
    if (need > L) {
      for (let t = 1; t <= 20; t++) {
        const c = h + ((R - h) * t) / 20, l = deadEndLength(c, R);
        if (l < need) { need = l; hh = c; }
      }
    }
    zLevel[i] = hh; zLevel[i + 1] = -hh;
    turn.set(i, { hh, short: L < need - 1e-6 });
  }

  const lanes = oriented.map((p, i) => denoise(resample(p, ds), 3).map(([x, y]) => [x, y, zLevel[i]]));
  const kindOf = s => (s.kind === 'bridge' ? K_BRIDGE : s.times > 1 ? K_DOUBLE : K_LINE);

  const P = [], K = [];
  const push = (pts, kind) => {
    for (const p of pts) {
      const q = P[P.length - 1];
      if (q && Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) < 1e-6) continue;
      P.push(p); K.push(kind);
    }
  };
  // per-point code = kind | layer << 2, layer: 0 single strand, 1 front strand, 2 back strand, 3 depth loop
  const code = i => kindOf(segs[i]) | ((zLevel[i] > 0 ? 1 : zLevel[i] < 0 ? 2 : 0) << 2);
  let bulbs = 0, shortEnds = 0;
  for (let i = 0; i < segs.length; i++) {
    const t = turn.get(i);
    if (!t) { push(lanes[i], code(i)); continue; }
    // forced mode keeps the depth loops fixed: build them straight (exact arcs)
    // and 3 % wider, so they stay safely above the bend radius
    const kh = force ? depthKeyhole(lanes[i], t.hh, R * 1.03, ds, true) : depthKeyhole(oriented[i], t.hh, R, ds);
    lanes[i] = trimEnd(lanes[i], kh.reach);
    lanes[i + 1] = trimStart(lanes[i + 1], kh.reach);
    push(lanes[i], code(i));
    push(kh.pts, K_BULB | (3 << 2));
    bulbs++;
    if (t.short) shortEnds++;
  }

  // 4. relax to the bend radius
  let { xs, ys, zs, kinds: codes } = resampleK(P, K, ds);
  let relaxed = { xs, ys, zs, ok: false, iterations: 0 };
  if (!noRelax && !force) relaxed = relax(xs, ys, zs, codes, R, 1.5 * R);
  if (!noRelax && force) {
    // "Force the bend radius": no limit on how far the rope may move off the
    // drawing; also checks over two steps (catches zigzags); depth loops stay
    // fixed. Squeezing a corner can push two points on top of each other, which
    // hides the corner from the test: drop doubled points and relax again.
    let org = { xs, ys, zs }, iterations = 0;
    const opt = { scales: [1, 2], pinLoops: true, origin: null };
    for (let round = 0; round < 4; round++) {
      relaxed = relax(xs, ys, zs, codes, R, Infinity, 2000, { ...opt, origin: org });
      iterations += relaxed.iterations;
      ({ xs, ys, zs } = relaxed);
      const keep = [0];
      for (let i = 1; i < xs.length - 1; i++) {
        const j = keep[keep.length - 1];
        if (Math.hypot(xs[i] - xs[j], ys[i] - ys[j], zs[i] - zs[j]) >= 0.3 * ds) keep.push(i);
      }
      keep.push(xs.length - 1);
      if (keep.length === xs.length) break;
      const pick = (a, T) => T.from(keep, i => a[i]);
      xs = pick(xs, Float64Array); ys = pick(ys, Float64Array); zs = pick(zs, Float64Array);
      codes = pick(codes, Uint8Array);
      org = { xs: pick(org.xs, Float64Array), ys: pick(org.ys, Float64Array), zs: pick(org.zs, Float64Array) };
    }
    relaxed.iterations = iterations;
  }
  ({ xs, ys, zs } = relaxed);
  const kinds = codes.map(c => c & 3);
  const layers = codes.map(c => c >> 2);
  const n = xs.length;

  // 5a. spots still tighter than the limit
  let minR = Infinity, tightLen = 0, maxZ = 0;
  const tight = new Uint8Array(n);
  for (let i = 0; i < n; i++) maxZ = Math.max(maxZ, Math.abs(zs[i]));
  for (let i = 1; i < n - 1; i++) {
    const r = bendAt(xs, ys, zs, i);
    if (r < minR) minR = r;
    if (r < R * 0.95) tight[i] = 1;
  }
  for (let i = 1; i < n; i++) if (tight[i] || tight[i - 1]) tightLen += dist3(xs, ys, zs, i, i - 1);
  const tightSpots = [];
  for (let i = 0; i < n; i++) {
    if (tight[i] && !tightSpots.some(s => Math.hypot(s.x - xs[i], s.y - ys[i]) < 2 * R)) tightSpots.push({ x: xs[i], y: ys[i] });
  }

  // 5b. deviation from the drawing in the picture plane (> one rope diameter)
  const devLimit = ropeD;
  const refGrid = grid(ref.map(p => p[0]), ref.map(p => p[1]), devLimit);
  const dev = new Uint8Array(n);
  let devLen = 0;
  for (let i = 0; i < n; i++) {
    if (kinds[i] === K_BULB) continue;
    if (!near(refGrid, ref, xs[i], ys[i], devLimit)) { dev[i] = 1; if (i) devLen += dist3(xs, ys, zs, i, i - 1); }
  }

  // 5c. rope touching / crossing itself (parts far apart along the rope but close in space)
  const clashes = findClashes(xs, ys, zs, ds, ropeD * 0.8, 3 * R);

  let total = 0;
  for (let i = 1; i < n; i++) total += dist3(xs, ys, zs, i, i - 1);

  return {
    xs, ys, zs, kinds, layers, dev, tight, clashes, tightSpots, ropeD, h,
    stats: {
      total, minR, bulbs, shortEnds, enlarged, devLen, devLimit, R, tightLen,
      depth: 2 * maxZ + ropeD, converged: relaxed.ok, iterations: relaxed.iterations,
      forced: force,
    },
  };
}

// ---------- geometry helpers ----------

function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
function norm(x, y) { const l = Math.hypot(x, y) || 1; return [x / l, y / l]; }
function dist3(xs, ys, zs, i, j) { return Math.hypot(xs[i] - xs[j], ys[i] - ys[j], zs[i] - zs[j]); }
function polyLen(pts) {
  let s = 0;
  for (let i = 1; i < pts.length; i++) s += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  return s;
}

/** Radius of the circle through three 3D points. */
function circumR3(ax, ay, az, bx, by, bz, cx, cy, cz) {
  const a = Math.hypot(bx - cx, by - cy, bz - cz), b = Math.hypot(ax - cx, ay - cy, az - cz), c = Math.hypot(ax - bx, ay - by, az - bz);
  const ux = bx - ax, uy = by - ay, uz = bz - az, vx = cx - ax, vy = cy - ay, vz = cz - az;
  const cross = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
  return cross < 1e-12 ? Infinity : (a * b * c) / (2 * cross);
}

/** Local bend radius at i (the tighter of the 1-step and 2-step estimates). */
function bendAt(xs, ys, zs, i) {
  const n = xs.length;
  if (i < 1 || i > n - 2) return Infinity;
  let r = circumR3(xs[i - 1], ys[i - 1], zs[i - 1], xs[i], ys[i], zs[i], xs[i + 1], ys[i + 1], zs[i + 1]);
  if (i >= 2 && i < n - 2) {
    r = Math.min(r, 1.01 * circumR3(xs[i - 2], ys[i - 2], zs[i - 2], xs[i], ys[i], zs[i], xs[i + 2], ys[i + 2], zs[i + 2]));
  }
  return r;
}

/** Uniformly resample a 2D polyline at spacing ds (keeps both end points). */
function resample(pts, ds) {
  if (pts.length < 2) return pts.map(p => p.slice());
  const out = [pts[0].slice()];
  let carry = 0;
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0] = pts[i - 1], [x1, y1] = pts[i];
    const L = Math.hypot(x1 - x0, y1 - y0);
    let t = ds - carry;
    while (t <= L) { out.push([x0 + (x1 - x0) * (t / L), y0 + (y1 - y0) * (t / L)]); t += ds; }
    carry = L - (t - ds);
  }
  const last = pts[pts.length - 1], q = out[out.length - 1];
  if (Math.hypot(last[0] - q[0], last[1] - q[1]) > ds * 0.3) out.push(last.slice());
  else out[out.length - 1] = last.slice();
  return out;
}

/** Resample a 3D polyline with per-point kinds (kind of the stretch arriving at a point). */
function resampleK(P, K, ds) {
  const xs = [P[0][0]], ys = [P[0][1]], zs = [P[0][2]], kinds = [K[0]];
  let carry = 0;
  for (let i = 1; i < P.length; i++) {
    const [x0, y0, z0] = P[i - 1], [x1, y1, z1] = P[i];
    const L = Math.hypot(x1 - x0, y1 - y0, z1 - z0);
    let t = ds - carry;
    while (t <= L) {
      const f = t / L;
      xs.push(x0 + (x1 - x0) * f); ys.push(y0 + (y1 - y0) * f); zs.push(z0 + (z1 - z0) * f); kinds.push(K[i]);
      t += ds;
    }
    carry = L - (t - ds);
  }
  const last = P[P.length - 1];
  const j = xs.length - 1;
  if (Math.hypot(last[0] - xs[j], last[1] - ys[j], last[2] - zs[j]) > ds * 0.3) {
    xs.push(last[0]); ys.push(last[1]); zs.push(last[2]); kinds.push(K[K.length - 1]);
  } else { xs[j] = last[0]; ys[j] = last[1]; zs[j] = last[2]; }
  return { xs: Float64Array.from(xs), ys: Float64Array.from(ys), zs: Float64Array.from(zs), kinds: Uint8Array.from(kinds) };
}

/** A few passes of a [1 2 1]/4 filter (end points fixed): removes the pixel staircase. */
function denoise(pts, passes) {
  let p = pts;
  for (let k = 0; k < passes; k++) {
    if (p.length < 3) return p;
    const q = p.map(v => v.slice());
    for (let i = 1; i < p.length - 1; i++) {
      q[i][0] = (p[i - 1][0] + 2 * p[i][0] + p[i + 1][0]) / 4;
      q[i][1] = (p[i - 1][1] + 2 * p[i][1] + p[i + 1][1]) / 4;
    }
    p = q;
  }
  return p;
}

/** Point at arc length `dist` before the end of a polyline (clamped to its start). */
function pointBack(pts, dist) {
  let acc = 0;
  for (let i = pts.length - 1; i > 0; i--) {
    const L = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    if (acc + L >= dist) {
      const t = L ? (dist - acc) / L : 0;
      return [pts[i][0] + (pts[i - 1][0] - pts[i][0]) * t, pts[i][1] + (pts[i - 1][1] - pts[i][1]) * t];
    }
    acc += L;
  }
  return pts[0];
}

// drop the points that lie within `reach` (along the line) of the tip
function trimEnd(lane, reach) {
  let n = lane.length, acc = 0;
  while (n > 1) {
    const a = lane[n - 1], b = lane[n - 2];
    if (acc >= reach) break;
    acc += Math.hypot(a[0] - b[0], a[1] - b[1]);
    n--;
  }
  return lane.slice(0, n);
}
function trimStart(lane, reach) {
  let s = 0, acc = 0;
  while (s < lane.length - 1) {
    if (acc >= reach) break;
    acc += Math.hypot(lane[s + 1][0] - lane[s][0], lane[s + 1][1] - lane[s][1]);
    s++;
  }
  return lane.slice(s);
}

/** How far back from the tip (along the line) a keyhole with strands ±hh reaches. */
function keyholeReach(hh, R) {
  return R + Math.sqrt(Math.max(0, 4 * R * R - (hh + R) * (hh + R)));
}

/** Line length a dead end needs: strands split to ±hh (S-bend) plus the keyhole. */
function deadEndLength(hh, R) {
  return 2 * Math.sqrt(R * hh) + keyholeReach(hh, R);
}

/**
 * Turn-around loop standing in depth. In the plane spanned by the line and
 * depth z: arrive on the front strand (z = +hh), bend away, go round a circle
 * of radius R (centre R before the tip, z = 0) and come back on the rear
 * strand (z = -hh). Three tangent arcs of radius R. The loop is wrapped along
 * the line itself (also if it curves), so seen from the front every point lies
 * on the line.
 */
function depthKeyhole(line, hh, R, ds, straight = false) {
  const cx = -R;
  const dx = Math.sqrt(Math.max(0, 4 * R * R - (hh + R) * (hh + R)));
  const x1 = cx - dx;
  const local = []; // [x along u, w]; w = -z
  const arc = (c, a0, a1) => {
    const steps = Math.max(2, Math.ceil((Math.abs(a1 - a0) * R) / ds));
    for (let j = 0; j <= steps; j++) {
      const a = a0 + ((a1 - a0) * j) / steps;
      local.push([c[0] + R * Math.cos(a), c[1] + R * Math.sin(a)]);
    }
  };
  const c1 = [x1, -hh - R], C = [cx, 0], c3 = [x1, hh + R];
  arc(c1, Math.PI / 2, Math.atan2(C[1] - c1[1], C[0] - c1[0]));
  const b0 = Math.atan2(c1[1] - C[1], c1[0] - C[0]);
  arc(C, b0, -b0);
  arc(c3, Math.atan2(C[1] - c3[1], C[0] - c3[0]), -Math.PI / 2);
  if (straight) {
    // straight along the direction of the line's last stretch: exact arcs, never
    // tighter than R, even where the line end curves (seen from the front it may
    // stick out a little from a curved line)
    const tip = line[line.length - 1], back = pointBack(line, Math.min(R, polyLen(line)));
    const [ux, uy] = norm(tip[0] - back[0], tip[1] - back[1]);
    const pts = local.map(([x, w]) => [tip[0] + ux * x, tip[1] + uy * x, -w]);
    return { pts, reach: -x1 };
  }
  const pts = local.map(([x, w]) => { const [px, py] = pointBack(line, -x); return [px, py, -w]; });
  return { pts, reach: -x1 };
}

/**
 * Closed rings that hang only on links (an isolated ring such as the eye) and
 * are smaller than the bend radius are pushed out onto a circle of radius R.
 */
function enlargeLoops(g, geom, R) {
  const parent = g.nodes.map((_, i) => i);
  const find = a => (parent[a] === a ? a : (parent[a] = find(parent[a])));
  const lineDeg = new Array(g.nodes.length).fill(0);
  g.edges.forEach(e => {
    if (e.kind === 'bridge') return;
    parent[find(e.a)] = find(e.b);
    lineDeg[e.a]++; lineDeg[e.b]++;
  });
  const pieces = new Map();
  g.edges.forEach((e, i) => {
    if (e.kind === 'bridge') return;
    const r = find(e.a);
    if (!pieces.has(r)) pieces.set(r, []);
    pieces.get(r).push(i);
  });

  let count = 0;
  for (const edgeIds of pieces.values()) {
    // a plain ring: every node of the piece has exactly two line edges
    const nodes = new Set();
    for (const i of edgeIds) { nodes.add(g.edges[i].a); nodes.add(g.edges[i].b); }
    if ([...nodes].some(v => lineDeg[v] !== 2)) continue;
    const pts = [];
    for (const i of edgeIds) for (const p of geom[i]) pts.push(p);
    if (pts.length < 6) continue;
    let cx = 0, cy = 0;
    for (const p of pts) { cx += p[0]; cy += p[1]; }
    cx /= pts.length; cy /= pts.length;
    let r = 0;
    for (const p of pts) r += Math.hypot(p[0] - cx, p[1] - cy);
    r /= pts.length;
    if (r >= R) continue;
    const toCircle = p => {
      const [ux, uy] = norm(p[0] - cx, p[1] - cy);
      return [cx + ux * R, cy + uy * R];
    };
    for (const i of edgeIds) geom[i] = densify(geom[i], 1).map(toCircle);
    g.edges.forEach((e, j) => {
      if (e.kind !== 'bridge') return;
      const q = geom[j];
      if (nodes.has(e.a)) q[0] = toCircle(q[0]);
      if (nodes.has(e.b)) q[q.length - 1] = toCircle(q[q.length - 1]);
    });
    count++;
  }
  return count;
}

// insert points so no step is longer than `step`
function densify(pts, step) {
  const out = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0] = pts[i - 1], [x1, y1] = pts[i];
    const n = Math.ceil(Math.hypot(x1 - x0, y1 - y0) / step);
    for (let j = 1; j <= n; j++) out.push([x0 + ((x1 - x0) * j) / n, y0 + ((y1 - y0) * j) / n]);
  }
  return out;
}

/**
 * Enforce the bend radius point by point: a point whose bend (circle through it
 * and its two neighbours) is tighter than R is moved towards its neighbours'
 * chord, by exactly as much as needed for radius R. Curves that are already
 * wide enough are never touched, so rings and arcs don't shrink. Fixed points
 * (depth loops, both rope ends) never move, and no point moves further than
 * maxDev from its start: where the drawing is simply too tight (cusps, a narrow
 * beak) the spot stays too tight and is reported instead of collapsing.
 */
function relax(xs, ys, zs, codes, R, maxDev, maxIter = 4000, { scales = [1], pinLoops = false, origin = null } = {}) {
  const n = xs.length;
  const ox = origin ? origin.xs : xs.slice(), oy = origin ? origin.ys : ys.slice(), oz = origin ? origin.zs : zs.slice();
  xs = xs.slice(); ys = ys.slice(); zs = zs.slice();
  // forced mode: the inside of a depth loop stays fixed, its last points at either end may adapt to the line
  const isLoop = i => i >= 0 && i < n && (codes[i] & 3) === K_BULB;
  const fixed = i => i === 0 || i === n - 1 || (pinLoops && isLoop(i - 4) && isLoop(i + 4));
  const target = pinLoops ? R * 0.99 : R; // forced mode: small margin, so rounding errors are left alone
  let iter = 0;
  for (; iter < maxIter; iter++) {
    let moved = 0;
    for (const sc of scales) for (let i = sc; i < n - sc; i++) {
      if (fixed(i)) continue;
      const ax = xs[i - sc], ay = ys[i - sc], az = zs[i - sc], cx = xs[i + sc], cy = ys[i + sc], cz = zs[i + sc];
      let tx = cx - ax, ty = cy - ay, tz = cz - az;
      const L = Math.hypot(tx, ty, tz);
      if (L < 1e-9) continue;
      tx /= L; ty /= L; tz /= L;
      const mx = (ax + cx) / 2, my = (ay + cy) / 2, mz = (az + cz) / 2;
      let vx = xs[i] - mx, vy = ys[i] - my, vz = zs[i] - mz;
      const along = vx * tx + vy * ty + vz * tz;
      vx -= along * tx; vy -= along * ty; vz -= along * tz;
      const sag = Math.hypot(vx, vy, vz);
      // height of an arc of radius R through both neighbours, at the point's position along the chord
      const half = Math.min(L / 2, target);
      const d = Math.min(Math.abs(along), half);
      const allowed = Math.sqrt(target * target - d * d) - Math.sqrt(target * target - half * half);
      if (sag <= allowed * 1.001) continue;
      const f = 1 - allowed / sag;
      let x = xs[i] - vx * f, y = ys[i] - vy * f, z = zs[i] - vz * f;
      const ex = x - ox[i], ey = y - oy[i], ez = z - oz[i], el = Math.hypot(ex, ey, ez);
      if (el > maxDev) { const g = maxDev / el; x = ox[i] + ex * g; y = oy[i] + ey * g; z = oz[i] + ez * g; }
      if (Math.hypot(x - xs[i], y - ys[i], z - zs[i]) > 1e-4) moved++;
      xs[i] = x; ys[i] = y; zs[i] = z;
    }
    if (!moved) break;
  }
  let ok = true;
  for (let i = 1; i < n - 1 && ok; i++) if (!fixed(i) && bendAt(xs, ys, zs, i) < R * 0.95) ok = false;
  return { xs, ys, zs, ok, iterations: iter };
}

// ---------- spatial hashing ----------

function grid(xs, ys, cell) {
  const map = new Map();
  for (let i = 0; i < xs.length; i++) {
    const key = Math.floor(xs[i] / cell) + ',' + Math.floor(ys[i] / cell);
    let list = map.get(key);
    if (!list) map.set(key, (list = []));
    list.push(i);
  }
  return { map, cell };
}

function near(gr, pts, x, y, dist) {
  const cx = Math.floor(x / gr.cell), cy = Math.floor(y / gr.cell);
  for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
    const list = gr.map.get((cx + a) + ',' + (cy + b));
    if (!list) continue;
    for (const j of list) if (Math.hypot(pts[j][0] - x, pts[j][1] - y) <= dist) return true;
  }
  return false;
}

/** Spots where two parts of the rope (far apart along the rope) come closer than `dist` in 3D. */
function findClashes(xs, ys, zs, ds, dist, minArc) {
  const gr = grid(xs, ys, dist);
  const gap = Math.ceil(minArc / ds);
  const spots = [];
  for (let i = 0; i < xs.length; i++) {
    const cx = Math.floor(xs[i] / dist), cy = Math.floor(ys[i] / dist);
    let hit = false;
    for (let a = -1; a <= 1 && !hit; a++) for (let b = -1; b <= 1 && !hit; b++) {
      const list = gr.map.get((cx + a) + ',' + (cy + b));
      if (!list) continue;
      for (const j of list) {
        if (j <= i + gap) continue;
        if (dist3(xs, ys, zs, i, j) < dist) { hit = true; break; }
      }
    }
    if (hit && !spots.some(s => Math.hypot(s.x - xs[i], s.y - ys[i]) < minArc / 2)) spots.push({ x: xs[i], y: ys[i] });
  }
  return spots;
}

// Skeleton -> line graph. Nodes are line ends and junctions, edges are pixel polylines.
//
// Graph shape:
//   nodes: [{ x, y, removed? }]
//   edges: [{ a, b, pts: [[x,y],...], len, kind: 'line' | 'bridge', removed? }]
// pts always start at node a and end at node b.

const N8 = [[0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1]];

export function polyLength(pts) {
  let s = 0;
  for (let i = 1; i < pts.length; i++) s += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  return s;
}

/** Build the raw graph from a minimal skeleton. */
export function buildGraph(skel, w, h) {
  const nbrs = i => {
    const out = [];
    for (const [dx, dy] of N8) { const q = i + dy * w + dx; if (skel[q]) out.push(q); }
    return out;
  };
  const deg = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) if (skel[i]) deg[i] = nbrs(i).length;

  // node pixels: degree != 2. Adjacent junction pixels form one node.
  const nodeOf = new Int32Array(w * h).fill(-1);
  const nodes = [];
  for (let i = 0; i < w * h; i++) {
    if (!skel[i] || deg[i] === 2 || deg[i] === 0 || nodeOf[i] !== -1) continue;
    const id = nodes.length;
    const members = [i]; nodeOf[i] = id;
    if (deg[i] >= 3) {
      for (let k = 0; k < members.length; k++) for (const q of nbrs(members[k])) {
        if (deg[q] >= 3 && nodeOf[q] === -1) { nodeOf[q] = id; members.push(q); }
      }
    }
    let sx = 0, sy = 0;
    for (const p of members) { sx += p % w; sy += (p / w) | 0; }
    nodes.push({ x: sx / members.length, y: sy / members.length });
  }

  const edges = [];
  const visited = new Uint8Array(w * h); // interior (degree-2) pixels already traced
  const directPairs = new Set();
  const xy = p => [p % w, (p / w) | 0];

  const trace = (startPix, firstPix) => {
    const a = nodeOf[startPix];
    const pix = [startPix, firstPix];
    let prev = startPix, cur = firstPix;
    while (nodeOf[cur] === -1) {
      visited[cur] = 1;
      const next = nbrs(cur).find(q => q !== prev);
      if (next === undefined) break; // should not happen on a clean skeleton
      prev = cur; cur = next; pix.push(cur);
      if (cur === startPix) break;
    }
    const b = nodeOf[cur];
    if (b === -1) return;
    const pts = pix.map(xy);
    pts[0] = [nodes[a].x, nodes[a].y];
    pts[pts.length - 1] = [nodes[b].x, nodes[b].y];
    edges.push({ a, b, pts, len: polyLength(pts), kind: 'line' });
  };

  for (let i = 0; i < w * h; i++) {
    if (nodeOf[i] === -1) continue;
    for (const q of nbrs(i)) {
      if (nodeOf[q] === nodeOf[i]) continue; // inside the same junction cluster
      if (nodeOf[q] !== -1) {
        const key = Math.min(i, q) + ',' + Math.max(i, q);
        if (directPairs.has(key)) continue;
        directPairs.add(key);
        const pa = nodes[nodeOf[i]], pb = nodes[nodeOf[q]];
        const pts = [[pa.x, pa.y], [pb.x, pb.y]];
        edges.push({ a: nodeOf[i], b: nodeOf[q], pts, len: polyLength(pts), kind: 'line' });
      } else if (!visited[q]) {
        trace(i, q);
      }
    }
  }

  // closed loops without any junction: make one pixel a node and trace the loop
  for (let i = 0; i < w * h; i++) {
    if (!skel[i] || deg[i] !== 2 || visited[i] || nodeOf[i] !== -1) continue;
    const id = nodes.length;
    nodeOf[i] = id; nodes.push({ x: i % w, y: (i / w) | 0 });
    const [q] = nbrs(i);
    visited[i] = 1;
    trace(i, q);
  }
  return { nodes, edges };
}

/** Degrees of all nodes (self loops count 2), ignoring removed edges. */
export function degrees(g) {
  const d = new Array(g.nodes.length).fill(0);
  for (const e of g.edges) { if (e.removed) continue; d[e.a]++; d[e.b]++; }
  return d;
}

/** Merge every node of degree 2 into one continuous edge (repeat until none left). */
export function mergeDegree2(g) {
  let changed = true;
  while (changed) {
    changed = false;
    const inc = g.nodes.map(() => []);
    for (let k = 0; k < g.edges.length; k++) {
      const e = g.edges[k]; if (e.removed) continue;
      inc[e.a].push(k); if (e.b !== e.a) inc[e.b].push(k);
    }
    for (let v = 0; v < g.nodes.length; v++) {
      if (g.nodes[v].removed || g.nodes[v].keep) continue;
      const list = inc[v].filter(k => !g.edges[k].removed);
      if (list.length !== 2) continue;
      const [e1, e2] = list.map(k => g.edges[k]);
      if (e1.a === e1.b || e2.a === e2.b) continue;
      const p1 = e1.b === v ? e1.pts : e1.pts.slice().reverse(); // ends at v
      const u = e1.b === v ? e1.a : e1.b;
      const p2 = e2.a === v ? e2.pts : e2.pts.slice().reverse(); // starts at v
      const x = e2.a === v ? e2.b : e2.a;
      const pts = p1.concat(p2.slice(1));
      e1.removed = e2.removed = true;
      g.nodes[v].removed = true;
      g.edges.push({ a: u, b: x, pts, len: polyLength(pts), kind: e1.kind === 'bridge' || e2.kind === 'bridge' ? 'bridge' : 'line' });
      changed = true;
      break; // incidence lists are stale now
    }
  }
  // isolated nodes
  const d = degrees(g);
  g.nodes.forEach((n, i) => { if (!d[i]) n.removed = true; });
}

/**
 * Remove short dangling branches (thinning artefacts) and tiny isolated pieces.
 * `halfAt(x, y)` (optional) gives the local stroke half width: where a brush
 * stroke swells, thinning leaves longer spurs, so the limit grows with it.
 */
export function prune(g, spurLen, minPieceLen, halfAt = null) {
  for (let round = 0; round < 3; round++) {
    const d = degrees(g);
    let any = false;
    for (const e of g.edges) {
      if (e.removed || e.a === e.b) continue;
      const da = d[e.a], db = d[e.b];
      if (!((da === 1 && db >= 3) || (db === 1 && da >= 3))) continue;
      const j = g.nodes[da >= 3 ? e.a : e.b];
      const limit = halfAt ? Math.max(spurLen, 2.5 * halfAt(j.x, j.y)) : spurLen;
      if (e.len < limit) { e.removed = true; any = true; }
    }
    mergeDegree2(g);
    if (!any) break;
  }
  // tiny connected pieces
  for (const comp of connectedComponents(g)) {
    const total = comp.edges.reduce((s, k) => s + g.edges[k].len, 0);
    if (total < minPieceLen) for (const k of comp.edges) g.edges[k].removed = true;
  }
  mergeDegree2(g);
}

/** Connected components as [{ nodes:[ids], edges:[ids] }] over non-removed edges. */
export function connectedComponents(g) {
  const parent = g.nodes.map((_, i) => i);
  const find = a => (parent[a] === a ? a : (parent[a] = find(parent[a])));
  for (const e of g.edges) if (!e.removed) parent[find(e.a)] = find(e.b);
  const map = new Map();
  g.edges.forEach((e, k) => {
    if (e.removed) return;
    const r = find(e.a);
    if (!map.has(r)) map.set(r, { nodes: new Set(), edges: [] });
    const c = map.get(r); c.edges.push(k); c.nodes.add(e.a); c.nodes.add(e.b);
  });
  return [...map.values()].map(c => ({ nodes: [...c.nodes], edges: c.edges }));
}

/** Nearest point on any non-removed edge. Returns { edge, idx, dist } (idx = polyline vertex). */
export function nearestEdgePoint(g, x, y, filter = () => true) {
  let best = null;
  g.edges.forEach((e, k) => {
    if (e.removed || !filter(e, k)) return;
    e.pts.forEach((p, idx) => {
      const d = Math.hypot(p[0] - x, p[1] - y);
      if (!best || d < best.dist) best = { edge: k, idx, dist: d };
    });
  });
  return best;
}

/** Split edge k at polyline vertex idx; returns the node id at that point. */
export function splitEdge(g, k, idx) {
  const e = g.edges[k];
  if (idx <= 0) return e.a;
  if (idx >= e.pts.length - 1) return e.b;
  const [x, y] = e.pts[idx];
  const v = g.nodes.length;
  g.nodes.push({ x, y });
  const p1 = e.pts.slice(0, idx + 1), p2 = e.pts.slice(idx);
  e.removed = true;
  g.edges.push({ a: e.a, b: v, pts: p1, len: polyLength(p1), kind: e.kind });
  g.edges.push({ a: v, b: e.b, pts: p2, len: polyLength(p2), kind: e.kind });
  return v;
}

/**
 * Connect separate pieces with straight "bridge" edges (shortest gaps first,
 * Prim-style from the longest piece) so one continuous rope can reach them.
 */
export function bridgeComponents(g) {
  const bridges = [];
  for (;;) {
    const comps = connectedComponents(g);
    if (comps.length <= 1) break;
    comps.sort((p, q) => sum(g, q) - sum(g, p));
    const main = new Set(comps[0].edges);
    let best = null;
    for (let c = 1; c < comps.length; c++) {
      for (const k of comps[c].edges) {
        const pts = g.edges[k].pts;
        for (let i = 0; i < pts.length; i++) {
          for (const m of main) {
            const qs = g.edges[m].pts;
            for (let j = 0; j < qs.length; j++) {
              const d = Math.hypot(pts[i][0] - qs[j][0], pts[i][1] - qs[j][1]);
              if (!best || d < best.d) best = { d, k, i, m, j };
            }
          }
        }
      }
    }
    // split the other piece first; splitting may append edges but keeps indices of old ones valid
    const vOther = splitEdge(g, best.k, best.i);
    const vMain = splitEdge(g, best.m, best.j);
    const a = g.nodes[vMain], b = g.nodes[vOther];
    const pts = [[a.x, a.y], [b.x, b.y]];
    g.edges.push({ a: vMain, b: vOther, pts, len: polyLength(pts), kind: 'bridge' });
    g.nodes[vMain].keep = g.nodes[vOther].keep = true;
    bridges.push(g.edges.length - 1);
  }
  return bridges;
}

function sum(g, comp) { return comp.edges.reduce((s, k) => s + g.edges[k].len, 0); }

/** Compact the graph (drop removed nodes/edges, renumber). */
export function compact(g) {
  const map = new Map();
  const nodes = [];
  g.nodes.forEach((n, i) => { if (!n.removed) { map.set(i, nodes.length); nodes.push({ x: n.x, y: n.y }); } });
  const edges = g.edges.filter(e => !e.removed).map(e => ({ ...e, a: map.get(e.a), b: map.get(e.b) }));
  return { nodes, edges };
}

/**
 * Close small gaps in the drawing: pair up free line ends (degree 1) that lie
 * within `tol` of each other, nearest pairs first, and join each pair with a
 * short straight line. Brush drawings often stop a hair short of the line they
 * meet; without this every such gap costs a turn-around or a retrace.
 * Returns the number of gaps closed.
 */
export function closeGaps(g, tol) {
  const d = degrees(g);
  const ends = [];
  g.nodes.forEach((n, i) => { if (!n.removed && d[i] === 1) ends.push(i); });
  // which edge each free end belongs to (to skip joining both ends of one short stroke)
  const edgeOf = new Map();
  g.edges.forEach((e, k) => { if (!e.removed) { edgeOf.set(e.a, k); edgeOf.set(e.b, k); } });
  const pairs = [];
  for (let i = 0; i < ends.length; i++) {
    for (let j = i + 1; j < ends.length; j++) {
      const a = g.nodes[ends[i]], b = g.nodes[ends[j]];
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      if (dist > tol) continue;
      const k = edgeOf.get(ends[i]);
      if (k === edgeOf.get(ends[j]) && g.edges[k].len < 4 * tol) continue;
      pairs.push({ i: ends[i], j: ends[j], dist });
    }
  }
  pairs.sort((p, q) => p.dist - q.dist);
  const used = new Set();
  let closed = 0;
  for (const p of pairs) {
    if (used.has(p.i) || used.has(p.j)) continue;
    used.add(p.i); used.add(p.j);
    const a = g.nodes[p.i], b = g.nodes[p.j];
    const pts = [[a.x, a.y], [b.x, b.y]];
    g.edges.push({ a: p.i, b: p.j, pts, len: polyLength(pts), kind: 'line', gap: true });
    closed++;
  }
  if (closed) mergeDegree2(g);
  return closed;
}

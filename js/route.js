// Route planning: one continuous rope path that covers every edge of the graph,
// starting at node s, ending wherever is cheapest, retracing as little as possible.
//
// Theory: a single trail covering all edges exists when exactly the start and
// end node have odd degree. Retracing a path between two nodes flips their
// parity, so we pick a minimum-cost pairing of the "wrong-parity" nodes
// (odd nodes, with the start's parity flipped). The set always has an odd
// size; one node stays unpaired and becomes the end of the rope.

/** Dijkstra from src. Returns { dist: Float64Array, prevEdge: Int32Array }. */
function dijkstra(g, adj, src) {
  const n = g.nodes.length;
  const dist = new Float64Array(n).fill(Infinity);
  const prevEdge = new Int32Array(n).fill(-1);
  dist[src] = 0;
  const heap = [[0, src]];
  const push = item => {
    heap.push(item);
    let i = heap.length - 1;
    while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; }
  };
  const pop = () => {
    const top = heap[0], last = heap.pop();
    if (heap.length) {
      heap[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1; let m = i;
        if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
        if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
        if (m === i) break;
        [heap[m], heap[i]] = [heap[i], heap[m]]; i = m;
      }
    }
    return top;
  };
  while (heap.length) {
    const [d, v] = pop();
    if (d > dist[v]) continue;
    for (const { k, to } of adj[v]) {
      const nd = d + g.edges[k].len;
      if (nd < dist[to]) { dist[to] = nd; prevEdge[to] = k; push([nd, to]); }
    }
  }
  return { dist, prevEdge };
}

function adjacency(g) {
  const adj = g.nodes.map(() => []);
  g.edges.forEach((e, k) => {
    adj[e.a].push({ k, to: e.b });
    if (e.a !== e.b) adj[e.b].push({ k, to: e.a });
  });
  return adj;
}

function wrongParity(g, s) {
  const deg = new Array(g.nodes.length).fill(0);
  for (const e of g.edges) { deg[e.a]++; deg[e.b]++; }
  const set = new Set();
  deg.forEach((d, v) => { if (d % 2) set.add(v); });
  if (set.has(s)) set.delete(s); else set.add(s);
  return [...set];
}

/** Minimum-cost perfect matching on m items with cost(i,j). Exact for m <= 22, heuristic above. */
function minMatching(m, cost) {
  if (m === 0) return [];
  if (m <= 20) {
    const size = 1 << m, full = size - 1;
    const dp = new Float64Array(size).fill(Infinity);
    const ci = new Int8Array(size), cj = new Int8Array(size);
    dp[0] = 0;
    for (let mask = 0; mask < size; mask++) {
      const base = dp[mask];
      if (base === Infinity || mask === full) continue;
      let i = 0; while (mask & (1 << i)) i++;
      for (let j = i + 1; j < m; j++) {
        if (mask & (1 << j)) continue;
        const nm = mask | (1 << i) | (1 << j);
        const v = base + cost(i, j);
        if (v < dp[nm]) { dp[nm] = v; ci[nm] = i; cj[nm] = j; }
      }
    }
    const pairs = [];
    for (let mask = full; mask; ) {
      const i = ci[mask], j = cj[mask];
      pairs.push([i, j]);
      mask ^= (1 << i) | (1 << j);
    }
    return pairs;
  }
  // greedy + pairwise improvement
  const all = [];
  for (let i = 0; i < m; i++) for (let j = i + 1; j < m; j++) all.push([cost(i, j), i, j]);
  all.sort((a, b) => a[0] - b[0]);
  const used = new Uint8Array(m);
  const pairs = [];
  for (const [, i, j] of all) if (!used[i] && !used[j]) { used[i] = used[j] = 1; pairs.push([i, j]); }
  for (let iter = 0, improved = true; improved && iter < 200; iter++) {
    improved = false;
    for (let p = 0; p < pairs.length; p++) for (let q = p + 1; q < pairs.length; q++) {
      const [a, b] = pairs[p], [c, d] = pairs[q];
      const cur = cost(a, b) + cost(c, d);
      if (cost(a, c) + cost(b, d) < cur - 1e-9) { pairs[p] = [a, c]; pairs[q] = [b, d]; improved = true; }
      else if (cost(a, d) + cost(b, c) < cur - 1e-9) { pairs[p] = [a, d]; pairs[q] = [b, c]; improved = true; }
    }
  }
  return pairs;
}

function planDuplicates(g, s) {
  const adj = adjacency(g);
  const T = wrongParity(g, s); // odd length
  const sp = T.map(t => dijkstra(g, adj, t));
  const m = T.length + 1; // + dummy (pairing with dummy = that node is the rope's end)
  const cost = (i, j) => (i === m - 1 || j === m - 1 ? 0 : sp[i].dist[T[j]]);
  const pairs = minMatching(m, cost);
  let end = s, extra = 0;
  const dupEdges = [];
  for (const [i, j] of pairs) {
    if (j === m - 1) { end = T[i]; continue; }
    if (i === m - 1) { end = T[j]; continue; }
    extra += sp[i].dist[T[j]];
    // walk back from T[j] to T[i] along the shortest-path tree of T[i]
    let v = T[j];
    while (v !== T[i]) {
      const k = sp[i].prevEdge[v];
      if (k < 0) throw new Error('graph is not connected');
      dupEdges.push(k);
      const e = g.edges[k];
      v = e.a === v ? e.b : e.a;
    }
  }
  return { adj, end, extra, dupEdges };
}

/** Only the extra (retraced) length for a start node; used to compare start candidates. */
export function routeCost(g, s) {
  return planDuplicates(g, s).extra;
}

/**
 * Full route. Returns
 * { segments: [{ pts, kind: 'line'|'double'|'bridge', edge }], start, end, lengths: {...} }
 */
export function solveRoute(g, s) {
  const { end, dupEdges } = planDuplicates(g, s);
  // traversal copies: every edge once, plus the duplicates
  const copies = g.edges.map((e, k) => ({ k, a: e.a, b: e.b }));
  for (const k of dupEdges) copies.push({ k, a: g.edges[k].a, b: g.edges[k].b });
  const timesUsed = new Array(g.edges.length).fill(1);
  for (const k of dupEdges) timesUsed[k]++;

  const inc = g.nodes.map(() => []);
  copies.forEach((c, i) => { inc[c.a].push(i); if (c.a !== c.b) inc[c.b].push(i); });
  const used = new Uint8Array(copies.length);

  // direction of a copy when leaving node v (looks a few points along the polyline)
  const leaveDir = (ci, v) => {
    const e = g.edges[copies[ci].k];
    const pts = e.a === v ? e.pts : e.pts.slice().reverse();
    const q = pts[Math.min(6, pts.length - 1)];
    return norm(q[0] - pts[0][0], q[1] - pts[0][1]);
  };
  const arriveDir = (ci, v) => {
    const [dx, dy] = leaveDir(ci, v);
    return [-dx, -dy];
  };

  // Hierholzer, choosing the straightest unused continuation at each node
  const stack = [{ v: s, c: -1, dir: null }];
  const trail = [];
  while (stack.length) {
    const top = stack[stack.length - 1];
    let best = -1, bestScore = -Infinity;
    for (const ci of inc[top.v]) {
      if (used[ci]) continue;
      const d = leaveDir(ci, top.v);
      const score = top.dir ? d[0] * top.dir[0] + d[1] * top.dir[1] : 0;
      if (score > bestScore) { bestScore = score; best = ci; }
    }
    if (best === -1) { trail.push(stack.pop()); continue; }
    used[best] = 1;
    const c = copies[best];
    const to = c.a === top.v ? c.b : c.a;
    stack.push({ v: to, c: best, dir: arriveDir(best, to) });
  }
  trail.reverse();

  const segments = [];
  for (let i = 1; i < trail.length; i++) {
    const from = trail[i - 1].v;
    const { k } = copies[trail[i].c];
    const e = g.edges[k];
    const pts = e.a === from ? e.pts : e.pts.slice().reverse();
    const kind = e.kind === 'bridge' ? 'bridge' : timesUsed[k] > 1 ? 'double' : 'line';
    segments.push({ pts, kind, edge: k, rev: e.a !== from, times: timesUsed[k] });
  }

  const lengths = { total: 0, line: 0, double: 0, bridge: 0, drawing: 0 };
  for (const e of g.edges) if (e.kind !== 'bridge') lengths.drawing += e.len;
  for (const seg of segments) {
    const len = g.edges[seg.edge].len;
    lengths.total += len;
    lengths[seg.kind] += len;
  }
  lengths.retraced = lengths.total - g.edges.reduce((sum, e) => sum + e.len, 0);
  return { segments, start: s, end: trail.length ? trail[trail.length - 1].v : end, lengths };
}

function norm(x, y) {
  const l = Math.hypot(x, y) || 1;
  return [x / l, y / l];
}

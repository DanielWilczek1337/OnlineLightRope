// Image -> line graph -> rope route, with user exclusions and start options.
import { toBinary, skeletonize } from './imageproc.js';
import { buildGraph, prune, mergeDegree2, nearestEdgePoint, splitEdge, bridgeComponents, compact, degrees } from './graph.js';
import { solveRoute, routeCost } from './route.js';

/**
 * opts: {
 *   threshold, filled: 'outline'|'skip', spurPx (null = auto),
 *   excludePts: [{x,y}], startMode: 'lowest'|'cheapest'|'manual', startPt: {x,y}|null, bandPct
 * }
 */
export function analyse(imageData, opts) {
  const { width: w, height: h } = imageData;
  const bin = toBinary(imageData, opts.threshold);
  const { skel, strokeHalfWidth, filledCount } = skeletonize(bin, w, h, { filledToOutline: opts.filled !== 'skip' });

  const g = buildGraph(skel, w, h);
  const spur = opts.spurPx ?? Math.max(4, Math.round(strokeHalfWidth * 4));
  prune(g, spur, spur * 3);

  // full graph before exclusions (for display and click hit-testing)
  const fullGraph = compact(structuredClone(g));

  // user exclusions: remove the edge nearest to each stored point
  const tol = Math.max(6, strokeHalfWidth * 3);
  const excluded = [];
  for (const pt of opts.excludePts) {
    const hit = nearestEdgePoint(g, pt.x, pt.y);
    if (!hit || hit.dist > tol) continue;
    excluded.push(g.edges[hit.edge].pts);
    g.edges[hit.edge].removed = true;
    mergeDegree2(g);
  }

  const lineEdges = g.edges.filter(e => !e.removed);
  if (!lineEdges.length) return { w, h, bin, skel, fullGraph, excluded, empty: true, strokeHalfWidth, filledCount, spur };

  const bbox = bboxOf(lineEdges);
  const bridgeCount = bridgeComponents(g).length;

  // choose start
  let startInfo;
  if (opts.startMode === 'manual' && opts.startPt) {
    startInfo = { pick: nearestEdgePoint(g, opts.startPt.x, opts.startPt.y, e => e.kind !== 'bridge') };
  } else {
    startInfo = { pick: lowestPoint(g, bbox) };
  }
  let chosen = splitAt(g, startInfo.pick);
  let candidates = [];

  if (opts.startMode === 'cheapest') {
    // compare the lowest point against every graph node in the bottom band
    const bandY = bbox.maxY - (opts.bandPct / 100) * (bbox.maxY - bbox.minY);
    const d = degrees(g);
    const list = [{ node: chosen.s }];
    g.nodes.forEach((n, i) => { if (!n.removed && d[i] && n.y >= bandY && i !== chosen.s) list.push({ node: i }); });
    for (const c of list) {
      const gc = compactWithMap(g);
      c.cost = routeCost(gc.graph, gc.map.get(c.node));
      c.x = g.nodes[c.node].x; c.y = g.nodes[c.node].y;
    }
    list.sort((p, q) => p.cost - q.cost);
    candidates = list;
    chosen = { s: list[0].node };
  }

  const { graph, map } = compactWithMap(g);
  const s = map.get(chosen.s);
  const route = solveRoute(graph, s);
  return {
    w, h, bin, skel, fullGraph, graph, excluded, route, bbox, bridgeCount,
    strokeHalfWidth, filledCount, spur, candidates,
    start: graph.nodes[s], end: graph.nodes[route.end],
  };
}

function bboxOf(edges) {
  const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const e of edges) for (const [x, y] of e.pts) {
    if (x < b.minX) b.minX = x; if (x > b.maxX) b.maxX = x;
    if (y < b.minY) b.minY = y; if (y > b.maxY) b.maxY = y;
  }
  return b;
}

// lowest point of the drawing (largest y); ties go to the point closest to the horizontal centre
function lowestPoint(g, bbox) {
  const cx = (bbox.minX + bbox.maxX) / 2;
  let best = null;
  g.edges.forEach((e, k) => {
    if (e.removed || e.kind === 'bridge') return;
    e.pts.forEach(([x, y], idx) => {
      if (!best || y > best.y + 0.5 || (Math.abs(y - best.y) <= 0.5 && Math.abs(x - cx) < Math.abs(best.x - cx))) {
        best = { edge: k, idx, x, y };
      }
    });
  });
  return best;
}

function splitAt(g, pick) {
  const s = splitEdge(g, pick.edge, pick.idx);
  g.nodes[s].keep = true;
  return { s };
}

function compactWithMap(g) {
  const map = new Map();
  const nodes = [];
  g.nodes.forEach((n, i) => { if (!n.removed) { map.set(i, nodes.length); nodes.push({ x: n.x, y: n.y }); } });
  const edges = g.edges.filter(e => !e.removed).map(e => ({ ...e, a: map.get(e.a), b: map.get(e.b) }));
  return { graph: { nodes, edges }, map };
}

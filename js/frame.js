// Stage 3: printable frame parts from the stage-2 rope path.
//
// World coordinates (mm): X right, Y up (image y flipped), Z depth (front +).
// The frame lies in the picture plane (Z = 0). Every part is a set of
// overlapping closed shells (slicers merge them), built by sweeping 2D
// cross-sections along the path. Cross-section axes: σ = sideways in the
// picture plane (s = Z × tangent), ν = up axis (v, = Z for the main frame).
//
// Parts
//  - frame pieces: a rib beside the rope (rope stays visible front and back)
//    plus snap clips every few cm; links between separate drawing parts get a
//    closed channel (stays dark). Printed flat (Z up). Cut into bed-sized
//    pieces only at straight, isolated spots.
//  - ears: one per line end, holding the depth loop. Printed flat on their side.
//  - joint sleeves: U-channels sliding over the rib at every cut / ear joint.
//  - stand(s): base plate with a cradle at the lowest point (power inlet); wide
//    drawings get extra feet at other low valleys, each a separate small stand.
//
// Clipless (tape) mode: for lights with adhesive tape. The rib becomes a flat
// band centred under the light (tape width + 1 mm each side) whose front face
// is the gluing surface; no clips; sleeves are U-channels pushed on from the
// back and open to the front, so the tape runs over the joints undisturbed.
// With tapeFace 'side' the light is glued onto the side wall of a rib standing
// beside it (lit front and back). The rib goes on the inside of enclosed
// shapes (where both sides are enclosed: where there is more room; open lines:
// the concave side). Spots where the rib has no room, or must change sides
// (passing behind the light there), are returned as problems.

import { newMesh, append, sweep, box, cross, unit, sub, fitRatio, triangulate, area2, convexHull } from './mesh.js';

const K_BRIDGE = 2, K_BULB = 3;
const L_BACK = 2, L_LOOP = 3;

export function buildFrame(rope, o) {
  const ropeD = rope.ropeD, r = ropeD / 2, h = rope.h;
  const c = 0.25;                                 // clearance around the rope
  const w = Math.max(o.nozzle * o.wallLines, 2 * o.nozzle); // wall thickness
  const ri = r + c, ro = ri + w;
  const ribW = Math.max(2 * o.nozzle, o.ribW ?? Math.max(4, 3 * w)); // rib (backbone) width beside the rope
  // half depth of the rib: room for two stacked ropes only where the rope ever
  // stacks (retraced lines, depth loops); otherwise one rope plus the wall.
  // A larger ribDepth (mm, 0 = auto) makes it stiffer.
  // The clips always wrap the whole rope (or both stacked strands): their back
  // sits Hc behind the rope centre. The rib (backbone) is independent of that:
  // auto = as deep as the clips; shallower = a strip flush with the back
  // (wall / bed side); deeper = centred on the rope.
  const stacks = rope.layers.some(l => l !== 0);
  const Hc = stacks ? ropeD + c + w : ri + w;
  const web = Math.max(3 * o.nozzle, w);          // strut / chord thickness of the hollow (honeycomb) rib
  const ribMin = Math.max(4, 2 * web + 1);        // shallowest rib that still prints solidly
  const want = o.ribDepth || 0;
  const tape = !!o.tape;
  const sideMode = tape && o.tapeFace === 'side';
  const tapeHalf = (o.tapeW > 0 ? o.tapeW : ropeD) / 2 + 1; // band half width: light + 1 mm each side
  let ribLo = -Hc, ribHi = Hc;
  const crossT = Math.max(3, 2 * w); // bridge behind the light where the rib changes sides
  if (sideMode) {
    // the rib reaches far enough behind the light that a side-change bridge is
    // at least crossT thick (it carries the whole spine there)
    const D = Math.max(o.tapeW > 0 ? o.tapeW : ropeD, 2 * (r + c) + 2 * w, want);
    ribLo = Math.min(-D / 2, -(r + c) - crossT); ribHi = Math.max(D / 2, ribLo + D);
  }
  else if (tape) { ribHi = -r; ribLo = ribHi - Math.max(ribMin, want || 8); } // band behind the light, front face = glue face // band behind the light, front face = glue face
  else if (want >= 2 * Hc) { ribLo = -want / 2; ribHi = want / 2; }
  else if (want > 0) ribHi = ribLo + Math.max(ribMin, want);
  // sideways extent of the rib: beside the rope (clips) or centred under it (tape)
  const BS0 = sideMode ? -(r + ribW) : tape ? -tapeHalf : -(ri + ribW), BS1 = sideMode ? -r : tape ? tapeHalf : -ri;
  let ribS0 = BS0, ribS1 = BS1;   // current side (mirrored where the rib runs on the other side of the light)
  const setSide = sg => { ribS0 = sg > 0 ? BS0 : -BS1; ribS1 = sg > 0 ? BS1 : -BS0; };
  const mirror = prof => prof.map(([x, y]) => [-x, y]).reverse();
  const H2 = (ribHi - ribLo) / 2, ribMid = (ribLo + ribHi) / 2;
  const cell = (H2 - web) / Math.sqrt(3);         // hexagon side: two rows of hexagons over the rib depth
  const a = Math.max(0.3, Math.min(0.98, o.snapPct / 100)) * r; // half slot opening
  const clipLen = Math.max(6, 4 * w);
  const sleeveLen = 40, sleeveW = Math.max(1.6, 2 * w), cs = 0.25;
  const neckLen = sleeveLen / 2 + 8;
  const bed = o.bed;

  const N = rope.xs.length;
  const P = i => [rope.xs[i], -rope.ys[i], rope.zs[i]];   // rope point (world)
  const Pxy = i => [rope.xs[i], -rope.ys[i], 0];          // projected onto the picture plane

  // ---- profiles ----
  const ribProfile = [[ribS0, ribLo], [ribS1, ribLo], [ribS1, ribHi], [ribS0, ribHi]];
  const ribTop = ribHi < Hc - 0.05 ? ribHi : null; // shallow strip: clip backs are rounded down onto it
  const clipSingle = clipProfile(ri, w, 0, 0, a, -ribLo, -(ri + ribW), ribTop);
  const clipStacked = clipProfile(ri, w, h, 0, a, -ribLo, -(ri + ribW), ribTop);
  // Joint sleeves are snap-on U-channels: the flanges reach just past the rib's
  // open edge and end in a 0.4 mm bead (45° lead-in to spread them as the sleeve
  // goes on, 45° catch behind the rib's edge). A flange whose bead would touch
  // the light stays short, without a bead (glue it there).
  const snap = (() => {
    const e = 0.4, tipLen = 0.6, t = sleeveW;
    // local coordinates: x towards the open side; rib x in [X0, X1], y in [Y0, Y1]
    const snapU = (X0, X1, Y0, Y1, clear) => {
      const Xb = X0 - cs - t, xr = X1 + cs, xt = xr + 2 * e + tipLen, yb = Y0 - cs, yt = Y1 + cs, short = X1 - 0.5;
      const okB = [xr, xr + e, xr + 2 * e, xt].every(x => clear(x, yb)) && clear(xr + e, yb + e);
      const okT = [xr, xr + e, xr + 2 * e, xt].every(x => clear(x, yt)) && clear(xr + e, yt - e);
      const bottom = okB ? [[Xb, yb - t], [xt, yb - t], [xt, yb], [xr + 2 * e, yb], [xr + e, yb + e], [xr, yb]] : [[Xb, yb - t], [short, yb - t], [short, yb]];
      const top = okT ? [[xr, yt], [xr + e, yt - e], [xr + 2 * e, yt], [xt, yt], [xt, yt + t], [Xb, yt + t]] : [[short, yt], [short, yt + t], [Xb, yt + t]];
      return { prof: [...bottom, [X0 - cs, yb], [X0 - cs, yt], ...top], beads: okB + okT };
    };
    if (tape && !sideMode) {
      // front glue face: opens to the front (x = ν, y = σ); beads sit beside the tape
      const u = snapU(ribLo, ribHi, ribS0, ribS1, (x, y) => Math.abs(y) > tapeHalf - 1 + 0.05);
      return { prof: u.prof.map(([x, y]) => [y, x]).reverse(), beads: u.beads };
    }
    // beside the light: opens towards it (x = σ, y = ν); keep the beads off the rope
    const rc = sideMode ? r : ri;
    return snapU(BS0, BS1, ribLo, ribHi, (x, y) => Math.hypot(x, y) >= rc);
  })();
  const sleeveProfile = snap.prof;
  const clipTop = tape ? ribHi : Math.max(...clipStacked.map(p => p[1]));
  const crossProfile = [[-(r + ribW), ribLo], [r + ribW, ribLo], [r + ribW, -(r + c)], [-(r + ribW), -(r + c)]]; // passes behind the light

  // ---- which rope points belong to what ----
  // depth loops -> ears; the last neckLen of the front strand before each loop is the ear's neck
  const role = new Array(N).fill('main');
  const loops = [];
  for (let i = 0; i < N; i++) {
    if (rope.layers[i] === L_LOOP) {
      let j = i; while (j + 1 < N && rope.layers[j + 1] === L_LOOP) j++;
      loops.push({ b0: i, b1: j });
      i = j;
    }
  }
  for (const lp of loops) {
    for (let i = lp.b0; i <= lp.b1; i++) role[i] = 'ear';
    let acc = 0, k = lp.b0 - 1;
    while (k > 0 && acc < neckLen && rope.layers[k] !== L_BACK && rope.layers[k] !== L_LOOP) {
      role[k] = 'neck'; acc += dist(Pxy(k), Pxy(k + 1)); k--;
    }
    lp.n0 = k + 1;
  }
  for (let i = 0; i < N; i++) if (role[i] === 'main' && rope.layers[i] === L_BACK) role[i] = 'skip';

  // main chains: runs of consecutive 'main' points
  const chains = [];
  for (let i = 0; i < N; i++) {
    if (role[i] !== 'main') continue;
    let j = i; while (j + 1 < N && role[j + 1] === 'main') j++;
    if (j > i) chains.push(makeChain(i, j));
    i = j;
  }
  function makeChain(i0, i1) {
    const idx = [], pts = [], cum = [0];
    for (let i = i0; i <= i1; i++) { idx.push(i); pts.push(Pxy(i)); }
    for (let k = 1; k < pts.length; k++) cum.push(cum[k - 1] + dist(pts[k], pts[k - 1]));
    return { idx, pts, cum, length: cum[cum.length - 1] };
  }

  // ---- splitting into bed-sized pieces ----
  const nodes = []; // { chain, k }
  chains.forEach((ch, ci) => ch.pts.forEach((_, k) => { ch.node = ch.node || []; ch.node[k] = nodes.length; nodes.push({ ci, k }); }));
  // Footprint beside the rope: the rib side (-σ) reaches ri + ribW, the open
  // side (+σ) reaches ro (clip lips). A joint sleeve adds cs + sleeveW on the rib side.
  const ext = sideMode ? { rib: r + ribW, open: r + 0.5, sleeve: r + ribW + cs + sleeveW } : tape ? { rib: tapeHalf, open: tapeHalf, sleeve: tapeHalf + cs + sleeveW } : { rib: ri + ribW, open: ro, sleeve: ri + ribW + cs + sleeveW };
  const near = spatialPairs(chains, nodes, ext.sleeve + ext.rib + 1.5,
    (ch, k) => chainFrame(ch, k).s);
  const ribSign = new Int8Array(nodes.length).fill(1); // +1: rib on -σ (left of travel), -1: on +σ
  const problems = [];
  if (sideMode) chooseSides();
  const links = [];
  const linkedNode = new Uint8Array(nodes.length);  // frame touches another part of the frame here
  const crowded = new Uint8Array(nodes.length);     // no room for a joint sleeve here
  for (const pr of near) {
    const eA = pr.sideA * ribSign[pr.p] < 0 ? ext.rib : ext.open, eB = pr.sideB * ribSign[pr.q] < 0 ? ext.rib : ext.open;
    if (pr.d < eA + eB + 1) { links.push([pr.p, pr.q]); linkedNode[pr.p] = 1; linkedNode[pr.q] = 1; }
    if (pr.d < (pr.sideA * ribSign[pr.p] < 0 || (tape && !sideMode) ? ext.sleeve : ext.open) + eB + 1) crowded[pr.p] = 1;
    if (pr.d < (pr.sideB * ribSign[pr.q] < 0 || (tape && !sideMode) ? ext.sleeve : ext.open) + eA + 1) crowded[pr.q] = 1;
  }

  // candidate cuts: straight, isolated, level, away from chain ends and links
  const candidates = [];
  chains.forEach((ch, ci) => {
    for (let k = 1; k < ch.pts.length - 1; k++) {
      const u = ch.cum[k];
      if (u < sleeveLen || ch.length - u < sleeveLen) continue;
      if (!cutOk(ch, k)) continue;
      candidates.push({ ci, k });
    }
  });
  function cutOk(ch, k) {
    const u = ch.cum[k], half = sleeveLen / 2 + 4;
    if (ch.switches && ch.switches.some(su => Math.abs(su - u) < half + 6)) return false;
    let lo = k, hi = k;
    while (lo > 0 && u - ch.cum[lo] < half) lo--;
    while (hi < ch.pts.length - 1 && ch.cum[hi] - u < half) hi++;
    for (let m = lo; m <= hi; m++) {
      if (crowded[ch.node[m]] || rope.kinds[ch.idx[m]] === K_BRIDGE) return false;
    }
    // the sleeve is pushed on sideways, so gentle curves are fine (bend radius >= ~40 mm)
    const A = ch.pts[lo], B = ch.pts[hi], d = unit(sub(B, A));
    const span = dist(A, B), maxDev = (span * span) / 320 + 0.3;
    for (let m = lo; m <= hi; m++) {
      const v = sub(ch.pts[m], A), along = v[0] * d[0] + v[1] * d[1];
      if (Math.hypot(v[0] - along * d[0], v[1] - along * d[1]) > maxDev) return false;
    }
    return true;
  }
  function levelOk(gi) {
    const z = Math.abs(rope.zs[gi]);
    return rope.layers[gi] === 0 ? z < 0.6 : Math.abs(z - h) < 0.6;
  }

  const margin = Math.max(-BS0, BS1, -ribS0, ribS1);
  const cuts = new Set(); // node id k: cut between node k and k+1 of the same chain
  const comps = () => components(nodes.length, chains, links, cuts);
  const ratioOf = members => fitRatio(members.map(n => chains[nodes[n].ci].pts[nodes[n].k]), margin, bed);
  const oversized = [];
  // Split oversized parts along straight lines: every rib crossing the line is
  // cut at the nearest straight, isolated spot. Try several angles/positions
  // and keep the line whose largest resulting part is smallest.
  const candByChain = chains.map(() => []);
  for (const cd of candidates) candByChain[cd.ci].push(cd.k);
  for (let guard = 0; guard < 60; guard++) {
    const groups = comps();
    const bad = groups.map(g => ({ g, ratio: ratioOf(g) })).filter(x => x.ratio > 1)
      .sort((p, q) => q.ratio - p.ratio).find(x => !oversized.includes(x.g[0]));
    if (!bad) break;
    const inGroup = new Uint8Array(nodes.length);
    for (const n of bad.g) inGroup[n] = 1;
    const pts = bad.g.map(n => chains[nodes[n].ci].pts[nodes[n].k]);
    let best = null;
    for (let deg = 0; deg < 180; deg += 10) {
      const d = [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)];
      const proj = p => p[0] * d[0] + p[1] * d[1];
      let lo = Infinity, hi = -Infinity;
      for (const p of pts) { const v = proj(p); lo = Math.min(lo, v); hi = Math.max(hi, v); }
      for (let f = 0.15; f <= 0.85 + 1e-9; f += 0.05) {
        const cLine = lo + (hi - lo) * f;
        const add = new Set();
        let ok = true;
        chains.forEach((ch, ci) => {
          if (!ok) return;
          for (let k = 0; k + 1 < ch.pts.length && ok; k++) {
            const na = ch.node[k], nb = ch.node[k + 1];
            if (!inGroup[na] || !inGroup[nb] || cuts.has(na)) continue;
            if ((proj(ch.pts[k]) - cLine) * (proj(ch.pts[k + 1]) - cLine) > 0) continue;
            // nearest cut candidate on this chain within 60 mm
            let bk = -1, bd = 150;
            for (const ck of candByChain[ci]) {
              const dd = Math.abs(ch.cum[ck] - ch.cum[k]);
              if (dd < bd && !tooClose(ch, ck)) { bd = dd; bk = ck; }
            }
            if (bk < 0) ok = false; else add.add(ch.node[bk]);
          }
        });
        if (!ok || !add.size) continue;
        for (const nid of add) cuts.add(nid);
        const sub = components(nodes.length, chains, links, cuts, bad.g);
        for (const nid of add) cuts.delete(nid);
        if (sub.length < 2) continue;
        const worst = Math.max(...sub.map(ratioOf));
        if (worst >= bad.ratio - 1e-3) continue;
        const score = worst + add.size * 0.01;
        if (!best || score < best.score) best = { score, add };
      }
    }
    if (!best) {
      // fallback: any single cut spot that splits off something useful
      for (const cd of candidates) {
        const nid = chains[cd.ci].node[cd.k];
        if (!inGroup[nid] || cuts.has(nid) || tooClose(chains[cd.ci], cd.k)) continue;
        cuts.add(nid);
        const sub = components(nodes.length, chains, links, cuts, bad.g);
        cuts.delete(nid);
        if (sub.length < 2) continue;
        const worst = Math.max(...sub.map(ratioOf));
        if (worst >= bad.ratio - 1e-3) continue;
        if (!best || worst < best.score) best = { score: worst, add: new Set([nid]) };
      }
    }
    if (!best) {
      // closed loops need two cuts at once
      const own = candidates.filter(cd => inGroup[chains[cd.ci].node[cd.k]] && !tooClose(chains[cd.ci], cd.k)).slice(0, 60);
      for (let i = 0; i < own.length; i++) for (let j = i + 1; j < own.length; j++) {
        const A = own[i], B = own[j];
        if (A.ci === B.ci && Math.abs(chains[A.ci].cum[A.k] - chains[B.ci].cum[B.k]) < sleeveLen + 10) continue;
        const add = new Set([chains[A.ci].node[A.k], chains[B.ci].node[B.k]]);
        for (const nid of add) cuts.add(nid);
        const sub = components(nodes.length, chains, links, cuts, bad.g);
        for (const nid of add) cuts.delete(nid);
        if (sub.length < 2) continue;
        const worst = Math.max(...sub.map(ratioOf));
        if (worst >= bad.ratio - 1e-3) continue;
        if (!best || worst < best.score) best = { score: worst, add };
      }
    }
    if (!best) { oversized.push(bad.g[0]); continue; }
    for (const nid of best.add) cuts.add(nid);
  }
  // a cut must be at least one sleeve length away from other cuts and chain ends
  function tooClose(ch, ck) {
    for (let k = 0; k < ch.pts.length; k++) {
      if (cuts.has(ch.node[k]) && Math.abs(ch.cum[k] - ch.cum[ck]) < sleeveLen + 10) return true;
    }
    return false;
  }
  const groups = comps();
  const pieceOf = new Int32Array(nodes.length);
  groups.forEach((g, gi) => g.forEach(n => { pieceOf[n] = gi; }));

  // ---- frame pieces ----
  const pieces = groups.map((g, gi) => ({ name: `frame-${String(gi + 1).padStart(2, '0')}`, kind: 'frame', mesh: newMesh(), down: [0, 0, -1], oversized: ratioOf(g) > 1 }));
  const sleeves = [];
  let clipCount = 0;

  chains.forEach((ch, ci) => {
    // split the chain at its cuts
    const segs = [];
    let start = 0;
    for (let k = 0; k < ch.pts.length - 1; k++) {
      if (cuts.has(ch.node[k])) { segs.push([start, k]); start = k; }
    }
    segs.push([start, ch.pts.length - 1]);
    const chainEndsAtEar = loops.some(lp => lp.n0 === ch.idx[ch.idx.length - 1] + 1);
    for (const [k0, k1] of segs) {
      const piece = pieces[pieceOf[ch.node[Math.min(k1, k0 + 1)]]];
      // runs of constant rib side; where the side changes, a short bridge passes behind the light
      const runs = [];
      let rs = k0;
      for (let k = k0; k < k1; k++) {
        if (ribSign[ch.node[k + 1]] !== ribSign[ch.node[k]]) {
          runs.push([rs, k + 1, ribSign[ch.node[k]]]);
          const u = ch.cum[k + 1], L = Math.max(ribW / 2 + 1.5, 6);
          const fr = [];
          for (let q = -4; q <= 4; q++) fr.push(frameAtArc(ch, u + (q / 4) * L));
          append(piece.mesh, sweep(fr, crossProfile));
          rs = k + 1;
        }
      }
      runs.push([rs, k1, ribSign[ch.node[k1]]]);
      if (!o.hexWeb) {
        for (const [a0, a1, sg] of runs) {
          if (a1 <= a0) continue;
          setSide(sg);
          const frames = [];
          for (let k = a0; k <= a1; k++) frames.push(chainFrame(ch, k));
          append(piece.mesh, sweep(frames, [[ribS0, ribLo], [ribS1, ribLo], [ribS1, ribHi], [ribS0, ribHi]]));
        }
        setSide(1);
        continue;
      }
      // hollow rib: solid where a sleeve sits (cuts, joint to an ear), short solid
      // stubs at plain ends, solid along links; honeycomb everywhere else
      const uA = ch.cum[k0], uB = ch.cum[k1], sleeveZone = sleeveLen / 2 + 3;
      const solidA = k0 > 0 ? sleeveZone : 6;
      const solidB = k1 < ch.pts.length - 1 ? sleeveZone : chainEndsAtEar ? sleeveZone : 6;
      const solid = [[uA, uA + solidA], [uB - solidB, uB]];
      for (let k = k0; k <= k1; k++) {
        if (rope.kinds[ch.idx[k]] !== K_BRIDGE) continue;
        let e = k; while (e < k1 && rope.kinds[ch.idx[e + 1]] === K_BRIDGE) e++;
        solid.push([ch.cum[k] - 3, ch.cum[e] + 3]);
        k = e;
      }
      for (const sw of ch.switches || []) solid.push([sw - 6, sw + 6]);
      for (const [a0, a1, sg] of runs) {
        if (a1 <= a0) continue;
        setSide(sg);
        hexRib(ch, ch.cum[a0], ch.cum[a1], solid, piece.mesh);
      }
      setSide(1);
    }
    // joint sleeves at cuts
    for (let k = 0; k < ch.pts.length; k++) {
      if (!cuts.has(ch.node[k])) continue;
      sleeves.push(sleeveAt(ch, ch.cum[k]));
    }
    // dark channel along links
    for (let k = 0; k < ch.pts.length && !tape; k++) {
      if (rope.kinds[ch.idx[k]] !== K_BRIDGE) continue;
      let e = k; while (e + 1 < ch.pts.length && rope.kinds[ch.idx[e + 1]] === K_BRIDGE) e++;
      const k0 = Math.max(0, k - 1), k1 = Math.min(ch.pts.length - 1, e + 1);
      const stacked = rope.layers[ch.idx[k]] === 1;
      const frames = [];
      for (let m = k0; m <= k1; m++) frames.push(chainFrame(ch, m));
      append(pieces[pieceOf[ch.node[k]]].mesh, sweep(frames, stacked ? clipStacked : clipSingle));
      k = e;
    }
    // clips
    const blocked = []; // arc ranges where no clip may go (sleeves)
    for (let k = 0; k < ch.pts.length; k++) if (cuts.has(ch.node[k])) blocked.push([ch.cum[k] - sleeveLen / 2 - 3, ch.cum[k] + sleeveLen / 2 + 3]);
    // chain ends next to an ear: the joint sleeve covers the end
    const endsAtEar = loops.some(lp => lp.n0 === ch.idx[ch.idx.length - 1] + 1);
    if (endsAtEar) blocked.push([ch.length - sleeveLen / 2 - 3, ch.length + 1]);
    for (let u = o.clipSpacing / 2; u < ch.length - 8 && !tape; u += o.clipSpacing) {
      let placed = false;
      for (let shift = 0; shift <= o.clipSpacing / 2 && !placed; shift += 2) {
        for (const sgn of shift ? [1, -1] : [1]) {
          const uu = u + sgn * shift;
          if (uu < 8 || uu > ch.length - 8) continue;
          if (blocked.some(([b0, b1]) => uu + clipLen / 2 > b0 && uu - clipLen / 2 < b1)) continue;
          const k = nearestK(ch, uu);
          const gi = ch.idx[k];
          if (rope.kinds[gi] === K_BRIDGE || !levelOk(gi)) continue;
          const stacked = rope.layers[gi] === 1;
          const prof = stacked ? clipStacked : clipProfile(ri, w, 0, rope.zs[gi], a, -ribLo, -(ri + ribW), ribTop);
          const frames = [];
          for (let t = -clipLen / 2; t <= clipLen / 2 + 1e-9; t += clipLen / 2) frames.push(frameAtArc(ch, uu + t));
          append(pieces[pieceOf[ch.node[k]]].mesh, sweep(frames, prof));
          clipCount++;
          placed = true; break;
        }
      }
    }
  });

  // ---- ears ----
  const ears = loops.map((lp, ei) => {
    const mesh = newMesh();
    const neck = [];
    for (let i = lp.n0; i < lp.b0; i++) neck.push(i);
    const first = neck.length ? neck[0] : lp.b0, lastNeck = neck.length ? neck[neck.length - 1] : lp.b0;
    const u = unit(sub(Pxy(Math.min(lastNeck + 1, N - 1)), Pxy(Math.max(first - 1, 0))));
    const sLine = unit(cross([0, 0, 1], u));
    const frames = [];
    for (const i of neck) frames.push(planeFrame(i));
    for (let i = lp.b0; i <= lp.b1; i++) {
      const t = unit(sub(P(Math.min(i + 1, N - 1)), P(Math.max(i - 1, 0))));
      const tt = unit(sub(t, scale(sLine, dot3(t, sLine))));
      frames.push({ o: P(i), s: sLine, v: unit(cross(tt, sLine)) });
    }
    append(mesh, sweep(frames, ribProfile));
    // clips along the loop
    const bulbFrames = frames.slice(neck.length);
    let acc = 0;
    for (let k = 1; k < bulbFrames.length; k++) {
      acc += dist(bulbFrames[k].o, bulbFrames[k - 1].o);
      if (!tape && acc >= o.clipSpacing / 2 && k > 1 && k < bulbFrames.length - 2) {
        append(mesh, sweep([bulbFrames[k - 1], bulbFrames[k], bulbFrames[k + 1]], clipSingle));
        clipCount++;
        acc = -o.clipSpacing / 2;
      }
    }
    // joint sleeve between the main frame and this ear
    const joint = jointAt(first);
    if (joint) sleeves.push(joint);
    return { name: `ear-${String(ei + 1).padStart(2, '0')}`, kind: 'ear', mesh, down: scale(sLine, -1) };
  });

  // ---- stand ----
  const stands = buildStands();

  sleeves.forEach((s, i) => { s.name = `sleeve-${String(i + 1).padStart(2, '0')}`; });
  const parts = [...pieces, ...ears, ...sleeves.filter(Boolean), ...stands];
  return {
    parts, problems,
    stats: {
      stands: stands.length,
      pieces: pieces.length, ears: ears.length, sleeves: sleeves.length, clips: clipCount,
      cuts: cuts.size, height: ribHi - ribLo, minDepth: ribMin, clipDepth: 2 * Hc, stacks, wall: w, ribW: tape && !sideMode ? 2 * tapeHalf : ribW, clipTop,
      snapBeads: snap.beads, tape, sideMode, links: rope.kinds.some(k => k === K_BRIDGE),
      switches: problems.filter(p => p.why === 'side').length, noRoom: problems.filter(p => p.why === 'room').length,
    },
  };

  // ---------- helpers using the closure ----------

  function planeFrame(i) {
    const t = unit(sub(Pxy(Math.min(i + 1, N - 1)), Pxy(Math.max(i - 1, 0))));
    return { o: Pxy(i), s: unit(cross([0, 0, 1], t)), v: [0, 0, 1] };
  }
  function chainFrame(ch, k) {
    const t = unit(sub(ch.pts[Math.min(k + 1, ch.pts.length - 1)], ch.pts[Math.max(k - 1, 0)]));
    return { o: ch.pts[k], s: unit(cross([0, 0, 1], t)), v: [0, 0, 1] };
  }
  /**
   * Rib between arc lengths uA..uB of a chain as a honeycomb web: solid top and
   * bottom chords plus flat-top hexagon struts in the (along-path, depth) plane,
   * cut through the rib's width. Printed upright (depth = Z), the hexagons'
   * slanted sides are 60° and their short tops bridge, so no supports are needed.
   * `solid` lists [u0, u1] stretches that stay solid. Overlapping bodies; the
   * slicer merges them.
   */
  function hexRib(ch, uA, uB, solid, mesh) {
    const band = (v0, v1) => [[ribS0, v0], [ribS1, v0], [ribS1, v1], [ribS0, v1]];
    // frames from u0 to u1 with the profile's centre moving from v0 to v1 in depth
    const along = (u0, u1, v0 = 0, v1 = 0) => {
      const n = Math.max(1, Math.ceil((u1 - u0) / 3));
      const fr = [];
      for (let j = 0; j <= n; j++) {
        const f = frameAtArc(ch, u0 + ((u1 - u0) * j) / n), dv = v0 + ((v1 - v0) * j) / n;
        fr.push({ o: [f.o[0] + f.v[0] * dv, f.o[1] + f.v[1] * dv, f.o[2] + f.v[2] * dv], s: f.s, v: f.v });
      }
      return fr;
    };
    // chords and solid stretches
    append(mesh, sweep(along(uA, uB), band(ribLo, ribLo + web)));
    append(mesh, sweep(along(uA, uB), band(ribHi - web, ribHi)));
    for (const [s0, s1] of solid) {
      const a0 = Math.max(uA, s0), a1 = Math.min(uB, s1);
      if (a1 - a0 <= 0.5) continue;
      let m = sweep(along(a0, a1), band(ribLo, ribHi));
      if (signedVolume(m) <= 0) m = sweep(along(Math.max(uA, a0 - cell), Math.min(uB, a1 + cell)), band(ribLo, ribHi)); // on a cusp: widen
      if (signedVolume(m) > 0) append(mesh, m);
    }
    // flat-top hexagons with side `cell`, two rows over the inner height
    const vIn = H2 - web;
    const lo = uA, hi = uB;
    // too short, or the rib too shallow for a web: solid
    if (hi - lo < 2 * cell || vIn < 1.5 * web) { append(mesh, sweep(along(uA, uB), band(ribLo, ribHi))); return; }
    const edges = new Map();
    const hx = 1.5 * cell, hy = Math.sqrt(3) * cell;
    for (let i = -1; i * hx <= hi - lo + cell; i++) {
      for (let j = -2; j <= 2; j++) {
        const cu = lo + i * hx, cv = ribMid + (j + (i & 1 ? 0.5 : 0)) * hy;
        for (let k = 0; k < 6; k++) {
          const a0 = (k * Math.PI) / 3, a1 = ((k + 1) * Math.PI) / 3;
          const p = [cu + cell * Math.cos(a0), cv + cell * Math.sin(a0)], q = [cu + cell * Math.cos(a1), cv + cell * Math.sin(a1)];
          const key = [p, q].map(v => v.map(x => Math.round(x * 100)).join(',')).sort().join('|');
          edges.set(key, p[0] <= q[0] ? [p, q] : [q, p]);
        }
      }
    }
    // Each strut is a rectangle ending exactly at the hexagon corners; each corner
    // gets a small flat-top hexagon whose sides line up with the strut sides, so
    // three struts and their node join into a clean Y with nothing sticking out.
    // Everything is clipped to this piece (uA..uB) and to the rib depth.
    const nodes = new Map();
    const folded = []; // u ranges where the path bends so sharply that the rib folds over: kept solid
    for (const [p, q] of edges.values()) {
      const c = clipSeg(p, q, lo, hi, ribMid - vIn, ribMid + vIn);
      if (!c) continue;
      const [[u0, v0], [u1, v1]] = c;
      const L = Math.hypot(u1 - u0, v1 - v0);
      if (L < 0.3) continue;
      const nu = (-(v1 - v0) / L) * (web / 2), nv = ((u1 - u0) / L) * (web / 2);
      addPrism([[u0 - nu, v0 - nv], [u1 - nu, v1 - nv], [u1 + nu, v1 + nv], [u0 + nu, v0 + nv]]);
      for (const [u, v] of [p, q]) {
        if (u < lo - web || u > hi + web || Math.abs(v - ribMid) > vIn + 1e-6) continue;
        nodes.set(Math.round(u * 100) + "," + Math.round(v * 100), [u, v]);
      }
    }
    const R = web / Math.sqrt(3); // circumradius of a hexagon with inradius web/2
    for (const [u, v] of nodes.values()) {
      const hex = [];
      for (let k = 0; k < 6; k++) hex.push([u + R * Math.cos((k * Math.PI) / 3), v + R * Math.sin((k * Math.PI) / 3)]);
      addPrism(hex);
    }
    for (const [a0, a1] of folded) {
      const fill = sweep(along(Math.max(uA, a0 - cell), Math.min(uB, a1 + cell)), band(ribLo, ribHi));
      if (signedVolume(fill) > 0) append(mesh, fill);
    }

    // 2D polygon in (u along the path, v depth), counter-clockwise, extruded
    // through the rib width; clipped to the piece and the rib depth first
    function addPrism(poly) {
      poly = clipPoly(poly, uA, uB, ribLo, ribHi);
      if (poly.length < 3 || Math.abs(area2(poly)) < 1e-3) return;
      if (area2(poly) < 0) poly.reverse();
      const n = poly.length, m = { pos: [], idx: [] };
      for (const sg of [ribS0, ribS1]) {
        for (const [u, v] of poly) {
          const f = frameAtArc(ch, u);
          m.pos.push(f.o[0] + f.s[0] * sg + f.v[0] * v, f.o[1] + f.s[1] * sg + f.v[1] * v, f.o[2] + f.s[2] * sg + f.v[2] * v);
        }
      }
      for (const [x, y, z] of triangulate(poly)) m.idx.push(x, y, z, n + x, n + z, n + y);
      for (let k = 0; k < n; k++) { const p0 = k, p1 = (k + 1) % n; m.idx.push(p0, n + p1, p1, p0, n + p0, n + p1); }
      if (signedVolume(m) <= 0) { // inside-out: the rib folds over at a cusp here
        const us = poly.map(q => q[0]);
        folded.push([Math.min(...us), Math.max(...us)]);
        return;
      }
      append(mesh, m);
    }
  }

  function frameAtArc(ch, u) {
    u = Math.max(0, Math.min(ch.length, u));
    let k = 1; while (k < ch.pts.length - 1 && ch.cum[k] < u) k++;
    const f = (u - ch.cum[k - 1]) / (ch.cum[k] - ch.cum[k - 1] || 1);
    const p = ch.pts[k - 1].map((v, d) => v + (ch.pts[k][d] - v) * f);
    const t = unit(sub(ch.pts[k], ch.pts[k - 1]));
    return { o: p, s: unit(cross([0, 0, 1], t)), v: [0, 0, 1] };
  }
  function nearestK(ch, u) {
    let k = 0; while (k < ch.pts.length - 1 && ch.cum[k] < u) k++;
    return k;
  }
  function sleeveAt(ch, u) {
    // standing on its end, a sleeve on a curve leans by the curve's turn: keep
    // that under ~42° (no supports) by shortening it on tight curves
    const turn = L => { const a = frameAtArc(ch, u - L / 2).s, b = frameAtArc(ch, u + L / 2).s; return Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1]))); };
    let len = sleeveLen;
    if (!(tape && !sideMode)) while (len > 20 && turn(len) > (42 * Math.PI) / 180) len -= 2;
    const frames = [];
    for (let t = -len / 2; t <= len / 2 + 1e-9; t += len / 8) frames.push(frameAtArc(ch, u + t));
    const sg = ch.node ? ribSign[ch.node[nearestK(ch, u)]] : 1;
    const mesh = sweep(frames, sg > 0 ? sleeveProfile : mirror(sleeveProfile));
    // front-glue sleeves lie on their flat back; the others stand on their end
    // face (always flat), so the cross-section with its beads needs no support
    const t0 = cross(frames[0].s, [0, 0, 1]);
    return { kind: 'sleeve', mesh, down: tape && !sideMode ? [0, 0, -1] : scale(t0, -1) };
  }

  // Which side of the light each rib point goes (side-glued tape mode).
  function chooseSides() {
    // enclosed areas: rasterise the path on a 2 mm grid, flood the outside from the border
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    chains.forEach(ch => ch.pts.forEach(p => { x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]); }));
    const g = 2, pad = 30;
    x0 -= pad; y0 -= pad; x1 += pad; y1 += pad;
    const W = Math.ceil((x1 - x0) / g) + 1, H = Math.ceil((y1 - y0) / g) + 1;
    const block = new Uint8Array(W * H), outside = new Uint8Array(W * H);
    const cell = (x, y) => [Math.round((x - x0) / g), Math.round((y - y0) / g)];
    chains.forEach(ch => {
      for (let k = 1; k < ch.pts.length; k++) {
        const A = ch.pts[k - 1], B = ch.pts[k], n = Math.max(1, Math.ceil(dist(A, B) / (g / 2)));
        for (let j = 0; j <= n; j++) {
          const [cx, cy] = cell(A[0] + ((B[0] - A[0]) * j) / n, A[1] + ((B[1] - A[1]) * j) / n);
          for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
            const X = cx + dx, Y = cy + dy;
            if (X >= 0 && Y >= 0 && X < W && Y < H) block[Y * W + X] = 1;
          }
        }
      }
    });
    const stack = [];
    for (let X = 0; X < W; X++) { stack.push(X, (H - 1) * W + X); }
    for (let Y = 0; Y < H; Y++) { stack.push(Y * W, Y * W + W - 1); }
    while (stack.length) {
      const i = stack.pop();
      if (outside[i] || block[i]) continue;
      outside[i] = 1;
      const X = i % W, Y = (i / W) | 0;
      if (X > 0) stack.push(i - 1); if (X < W - 1) stack.push(i + 1);
      if (Y > 0) stack.push(i - W); if (Y < H - 1) stack.push(i + W);
    }
    const inside = (x, y) => {
      const [X, Y] = cell(x, y);
      if (X < 0 || Y < 0 || X >= W || Y >= H) return false;
      return !outside[Y * W + X] && !block[Y * W + X];
    };
    // room on each side from the neighbour pairs
    const roomM = new Float64Array(nodes.length).fill(Infinity), roomP = new Float64Array(nodes.length).fill(Infinity);
    for (const pr of near) {
      if (pr.sideA < 0) roomM[pr.p] = Math.min(roomM[pr.p], pr.d); else roomP[pr.p] = Math.min(roomP[pr.p], pr.d);
      if (pr.sideB < 0) roomM[pr.q] = Math.min(roomM[pr.q], pr.d); else roomP[pr.q] = Math.min(roomP[pr.q], pr.d);
    }
    const d0 = r + ribW / 2 + 1, minRun = 40;
    let cx = 0, cy = 0, cnt = 0;
    chains.forEach(ch => ch.pts.forEach(p => { cx += p[0]; cy += p[1]; cnt++; }));
    cx /= cnt || 1; cy /= cnt || 1;
    chains.forEach(ch => {
      const n = ch.pts.length, v = new Int8Array(n), open = new Uint8Array(n);
      for (let k = 0; k < n; k++) {
        const p = ch.pts[k], sv = chainFrame(ch, k).s, id = ch.node[k];
        const inM = inside(p[0] - sv[0] * d0, p[1] - sv[1] * d0), inP = inside(p[0] + sv[0] * d0, p[1] + sv[1] * d0);
        if (inM !== inP) v[k] = inM ? 1 : -1;
        else if (inM && (roomM[id] !== Infinity || roomP[id] !== Infinity)) v[k] = roomM[id] >= roomP[id] ? 1 : -1;
        else open[k] = 1;
      }
      // open stretches (nothing enclosed on either side, e.g. waves): one side for
      // the whole stretch, the one facing the rest of the drawing
      for (let k = 0; k < n; k++) {
        if (!open[k]) continue;
        let e = k, vote = 0;
        while (e < n && open[e]) {
          const sv = chainFrame(ch, e).s;
          vote += (cx - ch.pts[e][0]) * sv[0] + (cy - ch.pts[e][1]) * sv[1];
          e++;
        }
        for (let m = k; m < e; m++) v[m] = vote > 0 ? -1 : 1; // centre on +σ: rib on +σ
        k = e - 1;
      }
      // undecided points take the nearest decided side
      let last = 0;
      for (let k = 0; k < n; k++) { if (v[k]) last = v[k]; else if (last) v[k] = last; }
      last = 0;
      for (let k = n - 1; k >= 0; k--) { if (v[k]) last = v[k]; else if (last) v[k] = last; }
      for (let k = 0; k < n; k++) if (!v[k]) v[k] = 1;
      // no flickering: runs shorter than minRun take their neighbours' side
      for (let guard = 0; guard < 200; guard++) {
        const runs = [];
        let st = 0;
        for (let k = 1; k <= n; k++) if (k === n || v[k] !== v[st]) { runs.push({ a: st, b: k - 1, len: ch.cum[k - 1] - ch.cum[st] }); st = k; }
        if (runs.length < 2) break;
        let worst = null;
        runs.forEach((rn, i) => { if (rn.len < minRun && (!worst || rn.len < worst.rn.len)) worst = { rn, i }; });
        if (!worst) break;
        for (let k = worst.rn.a; k <= worst.rn.b; k++) v[k] = -v[k];
      }
      // no side changes (they leave a dark spot and a weak bridge): the whole
      // line keeps one side, the one where the rib lacks room over the shortest
      // length; being on the inside of a shape only breaks ties
      if (!o.allowSideChange) {
        const need = r + ribW + r + 0.3, cost = { 1: 0, [-1]: 0 };
        for (let k = 0; k < n; k++) {
          const id = ch.node[k], seg = k ? ch.cum[k] - ch.cum[k - 1] : 0;
          for (const sg of [1, -1]) cost[sg] += seg * (((sg > 0 ? roomM[id] : roomP[id]) < need ? 20 : 0) + (v[k] !== sg ? 1 : 0));
        }
        v.fill(cost[1] <= cost[-1] ? 1 : -1);
      }
      ch.switches = [];
      for (let k = 0; k < n; k++) {
        ribSign[ch.node[k]] = v[k];
        if (k > 0 && v[k] !== v[k - 1]) {
          ch.switches.push(ch.cum[k]);
          addProblem(ch.pts[k], 'side');
        }
      }
    });
    // no room: another line (or its light) is closer on the rib side than the rib needs
    for (const pr of near) {
      const need = r + ribW + r + 0.3;
      if (pr.d >= need) continue;
      if (pr.sideA * ribSign[pr.p] < 0) addProblem(chains[nodes[pr.p].ci].pts[nodes[pr.p].k], 'room');
      if (pr.sideB * ribSign[pr.q] < 0) addProblem(chains[nodes[pr.q].ci].pts[nodes[pr.q].k], 'room');
    }
  }
  function addProblem(p, why) {
    if (problems.some(q => q.why === why && Math.hypot(q.x - p[0], q.y - p[1]) < 15)) return;
    problems.push({ x: p[0], y: p[1], why });
  }
  // sleeve around global rope index gi, built from the projected path around it
  function jointAt(gi) {
    const pts = [];
    let i0 = gi, acc = 0;
    while (i0 > 0 && acc < sleeveLen / 2 + 2 && role[i0 - 1] !== 'skip' && rope.layers[i0 - 1] !== L_LOOP) { acc += dist(Pxy(i0), Pxy(i0 - 1)); i0--; }
    let i1 = gi; acc = 0;
    while (i1 < N - 1 && acc < sleeveLen / 2 + 2 && rope.layers[i1 + 1] !== L_LOOP) { acc += dist(Pxy(i1), Pxy(i1 + 1)); i1++; }
    for (let i = i0; i <= i1; i++) pts.push(Pxy(i));
    if (pts.length < 3) return null;
    const ch = makeChainFromPts(pts);
    const uJ = ch.cum[gi - i0];
    return sleeveAt(ch, Math.max(sleeveLen / 2, Math.min(ch.length - sleeveLen / 2, uJ)));
  }
  function makeChainFromPts(pts) {
    const cum = [0];
    for (let k = 1; k < pts.length; k++) cum.push(cum[k - 1] + dist(pts[k], pts[k - 1]));
    return { pts, cum, length: cum[cum.length - 1] };
  }

  // Stand feet: the lowest point always gets one; wide drawings get more at
  // other low valleys (e.g. wave bottoms) that are spread out, close to the
  // lowest level and have nothing below them. Each foot is its own small stand
  // (cradle on a pedestal on a base plate); all plates share one floor level.
  function buildStands() {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    chains.forEach(ch => ch.pts.forEach(p => { minX = Math.min(minX, p[0]); maxX = Math.max(maxX, p[0]); minY = Math.min(minY, p[1]); maxY = Math.max(maxY, p[1]); }));
    if (minX === Infinity) return [];
    const width = maxX - minX, height = maxY - minY, L = 40, wall = 3, wallH = 15, base = 3, plateT = 4;
    const reach = Math.max(-BS0, BS1, tape ? 0 : ro);
    const zin = Math.max(-ribLo, ribHi, clipTop) + 0.4;
    // candidate valleys: lowest point within ±25 mm of path, nothing else below it
    const cand = [];
    chains.forEach(ch => ch.pts.forEach((p, k) => {
      for (let m = k - 1; m >= 0 && ch.cum[k] - ch.cum[m] < 25; m--) if (ch.pts[m][1] < p[1]) return;
      for (let m = k + 1; m < ch.pts.length && ch.cum[m] - ch.cum[k] < 25; m++) if (ch.pts[m][1] <= p[1]) return;
      const near = (c2, m) => c2 === ch && Math.abs(c2.cum[m] - ch.cum[k]) < 40;
      for (const c2 of chains) for (let m = 0; m < c2.pts.length; m++) {
        const q = c2.pts[m];
        if (!near(c2, m) && Math.abs(q[0] - p[0]) < L / 2 + wall + reach + 3 && q[1] < p[1] + reach + 1) return;
      }
      const fr = chainFrame(ch, k);
      cand.push({ p, bottom: p[1] - reach * Math.abs(fr.s[1]) - 0.3 });
    }));
    if (!cand.length) { // fallback: the very lowest point
      let low = null;
      chains.forEach(ch => ch.pts.forEach((p, k) => { if (!low || p[1] < low.p[1]) low = { p, ch, k }; }));
      cand.push({ p: low.p, bottom: low.p[1] - reach * Math.abs(chainFrame(low.ch, low.k).s[1]) - 0.3 });
    }
    cand.sort((x, y) => x.bottom - y.bottom);
    const floorY = cand[0].bottom;
    const maxLift = clamp(0.1 * height, 30, 60), gap = Math.max(90, 0.2 * width);
    const feet = [cand[0]];
    for (const c2 of cand) {
      if (feet.length >= 5 || c2.bottom - floorY > maxLift) continue;
      if (feet.every(f => Math.abs(f.p[0] - c2.p[0]) >= gap)) feet.push(c2);
    }
    feet.sort((x, y) => x.p[0] - y.p[0]);
    const one = feet.length === 1;
    const plateD = clamp(0.3 * height, 100, Math.min(bed[0], bed[1]) - 10);
    let minGap = Infinity;
    for (let i = 1; i < feet.length; i++) minGap = Math.min(minGap, feet[i].p[0] - feet[i - 1].p[0]);
    const plateW = one ? clamp(0.5 * width, 100, Math.max(bed[0], bed[1]) - 10) : clamp(0.8 * minGap, 60, 120);
    const ground = floorY - base;
    return feet.map((ft, i) => {
      const x = ft.p[0], bottom = ft.bottom, m = newMesh();
      append(m, box([x - L / 2, bottom - base, -zin - wall], [x + L / 2, bottom, zin + wall]));        // cradle floor
      append(m, box([x - L / 2, bottom, zin], [x + L / 2, bottom + wallH, zin + wall]));               // front cheek
      append(m, box([x - L / 2, bottom, -zin - wall], [x + L / 2, bottom + wallH, -zin]));             // back cheek
      if (bottom - base > ground + 0.01) append(m, box([x - L / 2, ground, -zin - wall], [x + L / 2, bottom - base, zin + wall])); // pedestal up to a higher valley
      append(m, box([x - plateW / 2, ground - plateT, -plateD / 2], [x + plateW / 2, ground, plateD / 2])); // base plate
      return { name: one ? 'stand' : `stand-${String(i + 1).padStart(2, '0')}`, kind: 'stand', mesh: m, down: [0, -1, 0] };
    });
  }
}

// ---------- cross-section: snap clip ----------

/**
 * C-shaped clip around one rope (e = 0) or two ropes stacked along ν (e = rope
 * radius), centred at ν = cz, opening towards +σ with a 45° lead-in. The
 * cavity has a pointed (teardrop) roof and the lip undersides are 45°, so it
 * prints without supports with ν up. Bottom flush with the rib (ν = -H2),
 * back merged into the rib (σ = sL).
 */
function clipProfile(ri, w, e, cz, a, H2, sL, ribTop = null) {
  const ro = ri + w, top = cz + e, bot = cz - e;
  const cav = [];
  const put = p => { const q = cav[cav.length - 1]; if (!q || Math.hypot(p[0] - q[0], p[1] - q[1]) > 1e-6) cav.push(p); };
  const arc = (cy, a0, a1, steps) => { for (let j = 0; j <= steps; j++) { const t = a0 + ((a1 - a0) * j) / steps; put([ri * Math.cos(t), cy + ri * Math.sin(t)]); } };
  put([ri, cz]);
  put([ri, top]);
  arc(top, 0, Math.PI / 4, 4);
  put([0, top + ri * Math.SQRT2]);
  arc(top, (3 * Math.PI) / 4, Math.PI, 4);
  put([-ri, bot]);
  arc(bot, Math.PI, 2 * Math.PI, 16);
  put([ri, bot]);
  if (Math.hypot(cav[cav.length - 1][0] - cav[0][0], cav[cav.length - 1][1] - cav[0][1]) < 1e-6) cav.pop();
  // clockwise, starting at (ri, cz)
  const cw = [cav[0], ...cav.slice(1).reverse()];
  const n = cw.length;
  const crossAt = (from, level, wantRight) => {
    for (let j = from; j < from + n; j++) {
      const p = cw[j % n], q = cw[(j + 1) % n];
      if ((p[1] - level) * (q[1] - level) <= 0 && p[1] !== q[1]) {
        const f = (level - p[1]) / (q[1] - p[1]);
        const x = p[0] + (q[0] - p[0]) * f;
        if (!wantRight || x > 0) return { j, pt: [x, level] };
      }
    }
    return null;
  };
  const B = crossAt(0, cz - a, true);
  const T = crossAt(B.j + 1, cz + a, true);
  const inner = [B.pt];
  for (let j = B.j + 1; j <= (T.j < B.j ? T.j + n : T.j); j++) inner.push(cw[j % n]);
  inner.push(T.pt);

  const vTo = cz + a + (ro - T.pt[0]);
  let vBo = cz - a - (ro - B.pt[0]);
  vBo = Math.max(vBo, -H2 + w);
  // flat top just above the cavity's pointed roof and the upper lip
  const vTop = Math.max(vTo + w, top + ri * Math.SQRT2 + w);
  if (ribTop === null) return [[ro, vTo], [ro, vTop], [sL, vTop], [sL, -H2], [ro, -H2], [ro, vBo], ...inner];

  // Over a shallow rib the back is not a square block: the outside follows the
  // rope with an even wall (a teardrop, so it still prints without supports)
  // and slopes straight down onto the rib's top edge. Convex hull of those
  // outer points, walked from the top of the lip round to the bed.
  const pts = [[ro, vTo + w], [sL, ribTop], [sL, -H2], [ro, -H2], [0, top + ro * Math.SQRT2]];
  for (let k = 0; k <= 24; k++) {
    const t = (k / 24) * 2 * Math.PI, x = ro * Math.cos(t);
    const yt = top + ro * Math.sin(t), yb = bot + ro * Math.sin(t);
    if (x <= 1e-9 || yt >= vTo + w) { if (t <= Math.PI / 4 + 1e-9 || t >= (3 * Math.PI) / 4 - 1e-9) pts.push([x, yt]); }
    if (x <= 1e-9) pts.push([x, yb]);
  }
  const hull = convexHull(pts);
  const at = q => hull.findIndex(p => Math.abs(p[0] - q[0]) < 1e-9 && Math.abs(p[1] - q[1]) < 1e-9);
  const i0 = at([ro, vTo + w]), i1 = at([sL, -H2]);
  if (i0 < 0 || i1 < 0) return [[ro, vTo], [ro, vTop], [sL, vTop], [sL, -H2], [ro, -H2], [ro, vBo], ...inner];
  const chain = [];
  for (let k = i0; ; k = (k + 1) % hull.length) { chain.push(hull[k]); if (k === i1) break; }
  return [[ro, vTo], ...chain, [ro, -H2], [ro, vBo], ...inner];
}

// ---------- graph helpers ----------

/**
 * Pairs of path points closer than d that are not just neighbours along the
 * same rib. sideA: on which side of A (sign along A's lateral axis s) B lies.
 */
function spatialPairs(chains, nodes, d, lateral) {
  const S = nodes.map(nd => lateral(chains[nd.ci], nd.k));
  const raw = spatialLinks(chains, nodes, d);
  return raw.map(([p, q]) => {
    const a = chains[nodes[p].ci].pts[nodes[p].k], b = chains[nodes[q].ci].pts[nodes[q].k];
    const dx = b[0] - a[0], dy = b[1] - a[1];
    return {
      p, q, d: Math.hypot(dx, dy),
      sideA: dx * S[p][0] + dy * S[p][1], sideB: -(dx * S[q][0] + dy * S[q][1]),
    };
  });
}

function spatialLinks(chains, nodes, d) {
  const grid = new Map();
  const key = (x, y) => Math.floor(x / d) + ',' + Math.floor(y / d);
  nodes.forEach((nd, id) => {
    const p = chains[nd.ci].pts[nd.k];
    const kk = key(p[0], p[1]);
    if (!grid.has(kk)) grid.set(kk, []);
    grid.get(kk).push(id);
  });
  const links = [];
  nodes.forEach((nd, id) => {
    const ch = chains[nd.ci], p = ch.pts[nd.k];
    const cx = Math.floor(p[0] / d), cy = Math.floor(p[1] / d);
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
      for (const j of grid.get((cx + a) + ',' + (cy + b)) || []) {
        if (j <= id) continue;
        const nj = nodes[j], q = chains[nj.ci].pts[nj.k];
        if (Math.hypot(p[0] - q[0], p[1] - q[1]) >= d) continue;
        if (nj.ci === nd.ci && Math.abs(ch.cum[nj.k] - ch.cum[nd.k]) < 1.5 * d) continue; // just neighbours along the rib
        links.push([id, j]);
      }
    }
  });
  return links;
}

/** Connected parts: rib continuity (except at cuts) + spatial contacts. Optionally restricted to a node subset. */
function components(n, chains, links, cuts, subset) {
  const parent = new Int32Array(n).map((_, i) => i);
  const find = x => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
  const join = (x, y) => { x = find(x); y = find(y); if (x !== y) parent[x] = y; };
  const inSet = subset ? new Uint8Array(n) : null;
  if (subset) for (const s of subset) inSet[s] = 1;
  for (const ch of chains) {
    for (let k = 0; k + 1 < ch.node.length; k++) {
      const a = ch.node[k], b = ch.node[k + 1];
      if (cuts.has(a)) continue;
      if (inSet && !(inSet[a] && inSet[b])) continue;
      join(a, b);
    }
  }
  for (const [p, q] of links) if (!inSet || (inSet[p] && inSet[q])) join(p, q);
  const groups = new Map();
  for (let i = 0; i < n; i++) {
    if (inSet && !inSet[i]) continue;
    const r = find(i);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r).push(i);
  }
  return [...groups.values()];
}

function dist(p, q) { return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]); }
function scale(v, k) { return [v[0] * k, v[1] * k, v[2] * k]; }
function dot3(p, q) { return p[0] * q[0] + p[1] * q[1] + p[2] * q[2]; }
function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

/** Clip segment p-q to the box [u0,u1] x [v0,v1] (Liang-Barsky). Returns [p, q] or null. */
function clipSeg(p, q, u0, u1, v0, v1) {
  let t0 = 0, t1 = 1;
  const du = q[0] - p[0], dv = q[1] - p[1];
  for (const [pp, qq] of [[-du, p[0] - u0], [du, u1 - p[0]], [-dv, p[1] - v0], [dv, v1 - p[1]]]) {
    if (Math.abs(pp) < 1e-12) { if (qq < 0) return null; continue; }
    const t = qq / pp;
    if (pp < 0) { if (t > t1) return null; if (t > t0) t0 = t; } else { if (t < t0) return null; if (t < t1) t1 = t; }
  }
  return [[p[0] + du * t0, p[1] + dv * t0], [p[0] + du * t1, p[1] + dv * t1]];
}

/** Clip a convex polygon to the box [u0,u1] x [v0,v1] (Sutherland-Hodgman). */
function clipPoly(poly, u0, u1, v0, v1) {
  const edge = (pts, inside, cut) => {
    const out = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length], ia = inside(a), ib = inside(b);
      if (ia) out.push(a);
      if (ia !== ib) out.push(cut(a, b));
    }
    return out;
  };
  const at = (a, b, k, val) => { const t = (val - a[k]) / (b[k] - a[k]); return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]; };
  let p = poly;
  p = edge(p, q => q[0] >= u0, (a, b) => at(a, b, 0, u0)); if (p.length < 3) return [];
  p = edge(p, q => q[0] <= u1, (a, b) => at(a, b, 0, u1)); if (p.length < 3) return [];
  p = edge(p, q => q[1] >= v0, (a, b) => at(a, b, 1, v0)); if (p.length < 3) return [];
  p = edge(p, q => q[1] <= v1, (a, b) => at(a, b, 1, v1));
  return p;
}

function signedVolume(m) {
  const P = m.pos;
  let V = 0;
  for (let t = 0; t < m.idx.length; t += 3) {
    const a = m.idx[t] * 3, b = m.idx[t + 1] * 3, c = m.idx[t + 2] * 3;
    V += P[a] * (P[b + 1] * P[c + 2] - P[b + 2] * P[c + 1]) - P[a + 1] * (P[b] * P[c + 2] - P[b + 2] * P[c]) + P[a + 2] * (P[b] * P[c + 1] - P[b + 1] * P[c]);
  }
  return V / 6;
}

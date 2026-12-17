import { analyse } from './pipeline.js';
import { nearestEdgePoint } from './graph.js';
import { smoothRoute, KIND } from './smooth.js';
import { buildFrame } from './frame.js';
import { layFlat, toSTL, zip } from './mesh.js';
import * as viewer from './viewer3d.js';

const $ = id => document.getElementById(id);
const MAX_SIDE = 1200; // working resolution cap (px)

// ---------- settings (persisted) ----------
const DEFAULTS = {
  threshold: 128, filled: 'outline', spurPx: null,
  heightMm: 300, startMode: 'lowest', bandPct: 10,
  ropeD: 13, bendR: 30, forceSmooth: false, nozzle: 0.4, wallLines: 3, snapPct: 85, clipSpacing: 40, ribW: 4, ribDepth: 0, hexWeb: false, tape: false, tapeW: 0, tapeFace: 'front',
  bedX: 220, bedY: 220, bedZ: 250, view: 'rope',
};
const settings = { ...DEFAULTS, ...JSON.parse(localStorage.getItem('lightrope.settings') || '{}') };
const save = () => localStorage.setItem('lightrope.settings', JSON.stringify(settings));

// per-image state
let imageData = null, imageBitmap = null;
let excludePts = [], startPt = null;
let result = null; // stage 1
let rope = null;   // stage 2
let frame = null;  // stage 3
let refitPending = true;

// ---------- controls ----------
function bindNumber(id, key, onChange) {
  const el = $(id);
  el.value = settings[key];
  el.addEventListener('change', () => {
    const v = parseFloat(el.value);
    if (!Number.isFinite(v) || v < 0 || (v === 0 && key !== 'ribDepth' && key !== 'tapeW')) { el.value = settings[key]; return; } // rib depth 0 = auto
    settings[key] = v; save(); onChange && onChange();
  });
}

function initControls() {
  const th = $('threshold');
  th.value = settings.threshold; $('thresholdOut').textContent = settings.threshold;
  th.addEventListener('input', () => { settings.threshold = +th.value; $('thresholdOut').textContent = th.value; save(); scheduleRecompute(); });

  $('filled').value = settings.filled;
  $('filled').addEventListener('change', e => { settings.filled = e.target.value; save(); recompute(); });

  const sp = $('spur');
  sp.addEventListener('input', () => { settings.spurPx = +sp.value; save(); updateSpurLabel(); scheduleRecompute(); });
  $('spurAuto').addEventListener('click', () => { settings.spurPx = null; save(); recompute(); });

  $('startMode').value = settings.startMode;
  $('startMode').addEventListener('change', e => {
    settings.startMode = e.target.value; save();
    if (settings.startMode === 'manual') setClickMode('start');
    updateBandVisibility(); recompute();
  });
  const band = $('bandPct');
  band.value = settings.bandPct; $('bandOut').textContent = settings.bandPct + ' %';
  band.addEventListener('input', () => { settings.bandPct = +band.value; $('bandOut').textContent = band.value + ' %'; save(); scheduleRecompute(); });
  updateBandVisibility();

  $('clearExcl').addEventListener('click', () => { excludePts = []; recompute(); });

  // size
  $('heightMm').value = settings.heightMm;
  $('sizeSlider').value = settings.heightMm;
  $('heightMm').addEventListener('change', () => setHeight(parseFloat($('heightMm').value)));
  $('sizeSlider').addEventListener('input', () => setHeight(parseFloat($('sizeSlider').value)));
  $('widthMm').addEventListener('change', () => {
    const wmm = parseFloat($('widthMm').value);
    if (result?.bbox && wmm > 0) setHeight(wmm * bboxH() / bboxW());
  });

  // rope (stage 2) + printer (stage 3)
  bindNumber('ropeD', 'ropeD', scheduleRope);
  bindNumber('bendR', 'bendR', scheduleRope);
  $('forceSmooth').checked = settings.forceSmooth;
  $('forceSmooth').addEventListener('change', e => { settings.forceSmooth = e.target.checked; save(); scheduleRope(); });
  for (const k of ['nozzle', 'wallLines', 'snapPct', 'clipSpacing', 'ribW', 'ribDepth', 'tapeW', 'bedX', 'bedY', 'bedZ']) bindNumber(k, k, () => { frame = null; scheduleFrame(); });
  $('tape').checked = settings.tape;
  const showTape = () => { document.body.classList.toggle('tapeMode', settings.tape); document.body.classList.toggle('tapeFront', settings.tapeFace !== 'side'); };
  $('tapeFace').value = settings.tapeFace;
  $('tapeFace').addEventListener('change', e => { settings.tapeFace = e.target.value; save(); showTape(); frame = null; scheduleFrame(); });
  showTape();
  $('tape').addEventListener('change', e => { settings.tape = e.target.checked; save(); showTape(); frame = null; scheduleFrame(); });
  $('hexWeb').checked = settings.hexWeb;
  $('hexWeb').addEventListener('change', e => { settings.hexWeb = e.target.checked; save(); frame = null; scheduleFrame(); });
  $('zipBtn').addEventListener('click', downloadZip);
  $('showRope3d').addEventListener('change', show3d);
  $('showGrid').addEventListener('change', () => { draw(); show3d(); });
  $('parts').addEventListener('click', e => {
    const b = e.target.closest('button[data-part]');
    if (b) { downloadPart(+b.dataset.part); return; }
    const tr = e.target.closest('tr[data-name]');
    if (tr) viewer.focusPart(tr.dataset.name);
  });
  $('fitAll').addEventListener('click', () => viewer.focusPart(null));
  $('parts').addEventListener('mouseover', e => { const tr = e.target.closest('tr[data-name]'); setHighlight(tr ? tr.dataset.name : null); });
  $('parts').addEventListener('mouseleave', () => setHighlight(null));

  // view
  for (const r of document.querySelectorAll('input[name=view]')) {
    r.checked = r.value === settings.view;
    r.addEventListener('change', () => { settings.view = r.value; save(); applyView(); });
  }
  setBodyView();

  // player
  $('play').addEventListener('click', togglePlay);
  $('progress').addEventListener('input', () => { stopPlay(); draw(); });
  $('showImage').addEventListener('change', draw);
  $('showArrows').addEventListener('change', draw);

  // file loading
  $('file').addEventListener('change', e => e.target.files[0] && loadFile(e.target.files[0]));
  window.addEventListener('dragover', e => { e.preventDefault(); document.body.classList.add('dragging'); });
  window.addEventListener('dragleave', e => { if (!e.relatedTarget) document.body.classList.remove('dragging'); });
  window.addEventListener('drop', e => {
    e.preventDefault(); document.body.classList.remove('dragging');
    const f = e.dataTransfer.files[0]; if (f) loadFile(f);
  });

  // canvas interaction
  const cv = $('canvas');
  cv.addEventListener('mousemove', onHover);
  cv.addEventListener('mouseleave', () => { hover = null; draw(); });
  cv.addEventListener('click', onClick);
  initZoom();
  new ResizeObserver(draw).observe($('canvasWrap'));
}

function setClickMode(mode) {
  document.querySelector(`input[name=clickMode][value=${mode}]`).checked = true;
}
const clickMode = () => document.querySelector('input[name=clickMode]:checked').value;
const ropeView = () => settings.view === 'rope' && rope && !rope.error;
function updateBandVisibility() { $('bandRow').style.display = settings.startMode === 'cheapest' ? '' : 'none'; }
function updateSpurLabel() {
  const v = settings.spurPx ?? result?.spur ?? 0;
  $('spur').value = v;
  $('spurOut').textContent = v + ' px' + (settings.spurPx == null ? ' (auto)' : '');
}
function setBodyView() {
  document.body.classList.toggle('view-route', settings.view === 'route');
  document.body.classList.toggle('view-frame', settings.view === 'frame');
}
function applyView() {
  setBodyView();
  buildRoutePath(); renderStats(); draw();
  ensureFrame();
}

const bboxW = () => Math.max(1, result.bbox.maxX - result.bbox.minX);
const bboxH = () => Math.max(1, result.bbox.maxY - result.bbox.minY);
function setHeight(hmm) {
  if (!(hmm > 0)) return;
  settings.heightMm = Math.round(hmm); save();
  refitPending = true;
  updateSizeFields(); renderStats();
  scheduleRope();
}
function updateSizeFields() {
  $('heightMm').value = settings.heightMm;
  $('sizeSlider').value = Math.min(2000, settings.heightMm);
  $('widthMm').value = result?.bbox ? Math.round(settings.heightMm * bboxW() / bboxH()) : '';
}
const mmPerPx = () => (result?.bbox ? settings.heightMm / bboxH() : 0);

// ---------- image loading ----------
let srcName = 'light-rope'; // drawing's file name (without extension), used for downloads
const baseName = n => (n.split(/[\\/]/).pop().replace(/\.[^.]*$/, '').replace(/[^\p{L}\p{N}_\-]+/gu, '_').replace(/^_+|_+$/g, '')) || 'light-rope';
async function loadFile(file) {
  srcName = baseName(file.name);
  await loadImage(await createImageBitmap(file));
}

async function loadUrl(url) {
  srcName = baseName(decodeURIComponent(url.split('?')[0]));
  const res = await fetch(url);
  if (!res.ok) throw new Error('Could not load ' + url);
  await loadImage(await createImageBitmap(await res.blob()));
}

async function loadImage(bmp) {
  const scale = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * scale), h = Math.round(bmp.height * scale);
  const c = new OffscreenCanvas(w, h);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
  ctx.drawImage(bmp, 0, 0, w, h);
  imageData = ctx.getImageData(0, 0, w, h);
  imageBitmap = await createImageBitmap(c);
  excludePts = []; startPt = null; refitPending = true; zoom = { k: 1, c: null };
  if (settings.startMode === 'manual') { settings.startMode = 'lowest'; $('startMode').value = 'lowest'; save(); }
  $('empty').style.display = 'none';
  recompute();
}

// ---------- compute ----------
let recomputeTimer = 0, ropeTimer = 0;
function scheduleRecompute() { clearTimeout(recomputeTimer); recomputeTimer = setTimeout(recompute, 120); }
function scheduleRope() { clearTimeout(ropeTimer); ropeTimer = setTimeout(() => { computeRope(); buildRoutePath(); renderStats(); draw(); ensureFrame(); }, 120); }
let frameTimer = 0;
function scheduleFrame() { clearTimeout(frameTimer); frameTimer = setTimeout(ensureFrame, 150); }

function recompute() {
  if (!imageData) return;
  const t0 = performance.now();
  try {
    result = analyse(imageData, {
      threshold: settings.threshold, filled: settings.filled, spurPx: settings.spurPx,
      excludePts, startMode: settings.startMode, startPt, bandPct: settings.bandPct,
    });
    result.ms = performance.now() - t0;
  } catch (err) {
    console.error(err);
    result = { error: err.message };
  }
  computeRope();
  buildRoutePath();
  updateSpurLabel(); updateSizeFields(); renderStats();
  $('progress').value = 1000;
  draw();
  ensureFrame();
}

function computeRope() {
  rope = null; frame = null;
  if (!result || result.error || result.empty) return;
  const t0 = performance.now();
  try {
    rope = smoothRoute(result, { mmPerPx: mmPerPx(), ropeD: settings.ropeD, bendR: settings.bendR, force: settings.forceSmooth });
    rope.ms = performance.now() - t0;
  } catch (err) {
    console.error(err);
    rope = { error: err.message };
  }
  window.__lightrope = { result, rope }; // for debugging in the console
}

// ---------- stage 3: frame ----------
const bed = () => [settings.bedX, settings.bedY, settings.bedZ];
function computeFrame() {
  frame = null;
  if (!rope || rope.error) return;
  const t0 = performance.now();
  try {
    frame = buildFrame(rope, {
      nozzle: settings.nozzle, wallLines: settings.wallLines, snapPct: settings.snapPct,
      clipSpacing: settings.clipSpacing, ribW: settings.ribW, ribDepth: settings.ribDepth, hexWeb: settings.hexWeb, tape: settings.tape, tapeW: settings.tapeW, tapeFace: settings.tapeFace, bed: bed(),
    });
    for (const p of frame.parts) {
      p.print = layFlat(p.mesh, p.down, bed());
      p.oversized = !p.print.fits;
    }
    frame.ms = performance.now() - t0;
  } catch (err) {
    console.error(err);
    frame = { error: err.message };
  }
  if (window.__lightrope) window.__lightrope.frame = frame;
  showRibDepth();
}

// tell what depth the rib really got: values below the minimum for this rope are raised
function showRibDepth() {
  const el = $('ribDepthNote');
  if (!el) return;
  const s = frame && !frame.error ? frame.stats : null;
  if (!s) { el.textContent = ''; el.classList.remove('warn'); return; }
  const got = +s.height.toFixed(1), min = +s.minDepth.toFixed(1), clip = Math.round(s.clipDepth), asked = settings.ribDepth;
  const why = s.stacks ? 'two stacked strands' : 'one rope';
  const tooSmall = asked > 0 && asked < s.minDepth - 0.05;
  const where = got < clip - 0.05 ? ', a strip flush with the back (wall side)' : got > clip + 0.05 ? ', centred on the rope' : '';
  el.classList.toggle('warn', tooSmall);
  if (s.sideMode) { el.classList.remove('warn'); el.textContent = `→ rib ${got} mm deep (at least the tape width; it reaches at least 3 mm behind the light so the bridges where it changes sides are strong), ${+s.ribW.toFixed(1)} mm wide. The light is glued to its side wall.`; return; }
  if (s.tape) { el.classList.toggle('warn', tooSmall); el.textContent = `→ band ${got} mm deep${tooSmall ? ` (the shallowest that prints solidly is ${min} mm)` : ''}, ${+s.ribW.toFixed(1)} mm wide. Its front face is where the tape goes.`; return; }
  el.textContent = (tooSmall ? `→ ${got} mm (the shallowest that prints solidly is ${min} mm)` : `→ ${got} mm${where}`)
    + `. The clips stay ${clip} mm deep to wrap ${why}. Depth points toward you in the 3D view; rotate it to see it.`;
}

// build the frame if the frame view is open and it is out of date
async function ensureFrame() {
  $('zipBtn').disabled = true;
  if (settings.view !== 'frame' || !rope || rope.error) { renderParts(); return; }
  if (!frame) computeFrame();
  renderStats(); renderParts();
  $('zipBtn').disabled = !frame || !!frame.error;
  if (await viewer.initViewer($('view3d'))) show3d();
}
let highlight = null;
function show3d() {
  if (!frame || frame.error || settings.view !== 'frame') return;
  if (refitPending) { viewer.refit(); refitPending = false; }
  const k = mmPerPx();
  viewer.showFrame(frame, rope, {
    showRope: $('showRope3d').checked, highlight,
    grid: $('showGrid').checked ? { origin: [result.bbox.minX * k, -result.bbox.maxY * k] } : null,
  });
}
function setHighlight(name) {
  if (name === highlight) return;
  highlight = name; show3d();
}

function renderParts() {
  const el = $('parts');
  if (settings.view !== 'frame' || !frame || frame.error) { el.innerHTML = ''; return; }
  const kindName = { frame: 'frame piece', ear: 'ear', sleeve: 'joint sleeve', stand: 'stand' };
  const rows = frame.parts.map((p, i) => {
    const [x, y, z] = p.print.size.map(v => Math.ceil(v));
    return `<tr data-name="${p.name}" class="${p.oversized ? 'big' : ''}">
      <td>${p.name}</td><td>${kindName[p.kind]}</td><td>${x} × ${y} × ${z} mm</td>
      <td>${p.oversized ? 'too big' : 'fits'}</td><td><button type="button" data-part="${i}">STL</button></td></tr>`;
  });
  el.innerHTML = `<table><thead><tr><th>Part</th><th>Type</th><th>Print size (lying on the bed)</th><th>Bed</th><th></th></tr></thead><tbody>${rows.join('')}</tbody></table>`;
}

// <drawing>_<width>x<height>mm_<rope length>m, e.g. sailboat_538x600mm_3.53m
const fileBase = () => {
  const H = settings.heightMm, W = result?.bbox ? Math.round(H * bboxW() / bboxH()) : null;
  const len = rope?.stats?.total;
  return [srcName, W ? `${W}x${H}mm` : `${H}mm`, len ? `${(len / 1000).toFixed(2)}m` : null].filter(Boolean).join('_');
};
function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
function downloadPart(i) {
  const p = frame?.parts?.[i];
  if (p) download(new Blob([toSTL(p.print.mesh, p.name)], { type: 'model/stl' }), `${fileBase()}-${p.name}.stl`);
}
function downloadZip() {
  if (!frame || frame.error) return;
  const files = frame.parts.map(p => ({ name: `${p.name}.stl`, data: toSTL(p.print.mesh, p.name) }));
  files.push({ name: 'ASSEMBLY.txt', data: new TextEncoder().encode(assemblyNotes()) });
  download(zip(files), `${fileBase()}.zip`);
}
function assemblyNotes() {
  const s = frame.stats, r = rope.stats;
  return [
    'Light Rope Frame Generator - assembly notes',
    '',
    `Drawing height ${settings.heightMm} mm, rope diameter ${settings.ropeD} mm, min. bend radius ${settings.bendR} mm.`,
    `Rope length needed: ${(r.total / 1000).toFixed(2)} m (plus the lead to the power supply).`,
    '',
    'Parts (every STL already lies flat; no supports needed):',
    `  frame-NN   ${s.pieces} frame pieces. Lay them out like the picture.`,
    `  sleeve-NN  ${s.sleeves} joint sleeves. Snap one over each joint (from the rope side); a drop of glue makes it permanent. Print them standing on their end.`,
    `  ear-NN     ${s.ears} ears. Each holds the turn-around loop at a line end and joins the frame with a sleeve.`,
    s.stands > 1 ? `  stand-NN   ${s.stands} feet, each a small base with a cradle under a low point (the lowest one is the power inlet). Line them up on one surface.` : '  stand      base with a cradle under the lowest point (power inlet).',
    '',
    'Order:',
    '  1. Glue frame pieces, ears and sleeves together, then set the frame into the stand' + (s.stands > 1 ? 's.' : '.'),
    '  2. Start the rope at the lowest point (power end) and follow the route shown in the app.',
    '  3. Press the rope sideways into the clips. Where a line is used twice the rope runs there',
    '     twice, one strand in front of the other (the clips there are taller).',
    '  4. At line ends the rope turns around in a loop in depth that sits in the ear.',
    '  5. Links between separate parts of the drawing run through closed (dark) channels.',
    '',
    'An STL may contain several overlapping bodies; slicers merge them automatically.',
  ].join('\r\n');
}

// the polyline currently shown/animated (image px) with per-point kind, deviation flag and cumulative length
let routePts = [], routeKinds = [], routeDev = [], routeCum = [];
function buildRoutePath() {
  routePts = []; routeKinds = []; routeDev = []; routeCum = [];
  if (!result || result.error || result.empty) return;
  if (ropeView()) {
    const k = mmPerPx();
    for (let i = 0; i < rope.xs.length; i++) {
      routePts.push([rope.xs[i] / k, rope.ys[i] / k]);
      routeKinds.push(KIND[rope.kinds[i]]);
      routeDev.push(rope.tight[i] ? 2 : rope.dev[i]);
    }
  } else {
    for (const seg of result.route.segments) {
      seg.pts.forEach((p, i) => {
        if (i === 0 && routePts.length) return;
        routePts.push(p); routeKinds.push(seg.kind); routeDev.push(0);
      });
    }
  }
  let acc = 0;
  routePts.forEach((p, i) => {
    if (i) acc += Math.hypot(p[0] - routePts[i - 1][0], p[1] - routePts[i - 1][1]);
    routeCum.push(acc);
  });
}

// ---------- stats ----------
function renderStats() {
  const el = $('stats');
  if (!result) { el.innerHTML = ''; return; }
  if (result.error) { el.innerHTML = card('Error', result.error, true); return; }
  if (result.empty) { el.innerHTML = card('No lines', 'Try a higher ink threshold.', true); return; }
  const k = mmPerPx();
  const m = mm => (mm / 1000).toFixed(2) + ' m';
  const size = `${Math.round(bboxW() * k)} × ${settings.heightMm} mm`;

  if (settings.view === 'frame') {
    if (!rope || rope.error) { el.innerHTML = card('No rope path', rope?.error || 'Load a drawing first.', true); return; }
    if (!frame) { el.innerHTML = card('…', 'Building frame'); return; }
    if (frame.error) { el.innerHTML = card('Error', frame.error, true); return; }
    const s = frame.stats, big = frame.parts.filter(p => p.oversized);
    el.innerHTML = [
      card(String(s.pieces), 'Frame pieces (printed flat)'),
      card(big.length ? `${big.length} too big` : 'all fit ✓', `Parts vs. bed ${settings.bedX} × ${settings.bedY} × ${settings.bedZ} mm`, big.length > 0),
      card(`${s.sleeves}`, s.tape && !s.sideMode ? 'Joint sleeves (snap on from the back; print lying flat)' : 'Joint sleeves (snap on sideways; print standing on their end)'),
      card(`${s.ears}`, 'Ears for the depth loops'),
      s.tape ? card('none', 'Snap clips (clipless: light glued on with its tape)') : card(`${s.clips}`, `Snap clips (every ~${settings.clipSpacing} mm)`),
      s.sideMode ? card(`${+s.ribW.toFixed(1)} × ${+s.height.toFixed(1)} mm`, `Rib width × depth (light glued to its side wall, lit front & back)`) :
      s.tape ? card(`${+s.ribW.toFixed(1)} × ${+s.height.toFixed(1)} mm`, `Band width × depth (front face = glue face)`) : card(`${+s.ribW.toFixed(1)} × ${Math.round(s.height)} mm`, `Rib width × depth (clips ${Math.round(s.clipDepth)} mm deep; wall ${s.wall.toFixed(1)} mm)`),
      ...(s.tape && (s.ears || s.stacks) ? [card(`${s.ears} loops`, `A glued light cannot stack or turn around in depth: ${s.ears ? s.ears + ' depth loop(s)' : ''}${s.ears && s.stacks ? ' and ' : ''}${s.stacks ? 'retraced lines' : ''} in this route. Use a drawing with one continuous line, or exclude lines.`, true)] : []),
      ...(s.sideMode ? [card(`${s.noRoom + s.switches}`, s.noRoom + s.switches ? `Problem spots in the 3D view: ${s.noRoom} red (no room for the rib beside the light)` : 'Problem spots: none, the rib fits beside the light everywhere', s.noRoom + s.switches > 0)] : []),
      ...(s.tape && s.links ? [card('links', 'Links between separate parts are not covered in clipless mode: cover the light there with black tape.', true)] : []),
      card(m(rope.stats.total), 'Rope length needed'),
      card(Math.round(frame.ms) + ' ms', 'Compute time'),
    ].join('');
    return;
  }
  if (ropeView()) {
    const s = rope.stats;
    el.innerHTML = [
      card(m(s.total), 'Rope length needed'),
      card(s.tightLen ? `${rope.tightSpots.length} · ${m(s.tightLen)}` : 'none ✓', `Spots still tighter than ${settings.bendR} mm`, s.tightLen > 0),
      card(`${s.bulbs}` + (s.shortEnds ? ` · ${s.shortEnds} too short` : ''),
        `Depth loops at line ends (frame ≈ ${Math.round(s.depth)} mm deep there)`, s.shortEnds > 0),
      card(m(s.devLen) + ' · ' + pct(s.devLen, s.total), `Moved > ${Math.round(s.devLimit)} mm off the drawing`, s.devLen > 0),
      card(String(rope.clashes.length), 'Spots where the rope touches / crosses itself', rope.clashes.length > 0),
      card(String(s.enlarged), `Small rings enlarged to ${settings.bendR} mm radius`),
      card(size, 'Size'),
      card(Math.round(result.ms + rope.ms) + ' ms', 'Compute time'),
    ].join('');
    return;
  }
  const L = result.route.lengths;
  const mp = px => m(px * k);
  el.innerHTML = [
    card(mp(L.total), 'Route length (drawing)'),
    card(mp(L.drawing), 'Drawing lines'),
    card(mp(L.double / 2) + ' · ' + pct(L.double / 2, L.drawing), 'Retraced (runs twice)', L.double > 0),
    card(result.bridgeCount ? `${result.bridgeCount} · ${mp(L.bridge)}` : 'none', 'Links between parts (covered)', result.bridgeCount > 0),
    card(size, 'Size'),
    card(String(result.filledCount), 'Filled shapes → rings'),
    card(Math.round(result.ms) + ' ms', 'Compute time'),
  ].join('');
}
const card = (v, t, warn) => `<div class="${warn ? 'warn' : ''}"><b>${v}</b>${t}</div>`;
const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0) + ' %';

// ---------- drawing ----------
let view = { s: 1, ox: 0, oy: 0 };
let hover = null;

function draw() {
  const cv = $('canvas'), wrap = $('canvasWrap');
  const dpr = window.devicePixelRatio || 1;
  const W = wrap.clientWidth, H = wrap.clientHeight;
  if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
  const ctx = cv.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, cv.width, cv.height);
  if (!imageData) return;

  // fit the drawing (plus the rope's extra reach) into the view
  const pad = 24;
  let b = result?.bbox || { minX: 0, minY: 0, maxX: imageData.width, maxY: imageData.height };
  if (ropeView() && routePts.length) {
    b = { ...b };
    for (const [x, y] of routePts) { b.minX = Math.min(b.minX, x); b.maxX = Math.max(b.maxX, x); b.minY = Math.min(b.minY, y); b.maxY = Math.max(b.maxY, y); }
  }
  const bw = Math.max(1, b.maxX - b.minX), bh = Math.max(1, b.maxY - b.minY);
  const fitS = Math.min((W - 2 * pad) / bw, (H - 2 * pad) / bh);
  const s = fitS * zoom.k;
  const c = zoom.c || { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
  view = { s, ox: W / 2 - c.x * s, oy: H / 2 - c.y * s, c, W, H };
  ctx.setTransform(dpr * s, 0, 0, dpr * s, dpr * view.ox, dpr * view.oy);
  const px = 1 / s; // one screen pixel in image units

  if ($('showImage').checked) {
    ctx.globalAlpha = 0.25; ctx.drawImage(imageBitmap, 0, 0); ctx.globalAlpha = 1;
  }
  if (!result || result.error) return;
  if ($('showGrid').checked && !result.empty) {
    drawGrid(ctx, W, H, dpr);
    ctx.setTransform(dpr * s, 0, 0, dpr * s, dpr * view.ox, dpr * view.oy);
  }

  const css = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const C = {
    line: css('--line'), double: css('--double'), bridge: css('--bridge'), excl: css('--excl'),
    start: css('--start'), end: css('--end'), bulb: css('--bulb'), dev: css('--dev'), covered: css('--covered'), tight: css('--tight'),
  };
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';

  // excluded lines
  ctx.setLineDash([4 * px, 4 * px]); ctx.strokeStyle = C.excl; ctx.lineWidth = 2 * px;
  for (const pts of result.excluded) polyline(ctx, pts);
  ctx.setLineDash([]);
  if (result.empty) return;

  // whole drawing, faint
  const isRope = ropeView();
  ctx.strokeStyle = isRope ? '#9aa3b2' : '#c9ced8'; ctx.lineWidth = (isRope ? 1.5 : 3) * px;
  for (const e of result.graph.edges) if (e.kind !== 'bridge') polyline(ctx, e.pts);

  // visible part of the route
  const total = routeCum[routeCum.length - 1] || 0;
  const upto = total * (+$('progress').value / 1000);
  const vis = [];
  for (let i = 0; i < routePts.length; i++) {
    if (routeCum[i] <= upto) { vis.push(routePts[i]); continue; }
    const a = routePts[i - 1], b2 = routePts[i];
    const t = (upto - routeCum[i - 1]) / (routeCum[i] - routeCum[i - 1] || 1);
    vis.push([a[0] + (b2[0] - a[0]) * t, a[1] + (b2[1] - a[1]) * t]);
    break;
  }
  const kindAt = i => routeKinds[Math.min(i, routeKinds.length - 1)];

  if (isRope) {
    const w = Math.max(2 * px, settings.ropeD / mmPerPx());
    ctx.globalAlpha = 0.9;
    ctx.lineWidth = w + 6 * px;
    strokeRuns(ctx, vis, i => (routeDev[i] === 2 ? C.tight : routeDev[i] ? C.dev : null));
    ctx.lineWidth = w;
    const col = { line: C.line, double: C.double, bridge: C.covered, bulb: C.bulb };
    strokeRuns(ctx, vis, i => col[kindAt(i)]);
    ctx.globalAlpha = 1;
    // centre line for readability
    ctx.lineWidth = 1 * px; ctx.strokeStyle = 'rgba(255,255,255,.7)';
    strokeRuns(ctx, vis, () => 'c');
    for (const c of rope.clashes) {
      const k = mmPerPx();
      ctx.strokeStyle = '#111'; ctx.lineWidth = 2 * px;
      ctx.beginPath(); ctx.arc(c.x / k, c.y / k, w * 0.9 + 4 * px, 0, Math.PI * 2); ctx.stroke();
    }
  } else {
    ctx.lineWidth = 3 * px;
    strokeRuns(ctx, vis, i => C[kindAt(i)], i => (kindAt(i) === 'bridge' ? [6 * px, 4 * px] : null));
  }

  if ($('showArrows').checked) drawArrows(ctx, upto, px);

  // candidates of the "cheapest start" search
  if (!isRope) for (const c of result.candidates || []) {
    ctx.fillStyle = 'rgba(26,158,90,.35)';
    ctx.beginPath(); ctx.arc(c.x, c.y, 4 * px, 0, Math.PI * 2); ctx.fill();
  }

  const first = routePts[0], last = routePts[routePts.length - 1];
  if (last) dot(ctx, { x: last[0], y: last[1] }, C.end, 6 * px);
  if (first) dot(ctx, { x: first[0], y: first[1] }, C.start, 7 * px);
  const head = vis[vis.length - 1];
  if (head && upto < total) dot(ctx, { x: head[0], y: head[1] }, '#111', 5 * px);

  // hover highlight
  if (hover) {
    ctx.strokeStyle = clickMode() === 'start' ? C.start : 'rgba(224,57,62,.55)';
    ctx.lineWidth = 8 * px; ctx.globalAlpha = 0.5;
    polyline(ctx, hover.pts); ctx.globalAlpha = 1;
    if (clickMode() === 'start') dot(ctx, { x: hover.x, y: hover.y }, C.start, 5 * px);
  }
}

// Grid step (mm) so lines are at least minPx screen pixels apart.
function niceStep(pxPerMm, minPx) {
  for (const s of [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000]) if (s * pxPerMm >= minPx) return s;
  return 5000;
}

// mm grid in screen space. Origin: left / bottom edge of the drawing, y counts upwards.
function drawGrid(ctx, W, H, dpr) {
  const k = mmPerPx();
  if (!k) return;
  const b = result.bbox;
  const pxPerMm = view.s / k;
  const step = niceStep(pxPerMm, 45);
  const majorEvery = String(step)[0] === '5' ? 2 : 5;
  const X = mm => view.ox + (b.minX + mm / k) * view.s;
  const Y = mm => view.oy + (b.maxY - mm / k) * view.s;
  const x0 = Math.floor(((-view.ox / view.s) - b.minX) * k / step) * step;
  const x1 = (((W - view.ox) / view.s) - b.minX) * k;
  const y0 = Math.floor((b.maxY - (H - view.oy) / view.s) * k / step) * step;
  const y1 = (b.maxY + view.oy / view.s) * k;

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const line = (ax, ay, bx, by, mm) => {
    const n = Math.round(mm / step);
    ctx.strokeStyle = mm === 0 ? '#8a93a3' : n % majorEvery === 0 ? '#ccd2dc' : '#eceef2';
    ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke();
  };
  ctx.lineWidth = 1;
  for (let mm = x0; mm <= x1; mm += step) { const x = Math.round(X(mm)) + 0.5; line(x, 0, x, H, mm); }
  for (let mm = y0; mm <= y1; mm += step) { const y = Math.round(Y(mm)) + 0.5; line(0, y, W, y, mm); }

  // labels along the top and left edges
  ctx.font = '11px system-ui, sans-serif';
  ctx.textBaseline = 'top';
  const label = (txt, x, y) => {
    const w = ctx.measureText(txt).width;
    ctx.fillStyle = 'rgba(255,255,255,.85)'; ctx.fillRect(x - 2, y - 1, w + 4, 14);
    ctx.fillStyle = '#5b6475'; ctx.fillText(txt, x, y);
  };
  for (let mm = x0; mm <= x1; mm += step) { const x = X(mm); if (x > 40) label(String(mm), x + 3, 4); }
  for (let mm = y0; mm <= y1; mm += step) { const y = Y(mm); if (y > 22) label(String(mm), 4, y + 2); }
  // scale note + drawing size, bottom right
  const note = `grid ${step} mm · drawing ${Math.round(bboxW() * k)} × ${settings.heightMm} mm`;
  ctx.textBaseline = 'bottom';
  const w = ctx.measureText(note).width;
  ctx.fillStyle = 'rgba(255,255,255,.9)'; ctx.fillRect(W - w - 12, H - 20, w + 8, 16);
  ctx.fillStyle = '#5b6475'; ctx.fillText(note, W - w - 8, H - 5);
}

// stroke a polyline in runs of equal colour (one path per run, so no overlaps at joints)
function strokeRuns(ctx, P, colorAt, dashAt) {
  let i = 1;
  while (i < P.length) {
    const c = colorAt(i);
    if (!c) { i++; continue; }
    const dash = dashAt ? dashAt(i) : null;
    ctx.beginPath(); ctx.moveTo(P[i - 1][0], P[i - 1][1]);
    let j = i;
    while (j < P.length && colorAt(j) === c) { ctx.lineTo(P[j][0], P[j][1]); j++; }
    if (c !== 'c') ctx.strokeStyle = c;
    ctx.setLineDash(dash || []);
    ctx.stroke();
    i = j;
  }
  ctx.setLineDash([]);
}

function polyline(ctx, pts) {
  ctx.beginPath(); ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
  ctx.stroke();
}
function dot(ctx, p, color, r) {
  ctx.fillStyle = color; ctx.strokeStyle = '#fff'; ctx.lineWidth = r * 0.4;
  ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
}
function drawArrows(ctx, upto, px) {
  const step = 60 * px; // one arrow every ~60 screen px
  ctx.fillStyle = 'rgba(20,25,35,.75)';
  let i = 1;
  for (let d = step / 2; d < upto; d += step) {
    while (i < routeCum.length - 1 && routeCum[i] < d) i++;
    const a = routePts[i - 1], b = routePts[Math.min(i + 2, routePts.length - 1)];
    const ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
    const t = (d - routeCum[i - 1]) / (routeCum[i] - routeCum[i - 1] || 1);
    const x = a[0] + (routePts[i][0] - a[0]) * t, y = a[1] + (routePts[i][1] - a[1]) * t;
    const L = 7 * px;
    ctx.beginPath();
    ctx.moveTo(x + Math.cos(ang) * L, y + Math.sin(ang) * L);
    ctx.lineTo(x + Math.cos(ang + 2.5) * L, y + Math.sin(ang + 2.5) * L);
    ctx.lineTo(x + Math.cos(ang - 2.5) * L, y + Math.sin(ang - 2.5) * L);
    ctx.closePath(); ctx.fill();
  }
}

// ---------- interaction ----------
function toImage(e) {
  const r = $('canvas').getBoundingClientRect();
  return { x: (e.clientX - r.left - view.ox) / view.s, y: (e.clientY - r.top - view.oy) / view.s };
}

function hitTest(e) {
  if (!result || result.error) return null;
  const p = toImage(e);
  const tol = 10 / view.s;
  // excluded lines first (so they can be clicked back in)
  let best = null;
  if (clickMode() === 'exclude') {
    result.excluded.forEach((pts, i) => pts.forEach(q => {
      const d = Math.hypot(q[0] - p.x, q[1] - p.y);
      if (d < tol && (!best || d < best.dist)) best = { excludedIndex: i, pts, dist: d, x: q[0], y: q[1] };
    }));
    if (best) return best;
  }
  if (result.empty) return null;
  const hit = nearestEdgePoint(result.graph, p.x, p.y, e => e.kind !== 'bridge');
  if (!hit || hit.dist > tol) return null;
  const e2 = result.graph.edges[hit.edge];
  const [x, y] = e2.pts[hit.idx];
  return { pts: e2.pts, dist: hit.dist, x, y };
}

// ---------- zoom & pan (2D views) ----------
// zoom.k: factor on top of "fit the drawing"; zoom.c: image point in the view centre (null = centre of the drawing)
let zoom = { k: 1, c: null };
let drag = null, dragged = false;
function zoomAt(factor, sx, sy) {
  if (!imageData || !view.c) return;
  const k = Math.min(60, Math.max(0.5, zoom.k * factor));
  const f = k / zoom.k;
  if (f === 1) return;
  // keep the image point under the cursor (screen sx, sy) where it is
  const p = { x: (sx - view.ox) / view.s, y: (sy - view.oy) / view.s };
  const c = view.c;
  zoom = { k, c: { x: p.x - (p.x - c.x) / f, y: p.y - (p.y - c.y) / f } };
  draw();
}
function resetZoom() { zoom = { k: 1, c: null }; draw(); }
function initZoom() {
  const cv = $('canvas');
  cv.addEventListener('wheel', e => {
    e.preventDefault();
    const r = cv.getBoundingClientRect();
    zoomAt(Math.exp(-e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top);
  }, { passive: false });
  cv.addEventListener('mousedown', e => {
    if (e.button !== 0 && e.button !== 1) return;
    drag = { x: e.clientX, y: e.clientY, c: { ...view.c } }; dragged = false;
  });
  window.addEventListener('mousemove', e => {
    if (!drag) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (!dragged && Math.hypot(dx, dy) < 5) return;
    dragged = true; hover = null;
    $('canvas').style.cursor = 'grabbing';
    zoom = { k: zoom.k, c: { x: drag.c.x - dx / view.s, y: drag.c.y - dy / view.s } };
    draw();
  });
  window.addEventListener('mouseup', () => { drag = null; });
  $('zoomIn').addEventListener('click', () => zoomAt(1.5, view.W / 2, view.H / 2));
  $('zoomOut').addEventListener('click', () => zoomAt(1 / 1.5, view.W / 2, view.H / 2));
  $('zoomFit').addEventListener('click', resetZoom);
}

function onHover(e) {
  if (drag && dragged) return;
  hover = hitTest(e);
  $('canvas').style.cursor = hover ? 'pointer' : 'crosshair';
  draw();
}

function onClick(e) {
  if (dragged) { dragged = false; return; } // end of a pan, not a click
  const hit = hitTest(e);
  if (!hit) return;
  if (clickMode() === 'start') {
    startPt = { x: hit.x, y: hit.y };
    settings.startMode = 'manual'; $('startMode').value = 'manual'; save(); updateBandVisibility();
  } else if (hit.excludedIndex !== undefined) {
    // drop the stored exclusion point that lies closest to this excluded line
    const pts = hit.pts;
    let bi = -1, bd = Infinity;
    excludePts.forEach((q, i) => {
      const d = Math.min(...pts.map(p => Math.hypot(p[0] - q.x, p[1] - q.y)));
      if (d < bd) { bd = d; bi = i; }
    });
    if (bi >= 0) excludePts.splice(bi, 1);
  } else {
    excludePts.push({ x: hit.x, y: hit.y });
  }
  hover = null;
  recompute();
}

// ---------- animation ----------
let playing = false, lastT = 0;
function togglePlay() { playing ? stopPlay() : startPlay(); }
function startPlay() {
  if (!routePts.length) return;
  if (+$('progress').value >= 1000) $('progress').value = 0;
  playing = true; $('play').textContent = '⏸'; lastT = performance.now();
  requestAnimationFrame(tick);
}
function stopPlay() { playing = false; $('play').textContent = '▶'; }
function tick(t) {
  if (!playing) return;
  const dt = t - lastT; lastT = t;
  const v = Math.min(1000, +$('progress').value + dt * (1000 / 12000)); // full route in ~12 s
  $('progress').value = v;
  draw();
  if (v >= 1000) stopPlay(); else requestAnimationFrame(tick);
}

// ---------- boot ----------
initControls();
updateSpurLabel();
const param = new URLSearchParams(location.search).get('img');
if (param) loadUrl(param).catch(err => { result = { error: err.message }; renderStats(); });

import { analyse } from './pipeline.js';
import { nearestEdgePoint } from './graph.js';

const $ = id => document.getElementById(id);
const MAX_SIDE = 1200; // working resolution cap (px)

// ---------- settings (persisted) ----------
const DEFAULTS = {
  threshold: 128, filled: 'outline', spurPx: null,
  heightMm: 300, startMode: 'lowest', bandPct: 10,
  ropeD: 13, bendR: 30, nozzle: 0.4, wallLines: 3, snapPct: 85, clipSpacing: 40,
  bedX: 220, bedY: 220, bedZ: 250,
};
const settings = { ...DEFAULTS, ...JSON.parse(localStorage.getItem('lightrope.settings') || '{}') };
const save = () => localStorage.setItem('lightrope.settings', JSON.stringify(settings));

// per-image state
let imageData = null, imageBitmap = null;
let excludePts = [], startPt = null;
let result = null;

// ---------- controls ----------
function bindNumber(id, key, onChange = recompute) {
  const el = $(id);
  el.value = settings[key];
  el.addEventListener('change', () => {
    const v = parseFloat(el.value);
    if (!Number.isFinite(v)) { el.value = settings[key]; return; }
    settings[key] = v; save(); onChange();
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

  for (const k of ['ropeD', 'bendR', 'nozzle', 'wallLines', 'snapPct', 'clipSpacing', 'bedX', 'bedY', 'bedZ']) bindNumber(k, k, () => {});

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
  new ResizeObserver(draw).observe($('canvasWrap'));
}

function setClickMode(mode) {
  document.querySelector(`input[name=clickMode][value=${mode}]`).checked = true;
}
const clickMode = () => document.querySelector('input[name=clickMode]:checked').value;
function updateBandVisibility() { $('bandRow').style.display = settings.startMode === 'cheapest' ? '' : 'none'; }
function updateSpurLabel() {
  const v = settings.spurPx ?? result?.spur ?? 0;
  $('spur').value = v;
  $('spurOut').textContent = v + ' px' + (settings.spurPx == null ? ' (auto)' : '');
}

const bboxW = () => Math.max(1, result.bbox.maxX - result.bbox.minX);
const bboxH = () => Math.max(1, result.bbox.maxY - result.bbox.minY);
function setHeight(hmm) {
  if (!(hmm > 0)) return;
  settings.heightMm = Math.round(hmm); save();
  updateSizeFields(); renderStats();
}
function updateSizeFields() {
  $('heightMm').value = settings.heightMm;
  $('sizeSlider').value = Math.min(2000, settings.heightMm);
  $('widthMm').value = result?.bbox ? Math.round(settings.heightMm * bboxW() / bboxH()) : '';
}
const mmPerPx = () => (result?.bbox ? settings.heightMm / bboxH() : 0);

// ---------- image loading ----------
async function loadFile(file) {
  await loadImage(await createImageBitmap(file));
}

async function loadUrl(url) {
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
  excludePts = []; startPt = null;
  if (settings.startMode === 'manual') { settings.startMode = 'lowest'; $('startMode').value = 'lowest'; save(); }
  $('empty').style.display = 'none';
  recompute();
}

// ---------- compute ----------
let recomputeTimer = 0;
function scheduleRecompute() { clearTimeout(recomputeTimer); recomputeTimer = setTimeout(recompute, 120); }

function recompute() {
  if (!imageData) return;
  const t0 = performance.now();
  try {
    result = analyse(imageData, {
      threshold: settings.threshold, filled: settings.filled, spurPx: settings.spurPx,
      excludePts, startMode: settings.startMode, startPt, bandPct: settings.bandPct,
    });
    result.ms = performance.now() - t0;
    if (!result.empty) buildRoutePath();
  } catch (err) {
    console.error(err);
    result = { error: err.message };
  }
  updateSpurLabel(); updateSizeFields(); renderStats();
  $('progress').value = 1000;
  draw();
}

// flatten the route into one polyline with per-point kind + cumulative length
let routePts = [], routeKinds = [], routeCum = [];
function buildRoutePath() {
  routePts = []; routeKinds = []; routeCum = [];
  let acc = 0;
  for (const seg of result.route.segments) {
    seg.pts.forEach((p, i) => {
      if (i === 0 && routePts.length) return;
      if (routePts.length) { const q = routePts[routePts.length - 1]; acc += Math.hypot(p[0] - q[0], p[1] - q[1]); }
      routePts.push(p); routeKinds.push(seg.kind); routeCum.push(acc);
    });
  }
}

// ---------- stats ----------
function renderStats() {
  const el = $('stats');
  if (!result) { el.innerHTML = ''; return; }
  if (result.error) { el.innerHTML = `<div class="warn"><b>Error</b>${result.error}</div>`; return; }
  if (result.empty) { el.innerHTML = `<div class="warn"><b>No lines</b>Try a higher ink threshold.</div>`; return; }
  const k = mmPerPx();
  const L = result.route.lengths;
  const m = px => (px * k / 1000).toFixed(2) + ' m';
  const cards = [
    ['Rope length needed', m(L.total)],
    ['Drawing lines', m(L.drawing)],
    ['Retraced (runs twice)', m(L.double / 2) + ` · ${pct(L.double / 2, L.drawing)}`, L.double > 0],
    ['Added links', result.bridgeCount ? `${result.bridgeCount} · ${m(L.bridge)}` : 'none', result.bridgeCount > 0],
    ['Size', `${Math.round(bboxW() * k)} × ${settings.heightMm} mm`],
    ['Filled shapes → rings', String(result.filledCount)],
    ['Compute time', Math.round(result.ms) + ' ms'],
  ];
  el.innerHTML = cards.map(([t, v, warn]) => `<div class="${warn ? 'warn' : ''}"><b>${v}</b>${t}</div>`).join('');
}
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

  // fit the drawing (not the whole image with its margins) into the view
  const pad = 24;
  const b = result?.bbox || { minX: 0, minY: 0, maxX: imageData.width, maxY: imageData.height };
  const bw = Math.max(1, b.maxX - b.minX), bh = Math.max(1, b.maxY - b.minY);
  const s = Math.min((W - 2 * pad) / bw, (H - 2 * pad) / bh);
  view = { s, ox: W / 2 - ((b.minX + b.maxX) / 2) * s, oy: H / 2 - ((b.minY + b.maxY) / 2) * s };
  ctx.setTransform(dpr * s, 0, 0, dpr * s, dpr * view.ox, dpr * view.oy);
  const px = 1 / s; // one screen pixel in image units

  if ($('showImage').checked) {
    ctx.globalAlpha = 0.25; ctx.drawImage(imageBitmap, 0, 0); ctx.globalAlpha = 1;
  }
  if (!result || result.error) return;

  const css = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const C = { line: css('--line'), double: css('--double'), bridge: css('--bridge'), excl: css('--excl'), start: css('--start'), end: css('--end') };
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';

  // excluded lines
  ctx.setLineDash([4 * px, 4 * px]); ctx.strokeStyle = C.excl; ctx.lineWidth = 2 * px;
  for (const pts of result.excluded) polyline(ctx, pts);
  ctx.setLineDash([]);
  if (result.empty) return;

  // whole drawing, faint (what the route will cover)
  ctx.strokeStyle = '#c9ced8'; ctx.lineWidth = 3 * px;
  for (const e of result.graph.edges) if (e.kind !== 'bridge') polyline(ctx, e.pts);

  // route up to progress
  const total = routeCum[routeCum.length - 1] || 0;
  const upto = total * (+$('progress').value / 1000);
  let head = routePts[0];
  for (let i = 1; i < routePts.length; i++) {
    if (routeCum[i - 1] > upto) break;
    const a = routePts[i - 1];
    let b = routePts[i];
    if (routeCum[i] > upto) {
      const t = (upto - routeCum[i - 1]) / (routeCum[i] - routeCum[i - 1] || 1);
      b = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    }
    const kind = routeKinds[i];
    ctx.strokeStyle = C[kind];
    ctx.lineWidth = (kind === 'double' ? 4 : 3) * px;
    if (kind === 'bridge') ctx.setLineDash([6 * px, 4 * px]); else ctx.setLineDash([]);
    ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
    head = b;
  }
  ctx.setLineDash([]);

  if ($('showArrows').checked) drawArrows(ctx, upto, px);

  // candidates of the "cheapest start" search
  for (const c of result.candidates || []) {
    ctx.fillStyle = 'rgba(26,158,90,.35)';
    ctx.beginPath(); ctx.arc(c.x, c.y, 4 * px, 0, Math.PI * 2); ctx.fill();
  }

  dot(ctx, result.end, C.end, 6 * px);
  dot(ctx, result.start, C.start, 7 * px);
  if (head && upto < total) dot(ctx, { x: head[0], y: head[1] }, '#111', 5 * px);

  // hover highlight
  if (hover) {
    ctx.strokeStyle = clickMode() === 'start' ? C.start : 'rgba(224,57,62,.55)';
    ctx.lineWidth = 8 * px; ctx.globalAlpha = 0.5;
    polyline(ctx, hover.pts); ctx.globalAlpha = 1;
    if (clickMode() === 'start') dot(ctx, { x: hover.x, y: hover.y }, C.start, 5 * px);
  }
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

function onHover(e) {
  hover = hitTest(e);
  $('canvas').style.cursor = hover ? 'pointer' : 'crosshair';
  draw();
}

function onClick(e) {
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

// 3D preview of the frame parts (assembled) and the rope, using three.js
// loaded on demand from a CDN (see the import map in index.html).

let THREE = null, OrbitControls = null, loadError = null;
let renderer, scene, camera, controls, group, host;
let needsFit = true;

const COLORS = {
  frame: [0x3b82f6, 0x10b981, 0x8b5cf6, 0x0ea5e9, 0x14b8a6, 0x6366f1],
  ear: 0xf59e0b, sleeve: 0x374151, stand: 0x9ca3af, oversized: 0xef4444,
};

export async function initViewer(el) {
  host = el;
  if (renderer) return true;
  if (loadError) return false;
  try {
    THREE = await import('three');
    ({ OrbitControls } = await import('three/addons/controls/OrbitControls.js'));
  } catch (e) {
    loadError = e;
    el.innerHTML = '<p class="viewerError">3D preview needs an internet connection (three.js could not be loaded). STL downloads still work.</p>';
    return false;
  }
  renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(window.devicePixelRatio || 1);
  renderer.setClearColor(0xf4f6fa);
  el.appendChild(renderer.domElement);
  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(35, 1, 1, 100000);
  controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  scene.add(new THREE.HemisphereLight(0xffffff, 0x8090a0, 1.6));
  const sun = new THREE.DirectionalLight(0xffffff, 1.6);
  sun.position.set(0.4, 0.8, 1);
  camera.add(sun);
  scene.add(camera);
  new ResizeObserver(resize).observe(el);
  resize();
  const loop = () => { controls.update(); renderer.render(scene, camera); requestAnimationFrame(loop); };
  loop();
  return true;
}

function resize() {
  if (!renderer || !host) return;
  const w = host.clientWidth, h = host.clientHeight;
  if (!w || !h) return;
  renderer.setSize(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}

/** Show parts (from buildFrame) and optionally the rope path. Keeps the camera unless refit. */
export function showFrame(frame, rope, { showRope = true, highlight = null, grid = null } = {}) {
  if (!renderer) return;
  if (group) {
    scene.remove(group);
    group.traverse(o => { o.geometry?.dispose(); o.material?.dispose(); });
  }
  group = new THREE.Group();
  let fi = 0;
  for (const p of frame.parts) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(p.mesh.pos, 3));
    g.setIndex(p.mesh.idx);
    g.computeVertexNormals();
    let color = p.kind === 'frame' ? COLORS.frame[fi++ % COLORS.frame.length] : COLORS[p.kind];
    if (p.oversized) color = COLORS.oversized;
    const dim = highlight && highlight !== p.name;
    const m = new THREE.MeshStandardMaterial({
      color, roughness: 0.75, metalness: 0, flatShading: true,
      transparent: dim, opacity: dim ? 0.15 : 1, side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(g, m);
    mesh.userData.name = p.name;
    group.add(mesh);
  }
  // problem spots (side-glued tape mode): red = no room for the rib, orange = rib changes side
  for (const pb of frame.problems || []) {
    const R = (rope?.ropeD || 13) * 0.9;
    const m = new THREE.MeshBasicMaterial({ color: pb.why === 'room' ? 0xe0393e : 0xf28c28, transparent: true, opacity: 0.55, depthTest: false });
    const s = new THREE.Mesh(new THREE.SphereGeometry(R, 16, 12), m);
    s.position.set(pb.x, pb.y, 0);
    s.renderOrder = 10;
    group.add(s);
  }
  if (showRope && rope) {
    const pts = [];
    for (let i = 0; i < rope.xs.length; i += 2) pts.push(new THREE.Vector3(rope.xs[i], -rope.ys[i], rope.zs[i]));
    const curve = new THREE.CatmullRomCurve3(pts);
    const tube = new THREE.TubeGeometry(curve, Math.min(4000, pts.length * 2), rope.ropeD / 2, 10, false);
    const m = new THREE.MeshStandardMaterial({ color: 0xfff1a8, emissive: 0xffc93c, emissiveIntensity: 0.45, roughness: 0.4, transparent: true, opacity: 0.85 });
    group.add(new THREE.Mesh(tube, m));
  }
  scene.add(group);
  setGrid(grid);
  if (needsFit) { fit(); needsFit = false; }
}

// mm grid in the picture plane, just behind the frame; lines through the drawing's
// left / bottom edge (origin) like the 2D views
let gridObj = null, gridNote = null;
function setGrid(opt) {
  if (gridObj) {
    scene.remove(gridObj);
    gridObj.traverse(o => { o.geometry?.dispose(); o.material?.dispose(); });
    gridObj = null;
  }
  if (!gridNote) {
    gridNote = document.createElement('div');
    gridNote.className = 'gridNote';
    host.appendChild(gridNote);
  }
  gridNote.style.display = opt ? '' : 'none';
  if (!opt) return;
  const box = new THREE.Box3();
  for (const o of group.children) if (o.userData.name) box.expandByObject(o);
  if (box.isEmpty()) return;
  const size = box.getSize(new THREE.Vector3());
  const step = [5, 10, 20, 50, 100, 200, 500, 1000].find(s => Math.max(size.x, size.y) / s <= 25) || 1000;
  const major = step * (String(step)[0] === '5' ? 2 : 5);
  const [ox, oy] = opt.origin;
  const z = box.min.z - 1;
  // range in whole major steps from the origin, with one major step of margin
  const xa = ox + Math.floor((box.min.x - ox) / major - 1) * major, xb = ox + Math.ceil((box.max.x - ox) / major + 1) * major;
  const ya = oy + Math.floor((box.min.y - oy) / major - 1) * major, yb = oy + Math.ceil((box.max.y - oy) / major + 1) * major;
  const minor = [], majorPts = [], axes = [];
  const near = (v, m) => Math.abs(Math.round(v / m) * m - v) < 1e-6;
  for (let x = xa; x <= xb + 1e-6; x += step) {
    const d = x - ox, arr = Math.abs(d) < 1e-6 ? axes : near(d, major) ? majorPts : minor;
    arr.push(x, ya, z, x, yb, z);
  }
  for (let y = ya; y <= yb + 1e-6; y += step) {
    const d = y - oy, arr = Math.abs(d) < 1e-6 ? axes : near(d, major) ? majorPts : minor;
    arr.push(xa, y, z, xb, y, z);
  }
  gridObj = new THREE.Group();
  for (const [pts, color] of [[minor, 0xdde1e8], [majorPts, 0xb4bccb], [axes, 0x6b7385]]) {
    if (!pts.length) continue;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    gridObj.add(new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color })));
  }
  scene.add(gridObj);
  gridNote.textContent = `grid ${step} mm · bold lines every ${major} mm · dark lines = left / bottom edge of the drawing · `
    + `frame ${Math.round(size.x)} × ${Math.round(size.y)} × ${Math.round(size.z)} mm`;
}

/** Point the camera at everything on the next showFrame (new drawing / size). */
export function refit() { needsFit = true; }

/** Zoom the camera onto one part (by name), or everything when name is null. */
export function focusPart(name) {
  if (!group) return;
  const obj = name ? group.children.find(o => o.userData.name === name) : group;
  if (obj) fit(obj);
}

function fit(obj = group) {
  const box = new THREE.Box3().setFromObject(obj);
  if (box.isEmpty()) return;
  const c = box.getCenter(new THREE.Vector3()), s = box.getSize(new THREE.Vector3());
  const r = Math.max(s.x, s.y, s.z) / 2;
  const d = r / Math.tan((camera.fov * Math.PI) / 360) * 1.25;
  camera.near = d / 100; camera.far = d * 100; camera.updateProjectionMatrix();
  camera.position.set(c.x + d * 0.35, c.y + d * 0.2, c.z + d * 0.92);
  controls.target.copy(c);
  controls.update();
}

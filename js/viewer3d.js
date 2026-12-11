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
export function showFrame(frame, rope, { showRope = true, highlight = null } = {}) {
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
  if (showRope && rope) {
    const pts = [];
    for (let i = 0; i < rope.xs.length; i += 2) pts.push(new THREE.Vector3(rope.xs[i], -rope.ys[i], rope.zs[i]));
    const curve = new THREE.CatmullRomCurve3(pts);
    const tube = new THREE.TubeGeometry(curve, Math.min(4000, pts.length * 2), rope.ropeD / 2, 10, false);
    const m = new THREE.MeshStandardMaterial({ color: 0xfff1a8, emissive: 0xffc93c, emissiveIntensity: 0.45, roughness: 0.4, transparent: true, opacity: 0.85 });
    group.add(new THREE.Mesh(tube, m));
  }
  scene.add(group);
  if (needsFit) { fit(); needsFit = false; }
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

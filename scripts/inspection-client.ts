import * as T from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
const byId = (s: string) => document.getElementById(s)!;
const data = JSON.parse(byId('payload').textContent!) as {
  id: string;
  position: number[];
  index: number[] | null;
  color: number;
  offset: number[];
}[];
const canvas = byId('model') as HTMLCanvasElement;
const renderer = new T.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setClearColor(0xeef3f7);
const scene = new T.Scene(),
  camera = new T.OrthographicCamera(-1, 1, 1, -1, 0.001, 1e5);
const controls = new OrbitControls(camera, canvas);
controls.minZoom = 0.2;
controls.maxZoom = 24;
const light = new T.DirectionalLight(0xffffff, 2);
light.position.set(4, 7, 5);
scene.add(light, new T.HemisphereLight(0xffffff, 0xbfd1e5, 1.7));
const select = byId('part') as HTMLSelectElement;
const slider = byId('spread') as HTMLInputElement;
const meshes = data.map((m, i) => {
  const g = new T.BufferGeometry();
  g.setAttribute('position', new T.Float32BufferAttribute(m.position, 3));
  if (m.index) g.setIndex(m.index);
  g.computeVertexNormals();
  const mesh = new T.Mesh(
    g,
    new T.MeshStandardMaterial({ color: m.color, side: T.DoubleSide, flatShading: true }),
  );
  scene.add(mesh);
  select.add(new Option(m.id, String(i)));
  return mesh;
});
const draw = () => renderer.render(scene, camera);
function fit() {
  const bounds = new T.Box3();
  meshes.forEach((m, i) => {
    m.visible = select.value === 'all' || Number(select.value) === i;
    if (m.visible) bounds.expandByObject(m, true);
  });
  const center = bounds.getCenter(new T.Vector3()),
    size = bounds.getSize(new T.Vector3()).length();
  const w = canvas.clientWidth,
    h = canvas.clientHeight,
    aspect = w / h;
  renderer.setSize(w, h, false);
  const half = (size * 0.54) / Math.min(aspect, 1);
  camera.left = -half * aspect;
  camera.right = half * aspect;
  camera.top = half;
  camera.bottom = -half;
  camera.near = size * 0.001;
  camera.far = size * 10;
  camera.zoom = 1;
  camera.position.copy(center).addScaledVector(new T.Vector3(1, 0.8, 1.5), size);
  controls.target.copy(center);
  camera.updateProjectionMatrix();
  controls.update();
  draw();
}
const bounds = new T.Box3();
meshes.forEach((m) => bounds.expandByObject(m, true));
const center = bounds.getCenter(new T.Vector3()),
  span = bounds.getSize(new T.Vector3()).length();
const offsets = meshes.map((m) =>
  new T.Box3().setFromObject(m, true).getCenter(new T.Vector3()).sub(center).normalize(),
);
function spread() {
  meshes.forEach((m, i) =>
    m.position.fromArray(data[i].offset).addScaledVector(offsets[i], span * 0.25 * Number(slider.value)),
  );
  fit();
}
slider.oninput = spread;
select.onchange = fit;
byId('wire').onclick = () => {
  meshes.forEach((m) => (m.material.wireframe = !m.material.wireframe));
  byId('wire').setAttribute('aria-pressed', String(meshes[0].material.wireframe));
  draw();
};
byId('reset').onclick = () => {
  select.value = 'all';
  slider.value = '0';
  meshes.forEach((m) => (m.material.wireframe = false));
  byId('wire').setAttribute('aria-pressed', 'false');
  spread();
};
controls.addEventListener('change', draw);
window.addEventListener('resize', fit);
spread();

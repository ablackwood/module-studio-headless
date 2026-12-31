import fs from 'node:fs';
import { PNG } from 'pngjs';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { Mesh, MeshStandardMaterial, Vector3, Box3, AnimationMixer } from 'three';
import { apply } from './models/solver.mjs';
const read = (n) => fs.readFileSync('output/' + n);
const vec = (...p) => new Vector3(...p);
const n = 960,
  h = n / 2;
function sheet(obj, name) {
  obj.updateMatrixWorld(true);
  const png = new PNG({ width: n, height: n }),
    depth = new Float64Array(n * n).fill(-Infinity);
  for (let i = 0; i < n * n; i++) png.data.writeUInt32BE(0xf2f5f9ff, i * 4);
  const tris = [];
  obj.traverse((o) => {
    if (!o.isMesh) return;
    const g = o.geometry,
      p = g.attributes.position,
      index = g.index;
    const get = (i) =>
      vec()
        .fromBufferAttribute(p, index ? index.getX(i) : i)
        .applyMatrix4(o.matrixWorld);
    for (let i = 0; i < (index?.count ?? p.count); i += 3) {
      const a = get(i),
        b = get(i + 1),
        c = get(i + 2);
      const normal = b.clone().sub(a).cross(c.clone().sub(a)).normalize();
      const brightness =
        0.28 +
        0.66 * Math.max(0, normal.dot(vec(0.45, 0.82, 0.35).normalize())) +
        0.16 * Math.max(0, -normal.x);
      const color = o.material.color.clone().multiplyScalar(brightness).getHex();
      tris.push({ points: [a, b, c], color });
    }
  });
  [
    [1, 0.76, 1.4],
    [0, 0, 1],
    [1, 0, 0],
    [0, 1, 0],
  ].forEach((dir, j) => {
    const z = vec(...dir).normalize(),
      x = j === 3 ? vec(1, 0, 0) : vec(0, 1, 0).cross(z).normalize(),
      y = x.clone().cross(z);
    const project = (p) => vec(x.dot(p), y.dot(p), z.dot(p));
    const box = new Box3();
    for (const { points } of tris) for (const p of points) box.expandByPoint(project(p));
    const center = box.getCenter(vec()),
      size = box.getSize(vec()),
      scale = (h * 0.87) / Math.max(size.x, size.y);
    for (const { points, color } of tris) {
      const [a, b, c] = points.map((p) =>
        project(p)
          .sub(center)
          .multiplyScalar(scale)
          .add(vec(((j % 2) + 0.5) * h, (Math.floor(j / 2) + 0.5) * h, 0)),
      );
      const u = b.clone().sub(a),
        v = c.clone().sub(a),
        det = u.x * v.y - u.y * v.x;
      if (Math.abs(det) < 1e-9) continue;
      for (let py = Math.ceil(Math.min(a.y, b.y, c.y)); py <= Math.max(a.y, b.y, c.y); py++)
        for (let px = Math.ceil(Math.min(a.x, b.x, c.x)); px <= Math.max(a.x, b.x, c.x); px++) {
          const s = ((px - a.x) * v.y - (py - a.y) * v.x) / det,
            t = ((py - a.y) * u.x - (px - a.x) * u.y) / det;
          if (s < -1e-9 || t < -1e-9 || s + t > 1.00000001) continue;
          const k = py * n + px,
            d = a.z + s * u.z + t * v.z;
          if (d > depth[k]) {
            depth[k] = d;
            png.data.writeUInt32BE(color * 256 + 255, k * 4);
          }
        }
    }
  });
  fs.writeFileSync('output/' + name + '.png', PNG.sync.write(png));
}
for (const id of ['plate-edited']) {
  const plate = new Mesh(
    new STLLoader().parse(Uint8Array.from(read(id + '.stl')).buffer),
    new MeshStandardMaterial({ color: 0x5582a2 }),
  );
  sheet(plate, id);
}
for (const id of ['pallet', 'lift', 'excavator']) {
  const { scene, animations } = await new GLTFLoader().parseAsync(
    Uint8Array.from(read(id + '.glb')).buffer,
    '',
  );
  sheet(scene, id);
  if (id === 'lift') {
    for (const u of [0.5, 1]) {
      apply(scene, JSON.parse(read('lift.rig.json')), u);
      sheet(scene, u === 1 ? 'lift-raised' : 'lift-half');
    }
  }
  if (id === 'excavator') {
    const mixer = new AnimationMixer(scene);
    mixer.clipAction(animations[0]).play();
    mixer.setTime(3);
    sheet(scene, 'excavator-raised');
  }
}

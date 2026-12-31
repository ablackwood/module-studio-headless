import { Mesh, Vector3, Triangle } from 'three';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { bodies, topology } from './geometry';
function count(data: Buffer) {
  if (data.length < 84 || data.length !== 84 + 50 * data.readUInt32LE(80)) throw Error('Expected binary STL');
  return data.readUInt32LE(80);
}
export function stl(data: Buffer) {
  count(data);
  const mesh = new Mesh(new STLLoader().parse(Uint8Array.from(data).buffer));
  mesh.scale.setScalar(0.001);
  mesh.name = 'solid';
  return mesh;
}
export function repair(data: Buffer) {
  const n = count(data),
    output = Buffer.from(data),
    seen = new Set<string>();
  let kept = 0,
    normals = 0;
  for (let i = 0; i < n; i++) {
    const start = 84 + 50 * i;
    const read = (k: number) =>
      new Vector3(...([0, 4, 8].map((j) => data.readFloatLE(start + 12 * k + j)) as [number, number, number]));
    const [a, b, c] = [1, 2, 3].map(read);
    if (![a, b, c].every((v) => v.toArray().every(Number.isFinite))) throw Error('Invalid coordinates');
    const normal = new Triangle(a, b, c).getNormal(new Vector3());
    const key = [a, b, c].map((v) => v.toArray().join(',')).join('/');
    if (!normal.lengthSq() || seen.has(key)) continue;
    seen.add(key);
    const dest = 84 + 50 * kept++;
    data.copy(output, dest, start, start + 50);
    if (!(normal.distanceTo(read(0)) < 1e-6)) {
      normals++;
      normal.toArray().forEach((x, k) => output.writeFloatLE(x, dest + 4 * k));
    }
  }
  output.writeUInt32LE(kept, 80);
  const bytes = output.subarray(0, 84 + 50 * kept);
  const check = topology(bodies(stl(bytes))[0], true);
  if (check.issues.length) throw Error('Repair requires manual inspection');
  return { bytes, removed: n - kept, normals };
}

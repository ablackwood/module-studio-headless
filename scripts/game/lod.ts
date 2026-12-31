import { MeshoptSimplifier as opt } from 'meshoptimizer';
import { BufferGeometry, BufferAttribute, Mesh, MeshStandardMaterial, Object3D } from 'three';
export const levels = [
  { ratio: 1, error: 0 },
  { ratio: 0.6, error: 0.025 },
  { ratio: 0.3, error: 0.08 },
];
export type Part = Mesh<BufferGeometry, MeshStandardMaterial>;
export function parts(root: Object3D) {
  const list: Part[] = [];
  root.traverse((m) => {
    if (!(m instanceof Mesh)) return;
    if (
      !m.name ||
      'isSkinnedMesh' in m ||
      'isInstancedMesh' in m ||
      m.morphTargetInfluences ||
      !(m.material instanceof MeshStandardMaterial) ||
      'isMeshPhysicalMaterial' in m.material
    )
      throw Error('Expected named rigid standard meshes');
    list.push(m as Part);
  });
  if (!list.length || new Set(list.map((m) => m.name)).size !== list.length)
    throw Error('Expected unique part names');
  return list;
}
export async function simplify(g: BufferGeometry, level: number) {
  const { ratio, error } = levels[level];
  const p = g.getAttribute('position');
  const n = g.index?.count ?? p.count;
  if (!level || n <= 36) return g.clone();
  await opt.ready;
  const ids = g.index ? Uint32Array.from(g.index.array) : Uint32Array.from({ length: n }, (_, i) => i);
  const positions = new Float32Array(3 * p.count);
  for (let i = 0; i < p.count; i++) positions.set([p.getX(i), p.getY(i), p.getZ(i)], i * 3);
  const [out] = opt.simplify(ids, positions, 3, Math.floor((n * ratio) / 3) * 3, error);
  if (!out.length || out.length === n) return g.clone();
  const [map, count] = opt.compactMesh(out);
  const result = new BufferGeometry().setIndex(Array.from(out));
  for (const [key, a] of Object.entries(g.attributes)) {
    const b = new BufferAttribute(new Float32Array(count * a.itemSize), a.itemSize);
    for (let i = 0; i < map.length; i++)
      if (map[i] < count)
        for (let j = 0; j < a.itemSize; j++) b.setComponent(map[i], j, a.getComponent(i, j));
    result.setAttribute(key, b);
  }
  return result;
}

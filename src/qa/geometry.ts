import { Box3, Mesh, Object3D, Vector3 } from 'three';
export type Finding = { code: string; subject: string; level: 'error' | 'review'; actual?: number };
export const finding = (
  code: string,
  subject: string,
  actual?: number,
  level: Finding['level'] = 'error',
): Finding => ({ code, subject, actual, level });
export function bodies(root: Object3D) {
  root.updateWorldMatrix(true, true);
  const result: { id: string; mesh: Mesh; box: Box3 }[] = [],
    used = new Set<string>();
  root.traverse((m) => {
    if (!(m instanceof Mesh)) return;
    if ('isSkinnedMesh' in m || 'isInstancedMesh' in m || m.morphTargetInfluences?.length)
      throw Error('Requires static or rigid meshes');
    const name = m.name || 'mesh',
      box = new Box3();
    let id = name,
      k = 1;
    while (used.has(id)) id = name + '#' + ++k;
    used.add(id);
    const p = m.geometry.getAttribute('position');
    if (!p?.count) throw Error('Empty mesh ' + id);
    const v = new Vector3();
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i).applyMatrix4(m.matrixWorld);
      if (!v.toArray().every(Number.isFinite)) throw Error('Nonfinite vertex ' + id);
      box.expandByPoint(v);
    }
    result.push({ id, mesh: m, box });
  });
  if (!result.length || result.length > 512) throw Error('Expected 1–512 rigid meshes');
  return result;
}
export type Body = ReturnType<typeof bodies>[number];
export function topology({ mesh, id }: Body, solid = false) {
  const g = mesh.geometry,
    p = g.getAttribute('position'),
    n = g.index?.count ?? p.count;
  if (!n || n % 3 || n > 3000000) throw Error('Invalid triangle count ' + id);
  const edges = new Map<string, { count: number; balance: number; face: number }>(),
    faces = new Set<string>();
  const parents: number[] = [];
  function root(i: number) {
    while (parents[i] !== i) {
      parents[i] = parents[parents[i]];
      i = parents[i];
    }
    return i;
  }
  let degenerate = 0,
    duplicate = 0,
    volume = 0;
  const v = [new Vector3(), new Vector3(), new Vector3()];
  for (let i = 0; i < n; i += 3) {
    const ids = v.map((a, k) => {
      const ix = g.index ? g.index.getX(i + k) : i + k;
      if (!Number.isInteger(ix) || ix < 0 || ix >= p.count) throw Error('Invalid index ' + id);
      a.fromBufferAttribute(p, ix).applyMatrix4(mesh.matrixWorld);
      return a
        .toArray()
        .map((x) => Math.round(x * 1e8))
        .join(',');
    });
    const [a, b, c] = v,
      cross = b.clone().sub(a).cross(c.clone().sub(a));
    if (new Set(ids).size !== 3 || cross.lengthSq() < 1e-32) {
      degenerate++;
      continue;
    }
    const key = [...ids].sort().join('/');
    if (faces.has(key)) duplicate++;
    faces.add(key);
    volume += a.dot(cross) / 6;
    const face = parents.length;
    parents.push(face);
    ids.forEach((x, k) => {
      const y = ids[(k + 1) % 3],
        key = x < y ? x + '/' + y : y + '/' + x;
      const edge = edges.get(key) ?? { count: 0, balance: 0, face };
      parents[root(face)] = root(edge.face);
      edge.count++;
      edge.balance += x < y ? 1 : -1;
      edges.set(key, edge);
    });
  }
  let boundary = 0,
    nonManifold = 0,
    winding = 0;
  for (const e of edges.values())
    if (e.count === 1) boundary++;
    else if (e.count > 2) nonManifold++;
    else if (e.balance) winding++;
  const issues: Finding[] = [];
  for (const [code, count] of Object.entries({ degenerate, duplicate, boundary, nonManifold, winding }))
    if (count) issues.push(finding(code, id, count, solid ? 'error' : 'review'));
  if (!parents.length) issues.push(finding('empty', id));
  if (solid && volume <= 0) issues.push(finding('nonPositiveVolume', id, volume));
  return { triangles: n / 3, shells: new Set(parents.map((_, k) => root(k))).size, volume, issues };
}

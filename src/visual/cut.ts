import { Box3, BufferGeometry, Float32BufferAttribute, Group, Mesh, MeshStandardMaterial, Vector3 } from 'three';
import { z } from 'zod';
export const section = z.strictObject({
  axis: z.enum(['x', 'y', 'z']),
  at: z.number(),
  side: z.enum(['negative', 'positive', 'outline']).default('negative'),
});
function geometry(values: number[]) {
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(values, 3));
  g.computeVertexNormals();
  return g;
}
// Clip each triangle in world space. Orange ribbons mark the actual plane intersections.
export function cut(scene: Group, { axis, at, side }: z.infer<typeof section>) {
  const result = new Group(),
    lines: number[] = [];
  const normal = new Vector3();
  normal[axis] = 1;
  const width = new Box3().setFromObject(scene, true).getSize(new Vector3()).length() * 0.002;
  for (const m of scene.children) {
    if (!(m instanceof Mesh)) continue;
    const g = m.geometry,
      p = g.getAttribute('position'),
      n = g.index?.count ?? p.count,
      values: number[] = [];
    const vertex = (i: number) =>
      new Vector3().fromBufferAttribute(p, g.index ? g.index.getX(i) : i).applyMatrix4(m.matrixWorld);
    for (let i = 0; i < n; i += 3) {
      const tri = [vertex(i), vertex(i + 1), vertex(i + 2)],
        poly: Vector3[] = [],
        hits: Vector3[] = [];
      const inside = (v: Vector3) => (side === 'positive' ? v[axis] >= at : v[axis] <= at);
      tri.forEach((a, j) => {
        const b = tri[(j + 1) % 3];
        if (inside(a)) poly.push(a);
        if (inside(a) !== inside(b)) {
          const x = a.clone().lerp(b, (at - a[axis]) / (b[axis] - a[axis]));
          hits.push(x);
          poly.push(x);
        }
      });
      if (side !== 'outline')
        for (let j = 2; j < poly.length; j++)
          values.push(...poly[0].toArray(), ...poly[j - 1].toArray(), ...poly[j].toArray());
      if (hits.length === 2 && hits[0].distanceToSquared(hits[1]) > 1e-20) {
        const [a, b] = hits,
          d = b.clone().sub(a).cross(normal).normalize().multiplyScalar(width);
        const shift = normal.clone().multiplyScalar((side === 'positive' ? -1 : 1) * width * 0.05);
        const corners = [a.clone().add(d), b.clone().add(d), b.clone().sub(d), a.clone().sub(d)].map((v) =>
          v.add(shift).toArray(),
        );
        for (const k of [0, 1, 2, 0, 2, 3]) lines.push(...corners[k]);
      }
    }
    if (values.length) {
      const part = new Mesh(geometry(values), m.material);
      part.name = m.name;
      result.add(part);
    }
  }
  if (!lines.length) throw Error('Section does not cross a surface');
  const outline = new Mesh(geometry(lines), new MeshStandardMaterial({ color: 0xff632b }));
  outline.name = 'Section';
  result.add(outline);
  return result;
}

import { Vector3 } from 'three';
import type { Part } from './lod';
export function collision(meshes: Part[]) {
  return meshes.map((m) => {
    m.updateWorldMatrix(true, false);
    m.geometry.computeBoundingBox();
    const box = m.geometry.boundingBox!;
    if (box.isEmpty()) throw Error('Empty collider');
    return {
      part: m.name,
      shape: 'box',
      center: box.getCenter(new Vector3()).toArray(),
      size: box.getSize(new Vector3()).toArray(),
      matrix: m.matrixWorld.toArray(),
    };
  });
}
type Point = [number, number];
function hull(points: Point[]) {
  const sorted = points
    .sort(([x, z], [a, b]) => x - a || z - b)
    .filter(([x, z], i, p) => !i || x !== p[i - 1][0] || z !== p[i - 1][1]);
  if (sorted.length < 3) return sorted;
  function side(list: Point[]) {
    const s: Point[] = [];
    for (const c of list) {
      while (s.length > 1) {
        const a = s[s.length - 2],
          b = s[s.length - 1];
        if ((b[0] - a[0]) * (c[1] - a[1]) > (b[1] - a[1]) * (c[0] - a[0])) break;
        s.pop();
      }
      s.push(c);
    }
    return s.slice(0, -1);
  }
  return side(sorted).concat(side(sorted.reverse()));
}
export function footprint(meshes: Part[]) {
  let ground = Infinity;
  const outline: Point[] = [],
    contacts: Point[] = [],
    supports = new Set<string>();
  function each(fn: (p: Vector3, m: Part) => void) {
    const v = new Vector3();
    for (const m of meshes) {
      m.updateWorldMatrix(true, false);
      const a = m.geometry.getAttribute('position');
      for (let i = 0; i < a.count; i++) fn(v.fromBufferAttribute(a, i).applyMatrix4(m.matrixWorld), m);
    }
  }
  each(({ x, y, z }) => {
    ground = Math.min(y, ground);
    outline.push([x, z]);
  });
  each(({ x, y, z }, m) => {
    if (y <= ground + 0.001) {
      contacts.push([x, z]);
      supports.add(m.name);
    }
  });
  return {
    ground,
    offsetY: -ground,
    supports: [...supports],
    contactHull: hull(contacts),
    outline: hull(outline),
  };
}
import { z } from 'zod';
const vector = z.tuple([z.number(), z.number(), z.number()]);
export const socket = z
  .object({
    role: z.string().min(1),
    part: z.string().min(1),
    point: vector.optional(),
    direction: vector.optional(),
  })
  .strict();
export function sockets(meshes: Part[], spec: z.infer<typeof socket>[]) {
  return spec.map(({ role, part, point, direction }) => {
    const m = meshes.find((p) => p.name === part);
    if (!m) throw Error('Unknown socket part ' + part);
    m.updateWorldMatrix(true, false);
    m.geometry.computeBoundingBox();
    const local = point ? new Vector3(...point) : m.geometry.boundingBox!.getCenter(new Vector3());
    const axis = direction ? new Vector3(...direction) : new Vector3(0, 1, 0);
    if (!axis.length()) throw Error('Missing socket axis');
    return {
      part,
      role,
      local: local.toArray(),
      direction: axis.normalize().toArray(),
      position: local.applyMatrix4(m.matrixWorld).toArray(),
      worldDirection: axis.transformDirection(m.matrixWorld).toArray(),
    };
  });
}

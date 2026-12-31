import { Ray, Triangle, Vector3 } from 'three';
import { z } from 'zod';
import { type Body, type Finding, finding } from './geometry';
import { bounds, triple } from './spatial';
export const printing = z.strictObject({
  build: triple.optional(),
  minWall: z.number().positive().optional(),
  singleShell: z.boolean().default(true),
});
export function manufacture(parts: Body[], shells: number, s: z.infer<typeof printing>) {
  const issues: Finding[] = [];
  if (s.singleShell && shells !== 1) issues.push(finding('shells', '*', shells));
  bounds(parts)
    .getSize(new Vector3())
    .toArray()
    .forEach((x, i) => {
      if (s.build && x > s.build[i] + 1e-9) issues.push(finding('build.' + 'xyz'[i], '*', x));
    });
  if (s.minWall)
    for (const { mesh, id } of parts) {
      const g = mesh.geometry,
        p = g.getAttribute('position'),
        count = (g.index?.count ?? p.count) / 3;
      const point = (i: number) =>
        new Vector3().fromBufferAttribute(p, g.index ? g.index.getX(i) : i).applyMatrix4(mesh.matrixWorld);
      const triangles = Array.from(
        { length: count },
        (_, i) => new Triangle(point(i * 3), point(i * 3 + 1), point(i * 3 + 2)),
      );
      let thickness = Infinity;
      const hit = new Vector3();
      for (let i = 0; i < count; i += Math.ceil(count / 128)) {
        const t = triangles[i],
          ray = new Ray(t.getMidpoint(new Vector3()), t.getNormal(new Vector3()).negate());
        for (const f of triangles)
          if (f !== t && ray.intersectTriangle(f.a, f.b, f.c, false, hit)) {
            const d = hit.distanceTo(ray.origin);
            if (d > 1e-9) thickness = Math.min(thickness, d);
          }
      }
      if (!Number.isFinite(thickness)) issues.push(finding('wallUnknown', id, undefined, 'review'));
      else if (thickness < s.minWall - 1e-9) issues.push(finding('thinWall', id, thickness, 'review'));
    }
  return issues;
}

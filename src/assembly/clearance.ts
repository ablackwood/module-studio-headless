import { Box3, Matrix4, Euler, Vector3, Matrix3 } from 'three';
import { OBB } from 'three/addons/math/OBB.js';
import { z } from 'zod';
import type { Model } from './layout';
const pair = z.tuple([z.string(), z.string()]);
export const checkOptions = z.strictObject({
  minimum: z.number().min(0).max(100).default(0),
  pairs: z.array(pair).min(1).max(256).optional(),
  exclude: z.array(pair).max(256).optional(),
  poses: z.array(z.number().min(0).max(1)).min(1).max(33).default([0]),
  limit: z.number().int().min(1).max(100).default(16),
});
export function frames(model: Model, t: number, overrides:Record<string,number>={}) {
  const transforms = new Map<string, Matrix4>();
  function local(parent: string | undefined, at: number[]) {
    const m = new Matrix4().makeTranslation(at[0], at[1], at[2]);
    return parent ? m.premultiply(transforms.get(parent)!) : m;
  }
  for (const g of model.groups ?? []) transforms.set(g.id, local(g.parent, g.position));
  for (const j of model.joints) {
    const k = Math.max(
        1,
        j.keys.findIndex((p) => p.at >= t),
      ),
      a = j.keys[k - 1],
      b = j.keys[k];
    const value = Object.hasOwn(overrides,j.id) ? overrides[j.id] : a.value + ((b.value - a.value) * (t - a.at)) / (b.at - a.at);
    const axis = new Vector3(...j.axis).normalize();
    const change =
      j.motion === 'rotate'
        ? new Matrix4().makeRotationAxis(axis, (value * Math.PI) / 180)
        : new Matrix4().makeTranslation(axis.multiplyScalar(value));
    transforms.set(j.id, local(j.parent, j.pivot).multiply(change));
  }
  return transforms;
}
export function pose(model:Model,t:number){
  const transforms=frames(model,t)
  return model.parts.map((p) => {
    const [x, y, z] = (p.rotation ?? [0, 0, 0]).map((a) => (a * Math.PI) / 180);
    const m = new Matrix4().makeTranslation(...p.position);
    if(p.parent)m.premultiply(transforms.get(p.parent)!);
    m.multiply(new Matrix4().makeRotationFromEuler(new Euler(x, y, z)));
    const size = new Vector3(...p.dimensions);
    if (p.shape === 'cone') size.x = size.z = Math.max(size.x, size.z);
    const center = new Vector3().setFromMatrixPosition(m);
    const aabb = new Box3().setFromCenterAndSize(new Vector3(), size).applyMatrix4(m);
    const obb = new OBB(center, size.multiplyScalar(0.5).addScalar(-1e-9), new Matrix3().setFromMatrix4(m));
    const exact = p.shape === 'box';
    return { id: p.id, aabb, obb, exact };
  });
}
export function clearance(model: Model, settings: z.input<typeof checkOptions> = {}) {
  const { pairs, minimum, limit, poses, exclude } = checkOptions.parse(settings);
  const ids = new Set(model.parts.map((p) => p.id));
  const key = (a: string, b: string) => [a, b].sort().join('/');
  const select = (list: string[][]) =>
    new Set(
      list.map(([a, b]) => {
        if (!ids.has(a) || !ids.has(b) || a === b) throw Error('Invalid clearance pair: ' + a + '/' + b);
        return key(a, b);
      }),
    );
  const allowed = pairs && select(pairs),
    skip = select(exclude ?? []);
  const issues: Array<{ pair: string; time: number; kind: string; lowerBound: number }> = [];
  let checked = 0,
    total = 0,
    interferences = 0;
  for (const time of poses) {
    const parts = pose(model, time);
    for (let i = 0; i < parts.length; i++)
      for (let j = i + 1; j < parts.length; j++) {
        const a = parts[i],
          b = parts[j],
          id = key(a.id, b.id);
        if (skip.has(id) || (allowed && !allowed.has(id))) continue;
        checked++;
        const gap = Math.hypot(
          ...(['x', 'y', 'z'] as const).map((k) =>
            Math.max(0, a.aabb.min[k] - b.aabb.max[k], b.aabb.min[k] - a.aabb.max[k]),
          ),
        );
        if (gap >= minimum - 1e-9 && gap > 1e-9) continue;
        const overlap = a.obb.intersectsOBB(b.obb);
        if (!overlap && minimum === 0) continue;
        const kind = overlap && a.exact && b.exact ? 'interference' : 'possible';
        if (kind === 'interference') interferences++;
        total++;
        if (issues.length < limit) issues.push({ pair: id, time, kind, lowerBound: gap });
      }
  }
  return { checked, total, interferences, issues, truncated: total > issues.length };
}

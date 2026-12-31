import { Box3, Vector3 } from 'three';
import { z } from 'zod';
import { type Body, type Finding, finding } from './geometry';
export const name = z.string().min(1).max(256);
const length = z.number().nonnegative();
export const triple = z.tuple([length, length, length]);
export const dimension = z.strictObject({ part: name.optional(), size: triple, tolerance: length });
export function get(parts: Body[], id: string) {
  const b = parts.find((p) => p.id === id);
  if (!b) throw Error('Unknown mesh ' + id);
  return b;
}
export const bounds = (parts: Body[]) => parts.reduce((b, p) => b.union(p.box), new Box3());
export function dimensions(parts: Body[], targets: z.infer<typeof dimension>[]) {
  const issues: Finding[] = [];
  for (const t of targets) {
    const actual = (t.part ? get(parts, t.part).box : bounds(parts)).getSize(new Vector3()).toArray();
    actual.forEach((x, i) => {
      if (Math.abs(x - t.size[i]) > t.tolerance + 1e-10)
        issues.push(finding('size.' + 'xyz'[i], t.part ?? '*', x));
    });
  }
  return issues;
}
export const connection = z.strictObject({
  anchor: name.optional(),
  gap: length.default(0),
  groundY: z.number().optional(),
  ignore: z.array(name).max(512).optional(),
});
export function separation(a: Box3, b: Box3) {
  return Math.hypot(
    ...(['x', 'y', 'z'] as const).map((k) => Math.max(0, a.min[k] - b.max[k], b.min[k] - a.max[k])),
  );
}
export function disconnected(parts: Body[], c: z.infer<typeof connection>) {
  const ignore = new Set(c.ignore?.map((n) => get(parts, n)));
  const active = parts.filter((p) => !ignore.has(p));
  const anchor = c.anchor ? get(parts, c.anchor) : active[0];
  if (!anchor || ignore.has(anchor)) throw Error('Missing active anchor');
  const seen = new Set([anchor]);
  for (const a of seen)
    for (const b of active) if (!seen.has(b) && separation(a.box, b.box) <= c.gap + 1e-9) seen.add(b);
  const issues = active.filter((p) => !seen.has(p)).map((p) => finding('disconnected', p.id, undefined, 'review'));
  if (c.groundY !== undefined && bounds([...seen]).min.y > c.groundY + c.gap + 1e-9)
    issues.push(finding('floating', anchor.id));
  return issues;
}
export const pair = z.tuple([name, name]);
export const collision = z.strictObject({
  pairs: z.array(pair).max(256).optional(),
  exclude: z.array(pair).max(256).optional(),
  clearance: length.default(0),
});
export function conflicts(parts: Body[], c: z.infer<typeof collision>) {
  const key = (a: string, b: string) => JSON.stringify([a, b].sort());
  function select(list: string[][]) {
    return new Set(
      list.map(([a, b]) => {
        if (get(parts, a) === get(parts, b)) throw Error('Choose different meshes');
        return key(a, b);
      }),
    );
  }
  const only = c.pairs && select(c.pairs),
    skip = select(c.exclude ?? []),
    issues: Finding[] = [];
  for (let i = 0; i < parts.length; i++)
    for (let j = i + 1; j < parts.length; j++) {
      const a = parts[i],
        b = parts[j],
        id = key(a.id, b.id);
      if (skip.has(id) || (only && !only.has(id))) continue;
      const overlap = Math.min(
        ...(['x', 'y', 'z'] as const).map(
          (k) => Math.min(a.box.max[k], b.box.max[k]) - Math.max(a.box.min[k], b.box.min[k]),
        ),
      );
      const d = overlap > 0 ? -overlap : separation(a.box, b.box);
      if (d < c.clearance - 1e-9)
        issues.push(finding(d < 0 ? 'possibleOverlap' : 'possibleClearance', a.id + '/' + b.id, d, 'review'));
    }
  return issues;
}
export const alignment = z.strictObject({
  pair,
  axis: z.enum(['x', 'y', 'z']),
  feature: z.enum(['min', 'center', 'max', 'mirror']),
  plane: z.number().default(0),
  tolerance: length,
});
export function align(parts: Body[], checks: z.infer<typeof alignment>[]) {
  const issues: Finding[] = [];
  for (const c of checks) {
    const [a, b] = c.pair.map((n) => get(parts, n).box);
    const { axis, feature } = c;
    let error: number;
    if (feature === 'mirror') {
      const center = a.getCenter(new Vector3());
      center[axis] = 2 * c.plane - center[axis];
      error = Math.max(
        center.distanceTo(b.getCenter(new Vector3())),
        a.getSize(new Vector3()).distanceTo(b.getSize(new Vector3())),
      );
    } else {
      const value = (box: Box3) =>
        feature === 'center' ? box.getCenter(new Vector3())[axis] : box[feature][axis];
      error = Math.abs(value(a) - value(b));
    }
    if (error > c.tolerance + 1e-9) issues.push(finding(feature + '.' + axis, c.pair.join('/'), error));
  }
  return issues;
}

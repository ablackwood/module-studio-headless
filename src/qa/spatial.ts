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

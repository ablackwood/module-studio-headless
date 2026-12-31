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

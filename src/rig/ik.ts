import { z } from 'zod';
import { id, keys, type Joint } from './motion';
import type { Drivers } from './graph';
const point = z.tuple([z.number(), z.number()]);
export const arm = z.strictObject({
  shoulder: id,
  elbow: id,
  tip: point,
  targets: z.array(point).min(1).max(31),
  branch: z.union([z.literal(1), z.literal(-1)]).default(1),
});
export function reach(a: Joint, b: Joint, tip: [number, number], x: number, y: number, branch = 1) {
  if (b.parent !== a.id || [a, b].some((j) => j.motion !== 'rotate' || j.axis[0] || j.axis[1] || j.axis[2] <= 0))
    throw Error('Expected nested +Z hinges');
  const [u, v] = b.pivot,
    l = Math.hypot(u, v),
    r = Math.hypot(...tip),
    rest = Math.atan2(v, u);
  const c = (x * x + y * y - l * l - r * r) / (2 * l * r);
  if (!l || !r || !Number.isFinite(c) || Math.abs(c) > 1 + 1e-10) throw Error('Unreachable arm target');
  const bend = branch * Math.acos(Math.max(-1, Math.min(1, c)));
  const turn = Math.atan2(y, x) - Math.atan2(r * Math.sin(bend), l + r * Math.cos(bend));
  return [turn - rest, bend - Math.atan2(tip[1], tip[0]) + rest].map(
    (t) => (Math.atan2(Math.sin(t), Math.cos(t)) * 180) / Math.PI,
  );
}
export function installArm(g: Drivers, s: z.infer<typeof arm>) {
  const path = s.targets.map(([x, y]) => reach(g.joint(s.shoulder), g.joint(s.elbow), s.tip, x, y, s.branch));
  [s.shoulder, s.elbow].forEach((id, i) => g.add(id, [], () => keys([0, ...path.map((p) => p[i])])));
}

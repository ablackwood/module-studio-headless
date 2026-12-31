import { z } from 'zod';
import { id, keys } from './motion';
import type { Drivers } from './graph';
const path = z
  .array(z.number())
  .min(2)
  .max(32)
  .refine((p) => p[0] === 0);
const length = z.number().positive();
export const vehicle = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('wheels'),
    joints: z.array(id).min(1).max(24),
    distance: path,
    radius: length,
  }),
  z.strictObject({
    kind: z.literal('steering'),
    left: id,
    right: id,
    angle: path,
    wheelbase: length,
    gauge: length,
  }),
  z.strictObject({
    kind: z.literal('tracks'),
    left: id,
    right: id,
    distance: path,
    yaw: path,
    gauge: length,
    radius: length,
  }),
]);
const rad = Math.PI / 180;
export function installVehicle(g: Drivers, s: z.infer<typeof vehicle>) {
  function bind(name: string, path: number[]) {
    if (g.joint(name).motion !== 'rotate') throw Error('Vehicle requires rotating joints');
    g.add(name, [], () => keys(path));
  }
  if (s.kind === 'wheels')
    return s.joints.forEach((j) =>
      bind(
        j,
        s.distance.map((d) => d / s.radius / rad),
      ),
    );
  [s.left, s.right].forEach((id, i) => {
    const offset = (i - 0.5) * s.gauge;
    if (s.kind === 'tracks') {
      if (s.distance.length !== s.yaw.length) throw Error('Mismatched track paths');
      bind(
        id,
        s.distance.map((d, k) => (d + s.yaw[k] * rad * offset) / s.radius / rad),
      );
    } else
      bind(
        id,
        s.angle.map((angle) => {
          const tan = Math.tan(angle * rad),
            span = s.wheelbase + offset * tan;
          if (Math.abs(angle) >= 90 || span <= 0) throw Error('Impossible steering geometry');
          return Math.atan((s.wheelbase * tan) / span) / rad;
        }),
      );
  });
}

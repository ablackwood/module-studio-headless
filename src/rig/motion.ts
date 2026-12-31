import { z } from 'zod';
import type { Model } from '../assembly/layout';
export type Joint = Model['joints'][number];
export type Vec = [number, number, number];
export const id = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,39}$/);
export const vec = z.tuple([z.number(), z.number(), z.number()]);
export const principal = z.enum(['x', 'y', 'z']);
export function direction(axis: z.infer<typeof principal>): Vec {
  const v: Vec = [0, 0, 0];
  v['xyz'.indexOf(axis)] = 1;
  return v;
}
export function keys(values: number[]): Joint['keys'] {
  return values.map((value, i) => ({ at: i / (values.length - 1), value }));
}
export const cycle = z.strictObject({
  to: z.number(),
  delay: z.number().min(0).lt(1).default(0),
  hold: z.number().min(0).lt(1).default(0),
  repeat: z.number().int().min(1).max(10).default(1),
});
export function animate({ to, delay, hold, repeat }: z.infer<typeof cycle>) {
  const path = [{ at: 0, value: 0 }];
  if (delay) path.push({ at: delay, value: 0 });
  const time = (x: number) => delay + ((1 - delay) * x) / repeat;
  for (let i = 0; i < repeat; i++) {
    path.push({ at: time(i + (1 - hold) / 2), value: to });
    if (hold) path.push({ at: time(i + (1 + hold) / 2), value: to });
    path.push({ at: i === repeat - 1 ? 1 : time(i + 1), value: 0 });
  }
  return path;
}

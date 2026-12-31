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

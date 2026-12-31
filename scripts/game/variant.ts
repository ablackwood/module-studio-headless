import { z } from 'zod';
import type { Part } from './lod';
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/);
export const variant = z
  .object({
    id: z.string().regex(/^[a-zA-Z0-9_-]{1,48}$/),
    scale: z.number().positive().max(10000).optional(),
    seed: z.number().int().optional(),
    palette: z.array(color).min(1).max(4096).optional(),
    paint: z.record(z.string(), color).optional(),
  })
  .strict();
export function paint(meshes: Part[], spec: z.infer<typeof variant>) {
  let seed = spec.seed ?? 0;
  for (const name of Object.keys(spec.paint ?? {}))
    if (!meshes.some((m) => m.name === name)) throw Error('Unknown paint part ' + name);
  for (const m of meshes) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const color =
      spec.paint?.[m.name] ??
      (spec.palette && spec.palette[Math.floor((seed / 4294967296) * spec.palette.length)]);
    if (typeof color === 'string') m.material.color.set(color);
  }
}

import { z } from 'zod';
import { identifier, type PartSpec } from './partSpec';

const expr = z.string().trim().min(1).max(512);
const lengths = z.record(identifier, z.union([z.number(), expr]));
export const plateInput = z.strictObject({
  name: z.string().trim().min(1).max(100),
  mm: lengths,
  derive: z.record(identifier, expr).optional(),
  size: z.tuple([expr, expr, expr]),
  holes: z
    .array(z.tuple([identifier, expr, expr, expr]))
    .max(32)
    .optional(),
  dryRun: z.boolean().optional(),
});
export function namedLengths(values: z.infer<typeof lengths>) {
  return Object.fromEntries(
    Object.entries(values).map(([k, v]) => [
      k,
      { dimension: 'length' as const, text: typeof v === 'number' ? v + ' mm' : v },
    ]),
  );
}
export function plateSpec(p: z.infer<typeof plateInput>): PartSpec {
  const [width, height, depth] = p.size;
  return {
    version: 1,
    name: p.name,
    inputs: namedLengths(p.mm),
    derived: namedLengths(p.derive ?? {}),
    features: [
      { kind: 'plate', key: 'base', width, height, depth },
      ...(p.holes ?? []).map(([key, x, y, diameter]) => ({ kind: 'throughHole' as const, key, x, y, diameter })),
    ],
  };
}

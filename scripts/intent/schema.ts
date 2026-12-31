import { z } from 'zod';
const positive = z.number().positive().max(10000),
  num = z.number(),
  id = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,60}$/);
const size = z.tuple([positive, positive, positive]),
  point = z.tuple([num, num, num]),
  keys = z.array(num).min(2).max(32);
const spread = z.tuple([z.enum(['x', 'y', 'z']), positive.int().max(128), positive]);
const solid = z.tuple([
  id,
  id,
  point,
  size,
  z.enum(['box', 'roundedBox', 'cylinder', 'wedge', 'pin']).optional(),
  spread.optional(),
]);
const line = z.strictObject({
  bar: id,
  from: point,
  to: point,
  section: z.tuple([positive, positive]),
  overlap: num.nonnegative().optional(),
});
const joint = z.strictObject({ joint: id, at: point, axis: z.enum(['x', 'y', 'z']), keys });
const cylinder = z.strictObject({
  ram: id,
  at: point,
  target: id,
  pin: point,
  stroke: positive,
  tube: positive,
  rod: positive,
  bore: positive,
  pinDiameter: positive,
  baseWidth: positive,
  eyeWidth: positive,
  rodDiameter: positive,
});
const wheel = z.strictObject({
  axle: id,
  at: point,
  span: positive,
  diameter: positive,
  width: positive,
  shaft: positive,
  roll: keys.optional(),
  marker: z.tuple([point, size]).optional(),
});
const roller = z.strictObject({
  rollers: id,
  at: point,
  count: positive.int().min(2).max(64),
  span: positive,
});
const element = z.union([solid, line, cylinder, wheel, roller, joint]);
const block = z.strictObject({
  parent: id.optional(),
  items: z.array(element).min(1).max(100),
  pair: z.boolean().optional(),
});
const finishes = z.record(id, z.string().regex(/^#[0-9a-fA-F]{6}$/)).optional();
export const machine = z.strictObject({
  type: z.literal('machine'),
  name: id,
  blocks: z.array(block).min(1).max(64),
  finishes,
  duration: positive.optional(),
});
export type Machine = z.infer<typeof machine>;
export type Element = z.infer<typeof element>;
export const loader = z.strictObject({
  type: z.literal('wheel-loader'),
  name: id.optional(),
  length: positive,
  bucketWidth: positive,
  articulation: num.min(0).max(55),
  features: z.array(z.enum(['hydraulic-lift', 'bucket-tilt', 'working-steering'])).optional(),
  detail: z.enum(['low', 'medium']).default('medium'),
  finishes,
  duration: positive.optional(),
});
export const plate = z.strictObject({
  type: z.literal('plate'),
  name: z.string().min(1).max(80),
  mm: size,
  pitch: positive,
  bore: positive,
});
export const revision = z.strictObject({
  type: z.literal('revise'),
  source: z.string().min(1),
  set: z.record(id, z.union([num, z.string().min(1)])),
});
export const load = z.strictObject({
  type: z.literal('pallet'),
  name: id.optional(),
  width: positive,
  depth: positive,
  runner: z.tuple([positive, positive]),
  deck: positive,
  boards: positive.int().min(2).max(64),
  runners: positive.int().min(2).max(64),
  inset: num.nonnegative().default(0),
  cargo: size,
  grid: z.tuple([positive.int(), positive.int()]).optional(),
  count: positive.int().max(150),
  gap: num.nonnegative().default(0),
  finishes,
});
export const lift = z.strictObject({
  type: z.literal('hydraulic-lift'),
  armLength: positive,
  liftDegrees: positive,
  duration: positive.optional(),
});
export const intent = z.discriminatedUnion('type', [plate, revision, load, lift, machine, loader]);
export type Intent = z.infer<typeof intent>;
export const round = (n: number) => Number(n.toFixed(6));
export type Node = Record<string, unknown>;

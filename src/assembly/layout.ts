import { z } from 'zod';
import { feature, partBox } from './bounds';
import { Box3, Euler, Vector3 } from 'three';
import { customAssembly } from '../agent/customAssembly';
const ref = z.string().regex(/^[a-zA-Z][\w-]{0,39}(?:\.[a-zA-Z][\w-]{0,39})?$/);
const vec = z.tuple([z.number(), z.number(), z.number()]);
const target = z.strictObject({
  to: ref,
  side: z.enum(['left', 'right', 'bottom', 'top', 'back', 'front']).optional(),
  gap: z.number().nonnegative().optional(),
  axes: z
    .string()
    .regex(/^[xyz]{1,3}$/)
    .optional(),
  offset: vec.optional(),
});
export const layout = z.strictObject({
  pins: z.record(ref, vec).optional(),
  place: z.record(ref, z.union([ref, target])).optional(),
});
export type Model = z.infer<typeof customAssembly>;
type Item = Model['parts'][number] | Model['joints'][number] | NonNullable<Model['groups']>[number];
export const xyz = (v: Vector3): [number, number, number] => [v.x, v.y, v.z];
const position = (item: Item) => ('pivot' in item ? item.pivot : item.position);
export function arrange(input: Model, spec: z.infer<typeof layout>) {
  const plan = layout.parse(spec),
    model = structuredClone(input);
  const items = new Map<string, Item>();
  for (const n of [...(model.groups ?? []), ...model.joints, ...model.parts]) items.set(n.id, n);
  function get(id: string) {
    const n = items.get(id);
    if (!n) throw Error('Unknown member: ' + id);
    return n;
  }
  function origin(item: Item): Vector3 {
    const p = new Vector3(...position(item));
    return item.parent ? p.add(origin(get(item.parent))) : p;
  }
  function under(child: Item, parent: Item): boolean {
    return child === parent || (!!child.parent && under(get(child.parent), parent));
  }
  function bounds(n: Item) {
    const box = new Box3();
    for (const part of model.parts) if (under(part, n)) box.union(partBox(part, origin(part)));
    return box;
  }
  const pins = new Map(Object.entries(plan.pins ?? {}));
  for (const key of pins.keys()) {
    if (!key.includes('.')) throw Error('Expected member.pin: ' + key);
    get(key.split('.')[0]);
  }
  function anchor(key: string) {
    const [id, label = 'origin'] = key.split('.'),
      n = get(id);
    const local = pins.get(key);
    const p = new Vector3();
    if (local) p.set(...local);
    else if (label !== 'origin' && label !== 'hub') return feature(bounds(n), label);
    if ('rotation' in n && n.rotation)
      p.applyEuler(new Euler(...(n.rotation.map((d) => (d * Math.PI) / 180) as [number, number, number])));
    return p.add(origin(n));
  }
  for (const [key, raw] of Object.entries(plan.place ?? {})) {
    const rule = typeof raw === 'string' ? { to: raw } : raw;
    const item = get(key.split('.')[0]);
    let source = key,
      destination = rule.to;
    const extra = new Vector3();
    if (rule.side) {
      if (key.includes('.') || rule.to.includes('.')) throw Error('Relative sides require member IDs');
      const faces = ['left', 'right', 'bottom', 'top', 'back', 'front'];
      const index = faces.indexOf(rule.side);
      source += '.' + faces[index ^ 1];
      destination += '.' + rule.side;
      extra.setComponent(index >> 1, (index % 2 ? 1 : -1) * (rule.gap ?? 0));
      if (rule.axes && !rule.axes.includes('xyz'[index >> 1])) throw Error('Relative axis excluded');
    } else if (rule.gap !== undefined) throw Error('Gap requires a side');
    const delta = anchor(destination)
      .sub(anchor(source))
      .add(extra)
      .add(new Vector3(...(rule.offset ?? [0, 0, 0])));
    if (rule.axes)
      for (const [i, axis] of [...'xyz'].entries()) if (!rule.axes.includes(axis)) delta.setComponent(i, 0);
    const next = xyz(new Vector3(...position(item)).add(delta));
    if ('pivot' in item) item.pivot = next;
    else item.position = next;
  }
  return customAssembly.parse(model);
}

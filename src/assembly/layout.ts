import { z } from 'zod';
import { feature, partBox } from './bounds';
import { Box3, Euler, Vector3 } from 'three';
import { customAssembly } from '../agent/customAssembly';
const ref = z.string().regex(/^[a-zA-Z][\w-]{0,39}(?:\.[a-zA-Z][\w-]{0,39})?$/);
const vec = z.tuple([z.number(), z.number(), z.number()]);
const target = z.strictObject({
  to: ref,
  mate: z
    .union([
      z.literal('fixed'),
      z.strictObject({ kind: z.enum(['hinge', 'slider']), axis: vec, keys: z.array(z.number()).min(2).max(32) }),
    ])
    .optional(),
  side: z.enum(['left', 'right', 'bottom', 'top', 'back', 'front']).optional(),
  gap: z.number().nonnegative().optional(),
  axes: z
    .string()
    .regex(/^[xyz]{1,3}$/)
    .optional(),
  offset: z.union([vec, z.number()]).optional(),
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
  const placements = new Map<string, [string, z.infer<typeof target>]>();
  for (const [key, raw] of Object.entries(plan.place ?? {})) {
    const id = key.split('.')[0];
    get(id);
    if (placements.has(id)) throw Error('Multiple placement rules: ' + id);
    placements.set(id, [key, typeof raw === 'string' ? { to: raw } : raw]);
  }
  const visiting = new Set<string>(),
    done = new Set<string>();
  const residuals: Array<() => void> = [];
  // A member depends on both its original parent frame and its target frame.
  function visit(id: string) {
    if (done.has(id)) return;
    if (visiting.has(id)) throw Error('Assembly dependency cycle: ' + [...visiting, id].join(' -> '));
    visiting.add(id);
    const item = get(id);
    if (item.parent) visit(item.parent);
    const placement = placements.get(id);
    if (placement) {
      const [key, rule] = placement;
      const destination = rule.to.split('.')[0];
      visit(destination);
      apply(key, rule);
    }
    visiting.delete(id);
    done.add(id);
  }
  function apply(key: string, rule: z.infer<typeof target>) {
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
    const offset = rule.offset;
    if (typeof offset === 'number') {
      const face = destination.split('.')[1];
      const k = ['left', 'right', 'bottom', 'top', 'back', 'front', 'leftMount', 'rightMount'].indexOf(face);
      if (k < 0 || pins.has(destination)) throw Error('Scalar offset requires a standard face or mount');
      const axis = k >= 6 ? 2 : k >> 1;
      extra.setComponent(axis, extra.getComponent(axis) + (k % 2 ? 1 : -1) * offset);
    } else if (offset) extra.add(new Vector3(...offset));
    const correction = () => {
      const delta = anchor(destination).sub(anchor(source)).add(extra);
      if (rule.axes)
        for (const [i, axis] of [...'xyz'].entries()) if (!rule.axes.includes(axis)) delta.setComponent(i, 0);
      return delta;
    };
    const delta = correction();
    residuals.push(() => {
      if (correction().length() > 1e-7) throw Error('Unsatisfied placement: ' + key);
    });
    const next = xyz(new Vector3(...position(item)).add(delta));
    if ('pivot' in item) item.pivot = next;
    else item.position = next;
    if (rule.mate) {
      if (!('dimensions' in item)) throw Error('Mate source must be a part');
      const other = get(destination.split('.')[0]);
      if (other === item) throw Error('Cannot mate to self');
      const parent = 'dimensions' in other ? other.parent : other.id;
      const point = anchor(source),
        world = origin(item),
        base = parent ? origin(get(parent)) : new Vector3();
      if (rule.mate === 'fixed') {
        item.parent = parent;
        item.position = xyz(world.sub(base));
      } else {
        const { kind, axis, keys } = rule.mate;
        const id = item.id + 'Mate';
        if (items.has(id)) throw Error('Duplicate mate ' + id);
        const joint: Model['joints'][number] = {
          id,
          parent,
          pivot: xyz(point.clone().sub(base)),
          axis,
          motion: kind === 'hinge' ? 'rotate' : 'translate',
          keys: keys.map((value, i) => ({ at: i / (keys.length - 1), value })),
        };
        items.set(id, joint);
        model.joints.push(joint);
        item.parent = id;
        item.position = xyz(world.sub(point));
      }
    }
  }
  for (const id of placements.keys()) visit(id);
  for (const verify of residuals) verify();
  return customAssembly.parse(model);
}

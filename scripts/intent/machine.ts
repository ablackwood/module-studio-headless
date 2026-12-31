import { type Machine, type Node } from './schema';
import { beam, instances } from './geometry';
import { hydraulic } from './hydraulics';
import { runningGear } from './gear';
const finishes = { paint: '#f2a91f', dark: '#273242', steel: '#657282', glass: '#397490', chrome: '#c9d4db' };
export function assemble(m: Machine) {
  const colors: Record<string, string> = { ...finishes, ...m.finishes };
  const joints = new Map<string, { at: number[]; parent?: string; keys: number[]; axis: string }>();
  const nodes: Node[] = [],
    components: Node = {},
    library: Node = {},
    rams: Node[] = [];
  for (const { item, side, name, parent, xyz } of instances(m)) {
    if (Array.isArray(item)) {
      const [key, role, at, size, shape, spread] = item;
      if (!Object.hasOwn(colors, role)) throw Error('Unknown finish ' + role);
      nodes.push({
        id: name(key),
        parent,
        color: colors[role],
        size,
        at: xyz(at),
        shape: shape === 'pin' ? 'cylinder' : shape,
        rot: shape === 'pin' ? [90, 0, 0] : undefined,
        spread,
      });
    } else if ('joint' in item) {
      const { joint: id, axis, keys, at } = item;
      joints.set(id, { parent, at, keys, axis });
      nodes.push({ id, at, axis, keys, parent });
    } else if ('bar' in item) nodes.push(beam(item, name(item.bar), parent, side, colors.paint));
    else if ('ram' in item)
      nodes.push(
        hydraulic(
          item,
          name(item.ram),
          parent,
          xyz(item.at),
          xyz(item.pin),
          joints,
          components,
          rams,
          colors,
        ),
      );
    else
      nodes.push(
        runningGear(
          item,
          name('rollers' in item ? item.rollers : item.axle),
          xyz(item.at),
          parent,
          library,
          components,
          colors.paint,
        ),
      );
  }
  return {
    recipe: { name: m.name, nodes, components, rig: rams.length ? { rams } : undefined },
    library,
    duration: m.duration ?? 6,
    animated: joints.size > 0 || m.blocks.some((b) => b.items.some((i) => 'axle' in i && i.roll)),
  };
}

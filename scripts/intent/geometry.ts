import { round, type Element } from './schema';
export function beam(
  b: Extract<Element, { bar: string }>,
  id: string,
  parent: string | undefined,
  side: number,
  color: string,
) {
  const [a, h, z] = b.from,
    [x, y, w] = b.to;
  const length = Math.hypot(x - a, y - h);
  if (w !== z || length < 1e-6) throw Error('Beam endpoints must be distinct and coplanar');
  return {
    id,
    parent,
    color,
    at: [round((a + x) / 2), round((y + h) / 2), side * z],
    size: [round(length + (b.overlap ?? 0)), ...b.section],
    rot: [0, 0, round((Math.atan2(y - h, x - a) * 180) / Math.PI)],
  };
}
import type { Machine } from './schema';
export function* instances(m: Machine) {
  for (let i = 0; i < m.blocks.length;) {
    const group = [m.blocks[i++]];
    if (group[0].pair) while (m.blocks[i]?.pair) group.push(m.blocks[i++]);
    for (const side of group[0].pair ? [-1, 1] : [1])
      for (const block of group) {
        const name = (s: string) =>
          block.pair
            ? s.includes('_side')
              ? s.replace('_side', side === 1 ? '1' : '0')
              : s + (side === 1 ? '1' : '0')
            : s;
        const xyz = ([x, y, z]: number[]) => [x, y, z * side];
        for (const item of block.items) {
          if (block.pair && 'joint' in item) throw Error('Declare separate joint frames before paired parts');
          yield { item, side, parent: block.parent, name, xyz };
        }
      }
  }
}

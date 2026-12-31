import type { Element, Node } from './schema';
type Gear = Extract<Element, { axle: string } | { rollers: string }>;
export function runningGear(
  item: Gear,
  id: string,
  at: number[],
  parent: string | undefined,
  library: Node,
  components: Node,
  paint: string,
) {
  if ('rollers' in item) {
    library.roller = { id: 'roller' };
    return { id, at, parent, use: 'roller', spread: ['x', item.count, item.span] };
  }
  const { span, diameter, width, shaft, roll, marker } = item;
  if (span <= width) throw Error('Overlapping wheels');
  const key = 'kit' + Object.keys(components).length;
  const tire = key + 'T',
    hub = key + 'A',
    wheel = key + 'W';
  library[tire] = { id: 'wheel', args: { diameter, width } };
  library[hub] = { id: 'axle', args: { span, diameter: shaft } };
  const nodes: Node[] = [];
  if (roll) nodes.push({ id: '$', keys: roll, axis: 'z' });
  nodes.push({ id: 'T', use: tire, parent: roll ? '$' : undefined });
  if (marker)
    nodes.push({
      id: 'stripe',
      at: marker[0],
      size: marker[1],
      color: paint,
      parent: roll ? '$' : undefined,
    });
  components[wheel] = { nodes };
  components[key] = {
    nodes: [
      { id: 'A', use: hub },
      ...[-1, 1].map((s, i) => ({ id: 'W' + i, use: wheel, at: [0, 0, (s * span) / 2] })),
    ],
  };
  return { id, at, parent, use: key };
}

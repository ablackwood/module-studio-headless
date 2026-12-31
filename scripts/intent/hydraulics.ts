import { round, type Element, type Node } from './schema';
export function hydraulic(
  r: Extract<Element, { ram: string }>,
  base: string,
  parent: string | undefined,
  at: number[],
  pin: number[],
  joints: Map<string, { at: number[]; parent?: string; axis: string; keys: number[] }>,
  components: Node,
  rams: Node[],
  colors: Record<string, string>,
) {
  const target = joints.get(r.target);
  if (!target || target.parent !== parent || target.axis !== 'z' || target.keys[0] !== 0)
    throw Error('Ram requires a sibling Z pivot starting at zero');
  const [x, y, z] = target.at.map((v, i) => round(v + pin[i] - at[i]));
  const span = Math.hypot(x, y);
  if (z || span < 1e-6 || r.bore <= r.rodDiameter || span > r.tube + r.rod)
    throw Error('Check ram plane, reach and diameters');
  const dir = [x / span, y / span, 0];
  const mid = (d: number) => dir.map((v) => round(v * d));
  const rot = [0, round((Math.atan2(y, x) * 180) / Math.PI - 90), 0];
  function cylinder(
    id: string,
    parent: string,
    at: number[],
    d: number,
    l: number,
    color: string,
    rotation = [90, 0, 0],
  ) {
    return { id, parent, shape: 'cylinder', at, size: [d, l, d], color, rot: rotation };
  }
  const use = 'actuator' + Object.keys(components).length;
  components[use] = {
    nodes: [
      { id: '$', keys: 'auto', axis: 'z' },
      cylinder('base', '$', [0, 0, 0], r.pinDiameter, r.baseWidth, colors.steel),
      cylinder('barrel', '$', mid(r.tube / 2), r.bore, r.tube, colors.paint, rot),
      { id: 'slide', parent: '$', keys: 'auto', motion: 'translate', axis: dir.map(round) },
      cylinder('rod', 'slide', mid(span - r.rod / 2), r.rodDiameter, r.rod, colors.chrome, rot),
      cylinder('eye', 'slide', [x, y, 0], r.pinDiameter, r.eyeWidth, colors.dark),
    ],
  };
  rams.push({ base, slide: base + 'slide', target: r.target, pin, stroke: r.stroke });
  return { id: base, use, at, parent };
}

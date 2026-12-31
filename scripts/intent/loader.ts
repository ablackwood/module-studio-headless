import { type Intent, type Machine, round } from './schema';
// Layout along +X. Overall rest length spans the rear frame through the cutting edge.
export function vehicle(p: Extract<Intent, { type: 'wheel-loader' }>): Machine {
  const { length: L, bucketWidth: w, articulation: a } = p;
  const enabled = (f: NonNullable<typeof p.features>[number]) => !p.features || p.features.includes(f);
  const l = (fraction: number) => round(L * fraction);
  const turn = enabled('working-steering') ? a : 0;
  const axle = {
    diameter: l(0.2),
    shaft: l(0.02),
    width: Math.min(w * 0.16, l(0.08)),
    span: w * 0.78,
    roll: [0, -90, -90, 0, 0],
  };
  const blocks: Machine['blocks'] = [
    {
      items: [
        ['body', 'paint', [l(-0.19), l(0.14), 0], [l(0.38), l(0.1), w * 0.61]],
        ['engine', 'dark', [l(-0.29), l(0.24), 0], [l(0.18), l(0.1), w * 0.55]],
        ['cab', 'glass', [l(-0.12), l(0.29), 0], [l(0.15), l(0.21), w * 0.47]],
        ['roof', 'dark', [l(-0.12), l(0.4), 0], [l(0.18), l(0.018), w * 0.54]],
        { axle: 'rear', at: [l(-0.24), l(0.1), 0], ...axle },
        { joint: 'steer', at: [0, 0, 0], axis: 'y', keys: [0, turn, turn, 0, 0] },
      ],
    },
    {
      parent: 'steer',
      items: [
        ['frame', 'paint', [l(0.12), l(0.14), 0], [l(0.24), l(0.09), w * 0.6]],
        { axle: 'front', at: [l(0.21), l(0.1), 0], ...axle },
        { joint: 'boom', at: [l(0.07), l(0.23), 0], axis: 'z', keys: [0, 24, 48, 24, 0] },
      ],
    },
    {
      parent: 'boom',
      pair: true,
      items: [
        {
          bar: 'arm',
          from: [0, 0, w * 0.27],
          to: [l(0.34), l(-0.16), w * 0.27],
          section: [l(0.036), l(0.025)],
        },
      ],
    },
    {
      parent: 'boom',
      items: [
        {
          joint: 'curl',
          at: [l(0.34), l(-0.16), 0],
          axis: 'z',
          keys: enabled('bucket-tilt') ? [0, -15, -65, -15, 0] : [0, 0, 0, 0, 0],
        },
      ],
    },
    {
      parent: 'curl',
      items: [
        ['back', 'dark', [0, 0, 0], [l(0.02), l(0.14), w]],
        ['floor', 'dark', [l(0.105), l(-0.06), 0], [l(0.21), l(0.02), w]],
      ],
    },
    {
      parent: 'curl',
      pair: true,
      items: [['cheek', 'dark', [l(0.09), 0, w * 0.48], [l(0.18), l(0.12), w * 0.04], 'wedge']],
    },
  ];
  if (p.detail === 'medium')
    blocks[5].items.push(['edge', 'steel', [l(0.19), l(-0.059), 0], [l(0.04), l(0.022), w]]);
  if (enabled('hydraulic-lift'))
    blocks.push({
      parent: 'steer',
      pair: true,
      items: [
        {
          ram: 'lift',
          at: [l(0.06), l(0.12), w * 0.27],
          target: 'boom',
          pin: [l(0.17), l(-0.08), w * 0.27],
          stroke: l(0.18),
          tube: l(0.16),
          rod: l(0.16),
          bore: l(0.023),
          pinDiameter: l(0.03),
          baseWidth: l(0.04),
          eyeWidth: l(0.04),
          rodDiameter: l(0.014),
        },
      ],
    });
  return {
    type: 'machine',
    name: p.name ?? 'wheel-loader',
    blocks,
    finishes: p.finishes,
    duration: p.duration,
  };
}

import { Euler } from 'three';
import { cyl, entry, part, count, teeth, steel, amber, dark, requireFit } from './parts';
const add = entry('industrial');
export const industrial = [
  add(
    'roller',
    'Indexed roller around Z with rotation indicator',
    { diameter: 0.54, width: 0.42, turn: 90 },
    ({ diameter: d, width: w, turn: t }) => [
      { id: '$', axis: [0, 0, 1], keys: [0, t, t, 0, 0] },
      cyl('rim', d, w, [0, 0, 0], steel, [90, 0, 0], '$'),
      part(
        'mark',
        [(d * 10) / 27, (d * 2.5) / 27, (w * 22) / 21],
        [(d * 7) / 36, 0, 0],
        amber,
        undefined,
        'box',
        '$',
      ),
    ],
  ),
  add(
    'conveyor',
    'Roller conveyor with rails',
    { length: 3, width: 0.8, rollers: 12, diameter: 0.16 },
    ({ length: l, width: w, rollers: n, diameter: d }) => {
      count(n, 64, 2);
      requireFit(d < l / n, 'Rollers intersect');
      return [
        ...[-1, 1].map((s, i) => part('rail' + i, [l, d, 0.25 * d], [0, 0, s * (w / 2 + 0.125 * d)], amber)),
        ...Array.from({ length: n }, (_, i) =>
          cyl('roll' + i, d, w, [l * ((i + 0.5) / n - 0.5), d * 0.2, 0], steel, [90, 0, 0]),
        ),
      ];
    },
  ),
  add(
    'tank',
    'Upright storage tank with inspection hatch',
    { diameter: 2, height: 4 },
    ({ diameter: d, height: h }) => [
      cyl('tank', d, h),
      cyl('lid', 0.35 * d, 0.05 * d, [0, 0.5 * h + 0.025 * d, 0], dark),
    ],
  ),
  add(
    'hopper',
    'Conical hopper and outlet',
    { diameter: 2, height: 1.6, outlet: 0.3 },
    ({ diameter: d, height: h, outlet: w }) => {
      requireFit(w < d, 'Outlet exceeds hopper');
      return [
        part('funnel', [d, h, d], [0, 0, 0], steel, [180, 0, 0], 'cone'),
        cyl('neck', w, (h * w) / d, [0, -0.5 * h, 0], dark),
      ];
    },
  ),
  add(
    'auger',
    'Screw conveyor flight around Y',
    { diameter: 0.4, length: 2, turns: 4 },
    ({ diameter: d, length: l, turns: t }) => {
      const n = count(t, 7) * 12;
      return [
        cyl('shaft', d * 0.2, l, [0, 0, 0], dark),
        ...Array.from({ length: n }, (_, i) => {
          const a = (i * Math.PI) / 6;
          const e = new Euler(-Math.atan2(l / t, Math.PI * d * 0.58), -a, 0, 'YXZ').reorder('XYZ');
          return part(
            'blade' + i,
            [0.42 * d, (0.03 * l) / t, 0.29 * d],
            [0.29 * d * Math.cos(a), l * ((i + 0.5) / n - 0.5), 0.29 * d * Math.sin(a)],
            steel,
            [(e.x * 180) / Math.PI, (e.y * 180) / Math.PI, (e.z * 180) / Math.PI],
          );
        }),
      ];
    },
  ),
  add(
    'motor',
    'Electric motor with output spindle',
    { diameter: 0.35, length: 0.5 },
    ({ diameter: d, length: l }) => [
      cyl('case', d, l, [0, 0, 0], dark),
      cyl('shaft', d * 0.2, l * 0.3, [0, 0.65 * l, 0]),
      part('terminal', [0.4 * d, 0.4 * l, 0.3 * d], [0, 0, 0.55 * d], amber),
    ],
  ),
  add(
    'sprocket',
    'Toothed drive wheel with boss',
    { diameter: 0.28, thickness: 0.02, teeth: 18 },
    ({ diameter: d, thickness: h, teeth: n }) => [
      cyl('rim', d, h),
      cyl('hub', 0.3 * d, 2 * h, [0, 0, 0], dark),
      ...teeth(d, h, n),
    ],
  ),
];

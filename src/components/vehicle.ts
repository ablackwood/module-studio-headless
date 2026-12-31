import { cyl, entry, requireFit, part, link, helix, ring, count, steel, dark, amber, rubber } from './parts';
const add = entry('vehicle');
const wheel = { diameter: 0.8, width: 0.24 };
export const vehicle = [
  ...['wheel', 'tire'].map((id) =>
    add(id, 'Road ' + id + ' around Z', wheel, ({ diameter: d, width: w }) => {
      requireFit(2 * w < d, 'Tire too wide');
      return [
        part('rubber', [d, d, w], [0, 0, 0], rubber, undefined, 'torus'),
        ...(id === 'wheel'
          ? [
              cyl('rim', d - 1.9 * w, w * 0.85, [0, 0, 0], steel, [90, 0, 0]),
              cyl('hub', 0.4 * (d - 1.9 * w), w, [0, 0, 0], dark, [90, 0, 0]),
            ]
          : []),
      ];
    }),
  ),
  add('axle', 'Live axle with differential', { span: 2, diameter: 0.1 }, ({ span: l, diameter: d }) => [
    cyl('shaft', d, l, [0, 0, 0], steel, [90, 0, 0]),
    part('diff', [3 * d, 3 * d, 3 * d], [0, 0, 0], dark, undefined, 'sphere'),
  ]),
  add(
    'tracks',
    'Crawler belt with end drums',
    { spacing: 2, diameter: 0.6, width: 0.4, shoes: 12 },
    ({ spacing: l, diameter: d, width: w, shoes: n }) => {
      count(n, 36, 3);
      return [-1, 1].flatMap((s, j) => [
        cyl('drum' + j, d, w, [(s * l) / 2, 0, 0], rubber, [90, 0, 0]),
        ...Array.from({ length: n }, (_, i) =>
          part(
            'pad' + j + '_' + i,
            [(l / n) * 0.96, 0.08 * d, w],
            [((i + 0.5) * l) / n - l / 2, s * 0.54 * d, 0],
            dark,
          ),
        ),
        ...Array.from({ length: 10 }, (_, i) => {
          const a = ((i + 0.5) * Math.PI) / 10;
          return part(
            'end' + j + '_' + i,
            [0.16 * d, 0.08 * d, w],
            [s * (l / 2 + 0.54 * d * Math.sin(a)), 0.54 * d * Math.cos(a), 0],
            dark,
            [0, 0, -s * (i + 0.5) * 18],
          );
        }),
      ]);
    },
  ),
  add(
    'suspension',
    'Coil-over damper',
    { height: 0.4, diameter: 0.12, turns: 4 },
    ({ height: h, diameter: d, turns: n }) => [
      ...helix(d, h, d * 0.08, n),
      cyl('damper', 0.5 * d, 0.65 * h, [0, -0.175 * h, 0], dark),
      cyl('rod', 0.2 * d, 0.35 * h, [0, 0.325 * h, 0]),
    ],
  ),
  add(
    'hydraulic-cylinder',
    'Telescoping ram with two mounting eyes and linear stroke',
    { length: 0.6, diameter: 0.12, rod: 0.056, stroke: 0.4 },
    ({ length: l, diameter: d, rod: r, stroke: s }) => {
      requireFit(r < 0.8 * d && s + d <= l, 'Rod or stroke exceeds barrel clearance');
      return [
        ...ring('barrel', d, 0.8 * d, l, 16, amber),
        cyl('base', d, 0.1 * d, [0, -l / 2, 0], dark),
        part('fixedEye', [d, d, 0.25 * d], [0, -l / 2 - 0.5 * d, 0], steel, undefined, 'torus'),
        { id: 'slide', motion: 'translate', axis: [0, 1, 0], keys: [0, s, 0], at: [0, l / 2, 0] },
        cyl('piston', 0.78 * d, 0.25 * d, [0, -s - 0.3 * d, 0], dark, undefined, 'slide'),
        cyl('rod', r, s + 0.55 * d, [0, -s / 2 - 0.025 * d, 0], '#c9d4db', undefined, 'slide'),
        part('movingEye', [d, d, 0.25 * d], [0, 0.7 * d, 0], steel, undefined, 'torus', 'slide'),
      ];
    },
  ),
  add(
    'steering-linkage',
    'Tie rod and two steering arms',
    { span: 1.4, arm: 0.2, stock: 0.04 },
    ({ span: l, arm: a, stock: t }) => [
      link('tie', [-l / 2, 0, 0], [l / 2, 0, 0], t, steel, true),
      ...[-1, 1].map((s, i) => link('arm' + i, [(s * l) / 2, 0, 0], [s * (l / 2 + a * 0.35), 0, a], t, dark)),
    ],
  ),
];

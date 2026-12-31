import { entry, cyl, part, requireFit, helix, ring, teeth, amber, dark } from './parts';
const add = entry('hardware');
export const hardware = [
  add(
    'bolt',
    'Plain shank and hex head, Y axis',
    { diameter: 0.012, length: 0.06, head: 0.02, height: 0.008 },
    ({ diameter: d, length: l, head: w, height: h }) => {
      requireFit(w > d, 'Head must exceed shank');
      return [
        cyl('shank', d, l, [0, -l / 2, 0]),
        ...[0, 60, 120].map((a) =>
          part('head' + a, [w, h, w / Math.sqrt(3)], [0, h / 2, 0], undefined, [0, a, 0]),
        ),
      ];
    },
  ),
  add('nut', 'Hex nut with clear bore', { outer: 0.02, bore: 0.012, height: 0.01 }, (p) =>
    ring('flat', p.outer, p.bore, p.height, 6),
  ),
  add('washer', 'Flat washer with clear bore', { outer: 0.024, bore: 0.013, height: 0.002 }, (p) =>
    ring('rim', p.outer, p.bore, p.height),
  ),
  add(
    'bearing',
    'Ball bearing with inner and outer races',
    { outer: 0.12, bore: 0.05, width: 0.03, balls: 10 },
    ({ outer: d, bore: b, width: w, balls: n }) => {
      const t = (d - b) / 6;
      requireFit(
        t > 0 && Number.isInteger(n) && n >= 3 && n <= 24 && ((2 * (b + d)) / 4) * Math.sin(Math.PI / n) > t,
        'Invalid bearing geometry',
      );
      const size = Math.min(w, t);
      return [
        ...ring('inner', b + 2 * t, b, w, 16, dark),
        ...ring('outer', d, d - 2 * t, w),
        ...Array.from({ length: n }, (_, i) => {
          const a = (i * 2 * Math.PI) / n;
          return part(
            'ball' + i,
            [size, size, size],
            [((b + d) / 4) * Math.cos(a), 0, ((b + d) / 4) * Math.sin(a)],
            amber,
            undefined,
            'sphere',
          );
        }),
      ];
    },
  ),
  add('gear', 'Spur gear with rectangular teeth', { diameter: 0.18, width: 0.025, teeth: 16, bore: 0.04 }, (p) => [
    ...ring('web', p.diameter, p.bore, p.width),
    ...teeth(p.diameter, p.width, p.teeth),
  ]),
  add('spring', 'Helical compression spring', { diameter: 0.08, length: 0.2, wire: 0.01, turns: 4 }, (p) =>
    helix(p.diameter, p.length, p.wire, p.turns),
  ),
];

import { entry, requireFit, part, link, count, steel, dark } from './parts';
const add = entry('structure');
const dims = { width: 0.16, height: 0.26, thickness: 0.012, length: 2 };
export const structure = [
  ...(['beam', 'channel', 'angle', 'tube'] as const).map((kind, i) =>
    add(
      kind,
      ['I-beam', 'C-channel', 'Angle iron', 'Rectangular tubing'][i] + ' along X',
      dims,
      ({ length: l, width: w, height: h, thickness: t }) => {
        requireFit(2 * t < Math.min(w, h), 'Wall exceeds section');
        const offset = (w - t) / 2;
        return [
          part('bottom', [l, t, w], [0, (t - h) / 2, 0]),
          ...(kind === 'angle' ? [] : [part('top', [l, t, w], [0, (h - t) / 2, 0])]),
          part(
            'web',
            [l, h - (kind === 'angle' ? t : 2 * t), t],
            [0, kind === 'angle' ? t / 2 : 0, kind === 'beam' ? 0 : -offset],
          ),
          ...(kind === 'tube' ? [part('side', [l, h - 2 * t, t], [0, 0, offset])] : []),
        ];
      },
    ),
  ),
  add(
    'truss',
    'Warren truss with parallel chords',
    { span: 4, height: 0.7, bays: 6, stock: 0.05 },
    ({ span: l, height: h, bays: n, stock: t }) => {
      count(n, 30);
      requireFit(t < Math.min(l / n, h) / 2, 'Stock exceeds truss spacing');
      const step = l / n;
      return [
        part('lower', [l, t, t]),
        part('upper', [Math.max(t, l - step), t, t], [0, h, 0]),
        ...Array.from({ length: n * 2 }, (_, i) =>
          link(
            'brace' + i,
            [(i * step) / 2 - l / 2, (i % 2) * h, 0],
            [((i + 1) * step) / 2 - l / 2, ((i + 1) % 2) * h, 0],
            t,
          ),
        ),
      ];
    },
  ),
  add(
    'bracket',
    'Gusseted right-angle support',
    { reach: 0.3, height: 0.25, width: 0.08, stock: 0.01 },
    ({ reach: l, height: h, width: w, stock: t }) => {
      requireFit(2 * t < Math.min(l, h, w), 'Stock exceeds bracket');
      return [
        part('foot', [l, t, w], [l / 2, t / 2, 0]),
        part('back', [t, h - t, w], [t / 2, (h + t) / 2, 0]),
        part(
          'gusset',
          [(l - t) * 0.7, (h - t) * 0.7, t],
          [t + (l - t) * 0.35, t + (h - t) * 0.35, 0],
          steel,
          undefined,
          'wedge',
        ),
      ];
    },
  ),
  add(
    'stairs',
    'Straight stairs with twin stringers',
    { rise: 0.18, run: 0.26, width: 1, steps: 8, stock: 0.04 },
    ({ rise: h, run: l, width: w, steps: n, stock: t }) => {
      count(n, 32, 2);
      requireFit(t < Math.min(h, l, w / 3), 'Invalid tread section');
      return [
        ...Array.from({ length: n }, (_, i) =>
          part('step' + i, [l, t, w], [(i + 0.5) * l, (i + 1) * h - t / 2, 0]),
        ),
        ...[-1, 1].map((s, i) =>
          link(
            'rail' + i,
            [0, h / 2 - 1.5 * t, (s * (w - t)) / 2],
            [n * l, (n + 0.5) * h - 1.5 * t, (s * (w - t)) / 2],
            t,
            dark,
          ),
        ),
      ];
    },
  ),
];

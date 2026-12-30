import type { CadSketch, SketchPoint } from '../cad/types';
import type { PlateBinding } from './types';
import { PartError } from './partSpec';

export function plateExpressions(p: PlateBinding) {
  return [p.width, p.height, ...p.holes.flatMap((h) => [h.x, h.y, h.diameter])];
}
export function plateSketch(p: PlateBinding, depth: number): CadSketch {
  const w = p.width.value / 2,
    h = p.height.value / 2;
  const keys = new Set([p.key]);
  function size(value: number, path: string) {
    if (value < 1e-5 || value > 10) throw new PartError('INVALID_SIZE', path, 'Expected 0.01–10000 mm.');
  }
  size(2 * w, 'features[0].width');
  size(2 * h, 'features[0].height');
  size(depth, 'features[0].depth');
  const corners: SketchPoint[] = [
    [w, -h],
    [w, h],
    [-w, h],
    [-w, -h],
  ];
  return {
    version: 1,
    closed: true,
    plane: { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0] },
    start: [-w, -h],
    segments: corners.map((end, i) => ({ id: p.key + '-edge-' + i, kind: 'line', end })),
    holes: p.holes.map((hole, i) => {
      const path = 'features[' + (i + 1) + ']',
        { key } = hole;
      if (keys.has(key)) throw new PartError('DUPLICATE_KEY', path + '.key', 'Feature keys must be unique.');
      keys.add(key);
      const x = hole.x.value,
        y = hole.y.value,
        r = hole.diameter.value / 2;
      size(2 * r, path + '.diameter');
      for (const [axis, value, extent] of [
        ['x', x, w],
        ['y', y, h],
      ] as const) {
        const limit = extent - r - 1e-7;
        if (Math.abs(value) >= limit)
          throw new PartError(
            'HOLE_OUTSIDE_PLATE',
            path + '.' + axis,
            limit > 0
              ? 'Center must lie within ±' + Number((1000 * limit).toFixed(8)) + ' mm (exclusive).'
              : 'Bore does not fit the plate.',
          );
      }
      for (const other of p.holes.slice(0, i))
        if (Math.hypot(x - other.x.value, y - other.y.value) <= r + other.diameter.value / 2 + 1e-7)
          throw new PartError('HOLES_INTERSECT', path, 'Bore touches or intersects ' + other.key + '.');
      return {
        closed: true,
        start: [x + r, y],
        segments: [
          { id: key + '-lower', kind: 'arc', via: [x, y - r], end: [x - r, y] },
          { id: key + '-upper', kind: 'arc', via: [x, y + r], end: [x + r, y] },
        ],
      };
    }),
  };
}

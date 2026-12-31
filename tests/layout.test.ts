import { it, expect } from 'vitest';
import { compileProcedural } from '../src/agent/procedural';
import type { layout } from '../src/assembly/layout';
import type { z } from 'zod';
const nodes = [
  { id: 'axle', at: [1, 0, 0], size: [0.1, 0.1, 2] },
  { id: 'wheel', size: [1, 1, 0.3] },
];
const solve = (layout: z.infer<typeof layout>) => compileProcedural({ name: 'test', nodes, layout });
it('places named local attachment points with an offset', () => {
  const model = solve({
    pins: { 'axle.mount': [0, 0, 1] },
    place: { 'wheel.hub': { to: 'axle.mount', offset: [0, 0, 0.02] } },
  });
  expect(model.parts[1].position).toEqual([1, 0, 1.02]);
  expect(() => solve({ place: { wheel: 'axle.missing' } })).toThrow(/Unknown pin/);
});

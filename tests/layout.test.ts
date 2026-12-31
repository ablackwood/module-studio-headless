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
it('aligns faces, edges and centers against rotated bounds', () => {
  expect(solve({ place: { 'wheel.bottom-left': 'axle.top-right' } }).parts[1].position).toEqual([1.55, 0.55, 0]);
  const result = compileProcedural({
    name: 'test',
    nodes: [{ ...nodes[0], rot: [90, 0, 0] }, nodes[1]],
    layout: { place: { 'wheel.bottom': { to: 'axle.top', axes: 'y' } } },
  });
  expect(result.parts[1].position).toEqual([0, 1.5, 0]);
  expect(solve({ place: { 'wheel.center': 'axle.center' } }).parts[1].position).toEqual([1, 0, 0]);
});
it('keeps relative gaps after a dimension changes', () => {
  const layout = { place: { wheel: { to: 'axle', side: 'front', gap: 0.02 } } };
  for (const length of [2, 3]) {
    const m = compileProcedural({
      name: 'rig',
      nodes: [{ ...nodes[0], size: [0.1, 0.1, length] }, nodes[1]],
      layout,
    });
    expect(m.parts[1].position[2]).toBeCloseTo(length / 2 + 0.17);
  }
});

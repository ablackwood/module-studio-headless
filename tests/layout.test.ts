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
it('builds real hinge and slider joints around the chosen point', () => {
  for (const kind of ['hinge', 'slider'] as const) {
    const r = solve({
      place: { 'wheel.left': { to: 'axle.rightMount', mate: { kind, axis: [0, 0, 1], keys: [0, 1, 0] } } },
    });
    expect(r.joints[0].motion).toBe(kind === 'hinge' ? 'rotate' : 'translate');
    expect(r.joints[0].pivot).toEqual([1, 0, 1]);
    expect(r.parts[1].position).toEqual([0.5, 0, 0]);
    expect(r.parts[1].parent).toEqual('wheelMate');
  }
  expect(() =>
    solve({ place: { wheel: { to: 'axle', mate: { kind: 'hinge', axis: [0, 0, 0], keys: [0, 1] } } } }),
  ).toThrow();
});
it('distributes symmetrically by span or clear gap, including singletons', () => {
  const spread = (n: number, extent: unknown) =>
    compileProcedural({ name: 'row', nodes: [{ ...nodes[1], spread: ['x', n, extent] }] }).parts.map(
      (p) => p.position[0],
    );
  expect(spread(3, 4)).toEqual([-2, 0, 2]);
  expect(spread(2, { gap: 0.2 })).toEqual([-0.6, 0.6]);
  expect(spread(1, 3)).toEqual([0]);
  expect(() => spread(2, { gap: -1 })).toThrow();
});
import { clearance } from '../src/assembly/clearance';
it('checks motion, bounds uncertainty, exclusions and contact', () => {
  const model = compileProcedural({
    name: 'slider',
    nodes: [
      { id: 'travel', axis: [1, 0, 0], motion: 'translate', keys: [0, 2, 0] },
      { id: 'shoe', size: [1, 1, 1], parent: 'travel' },
      { id: 'stop', at: [2, 0, 0], size: [1, 1, 1] },
    ],
  });
  expect(clearance(model, { poses: [0, 0.25, 0.5, 1] })).toMatchObject({
    checked: 4,
    total: 1,
    interferences: 1,
    issues: [{ time: 0.5 }],
  });
  expect(clearance(model, { minimum: 1.1 }).total).toBe(1);
  expect(clearance(model, { poses: [0.5], exclude: [['stop', 'shoe']] }).total).toBe(0);
  model.parts[0].shape = 'cylinder';
  expect(clearance(model, { poses: [0.5] }).issues[0].kind).toBe('possible');
  expect(() => clearance(model, { pairs: [['missing', 'shoe']] })).toThrow();
});
it('orders chained placements and rejects cycles and duplicate drivers before mutation', () => {
  const parts = [...nodes, { id: 'cap', size: [0.1, 0.1, 0.1] }];
  const r = compileProcedural({
    name: 'stack',
    nodes: parts,
    layout: { place: { cap: 'wheel.front', wheel: 'axle.front' } },
  });
  expect(r.parts[2].position).toEqual([1, 0, 1.15]);
  expect(() => solve({ place: { wheel: 'axle', axle: 'wheel' } })).toThrow(/cycle/);
  expect(() => solve({ place: { wheel: 'axle', 'wheel.left': 'axle' } })).toThrow(/Multiple/);
});

import { it, expect } from 'vitest';
import { compileProcedural } from '../src/agent/procedural';
const part = (parent: string) => ({ id: parent + 'Mesh', parent, size: [0.1, 0.1, 0.1] });
const rig = (nodes: unknown[], control: unknown = {}) =>
  compileProcedural({ name: 'machine', nodes, ...(control as object) });
it('expands concise joints to native keyframes and validates travel', () => {
  const j = rig([{ id: 'spin', axis: 'z', keys: 90 }, part('spin')]).joints[0];
  expect(j.axis).toEqual([0, 0, 1]);
  expect(j.keys.map((k) => k.value)).toEqual([0, 90, 0]);
  expect(() => rig([{ id: 'lift', axis: 'y', motion: 'translate', keys: 101 }, part('lift')])).toThrow();
});
it('computes an attachment pivot in the parent frame', () => {
  const model = rig(
    [
      { id: 'carrier', group: true, at: [1, 2, 0] },
      { id: 'shaft', size: [1, 1, 2], at: [2, 0, 0] },
      { id: 'hinge', parent: 'carrier', axis: 'y', keys: 75 },
      part('hinge'),
    ],
    { layout: { pins: { 'shaft.eye': [0.4, 0, 0] } }, rig: { pivots: { hinge: 'shaft.eye' } } },
  );
  expect(model.joints[0].pivot).toEqual([1.4, -2, 0]);
});

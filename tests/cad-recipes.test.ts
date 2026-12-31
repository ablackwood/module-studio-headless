import { it, expect } from 'vitest';
import { plateInput, plateSpec } from '../src/engineering/compact';
import { compilePart } from '../src/engineering/compilePart';
const plate = {
  name: 'test',
  mm: { width: 80, height: 30, depth: '0.25 in' },
  size: ['width', 'height', 'depth'],
};
const compile = (data: unknown) =>
  compilePart(plateSpec(plateInput.parse(data)), { version: 1, parametersById: {}, bindings: [] });
it('binds named dimensions and refuses formulas in literal inputs', () => {
  expect(() => compile(plate)).not.toThrow();
  expect(() => compile({ ...plate, mm: { ...plate.mm, width: 'height*2' } })).toThrow(/literal/);
});
it('resolves forward references and blocks cycles, missing dependencies and unit mistakes', () => {
  const job = { ...plate, size: ['twice', 'height', 'depth'] };
  expect(() => compile({ ...job, derive: { twice: 'half * 4', half: 'width/2' } })).not.toThrow();
  for (const twice of ['twice+width', 'absent', 'width * height'])
    expect(() => compile({ ...job, derive: { twice } })).toThrow();
});
import { StudioRuntime } from '../scripts/mcp-runtime';
it('requires a zero-DOF solution on request and preserves draft solving', async () => {
  const rt = new StudioRuntime();
  const sketch = {
    version: 1,
    plane: { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0] },
    closed: true,
    start: [0, 0],
    segments: [
      [0.05, 0],
      [0.05, 0.03],
      [0, 0.03],
      [0, 0],
    ].map((end, i) => ({ id: 's' + i, kind: 'line', end })),
  };
  const constraints = sketch.segments.map(({ id, end }) => ({
    kind: 'fixed',
    id: 'c' + id,
    point: { entityId: id, point: 'end' },
    position: end,
  }));
  const solve = (n: number, strict = true) =>
    rt.request('solveSketch', {
      sketch: { ...sketch, constraints: constraints.slice(0, n) },
      requireFullyConstrained: strict,
    });
  expect(await solve(4)).toMatchObject({ ok: true, result: { degreesOfFreedom: 0 } });
  expect(await solve(3)).toMatchObject({ ok: false, code: 'SKETCH_NOT_FULLY_CONSTRAINED' });
  expect(await solve(3, false)).toMatchObject({ ok: true });
  expect(rt.agentSnapshot().revision).toBe(0);
});

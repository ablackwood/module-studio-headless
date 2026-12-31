import { it, expect } from 'vitest';
import { compileProcedural } from '../src/agent/procedural';
const build = (nodes: unknown[], opts = {}) => compileProcedural({ name: 'fixture', nodes, ...opts });
const box = { id: 'box', size: [1, 1, 1] };
it('resolves forward dependencies and rejects invalid or unsafe expressions', () => {
  expect(build([{ ...box, size: ['span', 1, 1] }], { vars: { span: 'w*2', w: 0.3 } }).parts[0].dimensions[0]).toBe(
    0.6,
  );
  for (const bad of ['missing', '1/0', 'process.exit()', '1 mm', -1])
    expect(() => build([{ ...box, size: [bad, 1, 1] }])).toThrow();
  expect(() => build([box], { vars: { a: 'b', b: 'a' } })).toThrow(/Cyclic/);
});

it('uses linear vectors and partial X-Z-Y grids with stable identities', () => {
  const { parts } = build([
    { ...box, grid: { count: 2, step: [2, 1, -1] } },
    { ...box, id: 'brick', grid: { count: [2, 3, 2], step: [1, 3, 2], take: 5 } },
  ]);
  expect(parts[1].position).toEqual([2, 1, -1]);
  expect(parts[6]).toMatchObject({ id: 'brick4', position: [0, 3, 0] });
  for (const n of [0, 1.1, 97, 1e8])
    expect(() => build([{ ...box, grid: { count: n, step: [1, 0, 0] } }])).toThrow();
});

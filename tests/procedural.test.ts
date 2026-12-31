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

it('distributes parts around right-handed axes with optional angular step and rotation expressions', () => {
  const ring = build([
    { ...box, at: [0, 2, 0], rot: [0, 'angle', 0], radial: { count: 4, radius: 2, axis: 'y' } },
  ]);
  expect(ring.parts[1].position[2]).toBeCloseTo(-2);
  expect(ring.parts[1].rotation).toEqual([0, 90, 0]);
  expect(ring.parts[3].position[2]).toBeCloseTo(2);
  const arc = build([{ ...box, radial: { axis: 'x', count: 2, start: 90, step: -90, radius: 1 } }]);
  expect(arc.parts[0].position[2]).toBeCloseTo(1);
  expect(arc.parts[1].position[1]).toBeCloseTo(1);
  expect(() => build([{ ...box, radial: { count: 3, radius: 0 } }])).toThrow();
});
import { readFileSync } from 'node:fs';
for (const name of ['pallet', 'excavator']) {
  const read = (dir: string) =>
    JSON.parse(readFileSync('benchmarks/' + dir + '/' + name + '.json', 'utf8'))[0].args.recipe;
  const orig = read('workflows');
  const spec = read('procedural');
  it('matches every authored ' + name + ' body, finish and motion key', () => {
    const canonical = (x: unknown) =>
      JSON.parse(JSON.stringify(x, (_, v) => (typeof v === 'number' ? Number(v.toFixed(8)) : v)));
    const result = compileProcedural(spec);
    const sort = (items: { id: string }[]) => items.slice().sort((a, b) => a.id.localeCompare(b.id));
    expect(result.name).toEqual(orig.name);
    expect(canonical(sort(result.parts))).toEqual(canonical(sort(orig.parts)));
    expect(canonical(sort(result.joints))).toEqual(canonical(sort(orig.joints)));
  });
}

import { Euler, Vector3 } from 'three';
it('reflects a rotated asymmetric wedge with right-handed rotations and named copies', () => {
  for (const axis of ['x', 'y', 'z'] as const) {
    const [part, copy] = build([
      { ...box, shape: 'wedge', at: [1, 2, 3], rot: [17, 42, -28], mirror: { axis, plane: 0.5, id: 'other' } },
    ]).parts;
    expect(copy.id).toBe('other');
    const point = (p: typeof part, z: number) => {
      const [x, y, w] = p.rotation!.map((n) => (n * Math.PI) / 180);
      return new Vector3(0.5, -0.5, z).applyEuler(new Euler(x, y, w)).add(new Vector3(...p.position));
    };
    const expected = point(part, 0.5);
    expected[axis] = 1 - expected[axis];
    expect(point(copy, -0.5).distanceTo(expected)).toBeLessThan(1e-8);
  }
  expect(() => build([{ ...box, mirror: { axis: 'x', id: 'box' } }])).toThrow(/Duplicate/);
});
it('drops grid accumulation noise without rounding authored high precision positions', () => {
  const p = build([{ ...box, at: [-0.5, 0.123456789012345, 0], grid: { count: 4, step: [0.2, 0, 0] } }]);
  expect(p.parts[3].position).toEqual([0.1, 0.123456789012345, 0]);
});

it('bounds index loops, evaluates conditions before geometry and preserves skipped IDs', () => {
  const node = {
    ...box,
    loop: { as: 'k', count: 4, start: 3, step: -1 },
    size: ['1/k', 1, 1],
    when: ['k', '>', 0],
  };
  const { parts } = build([node]);
  expect(parts.map((p) => p.id)).toEqual(['box0', 'box1', 'box2']);
  expect(parts[2].dimensions[0]).toBe(1);
  expect(() => build([{ ...node, loop: { count: 50000 } }])).toThrow(/Count/);
  expect(() => build([node], { vars: { k: 1 } })).toThrow(/already bound/);
});

it('builds reusable components with scoped arguments, offsets and independent names', () => {
  const components = {
    pin: {
      inputs: { diameter: 0.1 },
      nodes: [{ id: 'shaft', shape: 'cylinder', size: ['diameter', 0.5, 'diameter'], at: [0, 1, 0.1] }],
    },
  };
  const instance = {
    id: 'side',
    use: 'pin',
    args: { diameter: '(i+1)*.2' },
    grid: { count: 2, step: [1, 0, 0] },
    mirror: { axis: 'z', id: 'opposite' },
  };
  const result = build([instance], { components });
  expect(result.parts).toHaveLength(4);
  expect(result.parts[3]).toMatchObject({
    id: 'opposite1shaft',
    dimensions: [0.4, 0.5, 0.4],
    position: [1, 1, -0.1],
  });
  expect(() => build([{ ...instance, args: { bad: 3 } }], { components })).toThrow(/Undeclared/);
  expect(() => build([instance])).toThrow(/Unknown component/);
  expect(() => build([instance, instance], { components })).toThrow(/Duplicate/);
});

it('mirrors nested groups and both kinds of joints in local space', () => {
  const components = {
    pin: {
      nodes: [
        { id: '$', axis: [1, 0, 0], keys: [0, 90, 0], at: [0.2, 0, 0] },
        { id: 'slide', motion: 'translate', axis: [1, 0, 0], keys: [0, 0.5], parent: '$' },
        { ...box, parent: 'slide', at: [0.5, 0, 0] },
      ],
    },
    frame: {
      nodes: [
        { id: 'root', group: true },
        { id: 'joint', use: 'pin', parent: 'root', at: [1, 0, 0] },
      ],
    },
  };
  const s = build([{ id: 'a', at: [2, 0, 0], use: 'frame', mirror: { axis: 'x', id: 'b' } }], { components });
  expect(s.groups![1].position[0]).toBe(-2);
  expect(s.joints.find((j) => j.id === 'bjoint')!).toMatchObject({
    id: 'bjoint',
    parent: 'broot',
    pivot: [-1.2, 0, 0],
  });
  expect(s.joints.find((j) => j.id === 'bjoint')!.axis[0]).toBe(1);
  expect(s.joints.find((j) => j.id === 'bjointslide')!.axis[0]).toBe(-1);
  expect(s.parts[1]).toMatchObject({ parent: 'bjointslide', position: [-0.5, 0, 0] });
});
it('rejects cyclic definitions, invalid keyframes and empty groups', () => {
  const instance = { id: 'n', use: 'loop' };
  expect(() => build([instance], { components: { loop: { nodes: [instance] } } })).toThrow(/Recursive/);
  expect(() => build([box, { id: 'j', axis: [1, 0, 0], keys: [0, 90], times: [0] }])).toThrow(/time/);
  expect(() => build([box, { id: 'unused', group: true }])).toThrow(/Empty/);
});
it('is repeatable across rebuilds and unrelated insertions, with explicit seeds', () => {
  const scatter = {
    ...box,
    loop: { count: 4 },
    vary: { dx: [-0.3, 0.3], shade: [0, 1] },
    at: ['dx', 0, 0],
    metalness: 'shade',
  };
  const first = build([scatter], { seed: 91 }).parts;
  expect(first).toEqual(build([scatter], { seed: 91 }).parts);
  expect(first).toEqual(build([{ ...box, id: 'unrelated' }, scatter], { seed: 91 }).parts.slice(1));
  expect(first).not.toEqual(build([scatter], { seed: 92 }).parts);
  expect(new Set(first.map((p) => p.position[0])).size).toBe(4);
  for (const p of first) expect(Math.abs(p.position[0])).toBeLessThan(0.3);
  expect(() => build([scatter])).toThrow(/seed/);
  expect(() => build([{ ...scatter, vary: { dx: [1, 0] } }], { seed: 1 })).toThrow(/range/);
});

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createStudioMcpServer } from '../scripts/studio-mcp';

it('discovers, previews, rejects and atomically commits through the compact interface', async () => {
  const server = createStudioMcpServer(undefined, undefined, 'agent'),
    client = new Client({ name: 'procedural', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  await client.connect(b);
  const tool = 'create_procedural_assembly';
  const call = async (args: Record<string, unknown>, name = 'studio_call') => {
    const r = await client.callTool({ name, arguments: name === 'studio_call' ? { tool, args } : args });
    return JSON.parse((r.content as { text: string }[])[0].text);
  };
  try {
    expect((await call({ tool }, 'studio_discover')).schema.properties.recipe).toBeTruthy();
    const recipe = { name: 'test', nodes: [{ ...box, grid: { count: 2, step: [1, 0, 0] } }] };
    expect(await call({ recipe, expectedRevision: 0, dryRun: true })).toMatchObject({
      revision: 0,
      result: { parts: 2 },
    });
    expect((await call({ recipe: { ...recipe, nodes: [box, box] }, expectedRevision: 0 })).ok).toBe(false);
    expect(await call({ recipe, expectedRevision: 0 })).toMatchObject({
      ok: true,
      revision: 1,
      result: { rootId: expect.any(String) },
    });
    expect((await call({ recipe, expectedRevision: 0 })).code).toBe('STALE_REVISION');
    const delta = await call({ sinceRevision: 0 }, 'studio_changes');
    expect(delta.result.changes.filter((x: { kind: string }) => x.kind === 'mesh')).toHaveLength(2);
  } finally {
    await client.close();
  }
});

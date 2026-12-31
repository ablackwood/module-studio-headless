import { procedural } from '../src/agent/procedural';
import { imports } from '../src/components/registry';
import { expect, it } from 'vitest';
import { createLibrary } from '../src/components/catalog';
import { plan } from '../scripts/intent/plan';
import { intent } from '../scripts/intent/schema';
import { vehicle } from '../scripts/intent/loader';
import { assemble } from '../scripts/intent/machine';
import { pallet, mountingPlate } from '../scripts/intent/families';
import { beam } from '../scripts/intent/geometry';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createStudioMcpServer } from '../scripts/studio-mcp';
const example = {
  type: 'wheel-loader' as const,
  length: 7.2,
  bucketWidth: 2.6,
  articulation: 35,
  detail: 'medium' as const,
};
const job = { intent: example, expectedRevision: 0, output: join(tmpdir(), 'unit') };
const cargo = {
  type: 'pallet' as const,
  width: 1.2,
  depth: 0.8,
  runner: [0.09, 0.1] as [number, number],
  deck: 0.025,
  boards: 5,
  runners: 3,
  inset: 0.015,
  cargo: [0.194, 0.065, 0.094] as [number, number, number],
  count: 73,
  gap: 0.006,
};
it('rejects invalid design fields and ambiguous outputs', () => {
  expect(() => intent.parse({ ...example, typo: true })).toThrow();
  expect(() => plan({ ...job, output: 'relative' })).toThrow();
  expect(() => plan({ ...job, output: join(tmpdir(), 'raised') })).toThrow();
});
it('uses actual part dimensions to pick wheel and axle kits', () => {
  const m = assemble(vehicle({ ...example, length: 9 }));
  expect(Object.values(m.library)).toContainEqual({
    id: 'wheel',
    args: { diameter: 1.8, width: 0.41600000000000004 },
  });
});
it('fits a cargo grid or uses an explicitly limited centered footprint', () => {
  expect(pallet(cargo).nodes[2].grid?.count).toEqual([6, 8, 2]);
  const n = pallet({ ...cargo, grid: [6, 4] }).nodes[2];
  expect(n.grid?.count).toEqual([6, 4, 4]);
  expect(n.at).toEqual([-0.5, 0.1575, -0.15]);
  expect(() => pallet({ ...cargo, grid: [7, 4] })).toThrow();
  const corrections: string[] = [];
  expect(pallet({ ...cargo, grid: [7, 4] }, corrections).nodes[2].grid?.take).toBe(73);
  expect(corrections).toHaveLength(1);
});
it('preserves requested hole pair dimensions and rejects broken webs', () => {
  const p = {
    type: 'plate' as const,
    name: 'joint',
    mm: [80, 30, 4] as [number, number, number],
    pitch: 60,
    bore: 8,
  };
  expect(mountingPlate(p).holes).toHaveLength(2);
  expect(() => mountingPlate({ ...p, bore: 21 })).toThrow();
});
it('aligns a link and sizes it between pins', () => {
  const b = beam(
    { bar: 'a', from: [0, 0, 1], to: [3, 4, 1], section: [0.2, 0.1] },
    'a',
    'shaft',
    -1,
    '#000000',
  );
  expect(b.at).toEqual([1.5, 2, -1]);
  expect(b.size[0]).toBe(5);
  expect(b.rot[2]).toBeCloseTo(53.13);
});
it('generates independent paired links and follower joints', () => {
  const spec = assemble(vehicle(example));
  const m = createLibrary().assembly(procedural.parse(spec.recipe), imports.parse(spec.library));
  expect(m.parts.filter((p) => p.id.startsWith('arm')).map((p) => p.position?.[2])).toEqual([
    expect.closeTo(-0.702, 5),
    expect.closeTo(0.702, 5),
  ]);
  expect(m.joints.find((j) => j.id === 'lift0slide')!.keys.some((k) => k.value > 0)).toBe(true);
  expect(m.joints.find((j) => j.id === 'steer')!.keys.some((k) => k.value === 35)).toBe(true);
});
it('catches a disconnected actuator before export', () => {
  const m = vehicle(example);
  const ram = m.blocks.at(-1)!.items[0];
  if (!('ram' in ram)) throw Error();
  ram.target = 'absent';
  expect(() => assemble(m)).toThrow(/pivot/);
});
it('supports low detail and semantic finish overrides without changing the design input', () => {
  const m = vehicle({ ...example, finishes: { glass: '#ff0000' }, detail: 'low', features: [] });
  const a = assemble(m);
  expect(a.recipe.nodes.find((n) => n.id === 'cab')?.color).toBe('#ff0000');
  expect(a.recipe.nodes.some((n) => n.id === 'edge')).toBe(false);
  expect(a.recipe.rig).toBeUndefined();
});
it('only corrects tire dimensions on request and reports the change', () => {
  const m = vehicle(example);
  const axle = m.blocks[0].items.find((i) => 'axle' in i)!;
  axle.width = 1;
  expect(() => plan({ ...job, intent: m })).toThrow(/Tires/);
  const result = plan({ ...job, intent: m, correct: true });
  expect(result.corrections).toHaveLength(1);
  expect(axle.width).toBe(1);
});
it('exports a user-sized loader and refuses stale revision or an occupied output', async () => {
  const server = createStudioMcpServer(undefined, undefined, 'agent');
  const client = new Client({ name: 'test', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const dir = await mkdtemp(join(tmpdir(), 'intent-'));
  try {
    await server.connect(a);
    await client.connect(b);
    const response = await client.callTool({
      name: 'studio_discover',
      arguments: { tool: 'studio_compile', query: 'wheel-loader' },
    });
    expect(
      JSON.parse((response.content as { text: string }[])[0].text).schema.properties.intent.properties.length,
    ).toBeDefined();
    const invoke = async (output: string, expectedRevision = 0) => {
      const res = await client.callTool({
        name: 'studio_compile',
        arguments: { ...job, output: join(dir, output), expectedRevision },
      });
      const blocks = res.content as { text: string }[];
      return JSON.parse(blocks[0].text);
    };
    await writeFile(join(dir, 'busy.glb'), 'old');
    expect((await invoke('busy')).ok).toBe(false);
    expect(await readFile(join(dir, 'busy.glb'), 'utf8')).toBe('old');
    expect((await invoke('build', 1)).code).toBe('STALE_REVISION');
    const result = await invoke('build');
    expect(result.ok, JSON.stringify(result)).toBe(true);
    expect(result.results.at(-1).result.valid).toBe(true);
    expect((await readFile(join(dir, 'build.glb'))).toString('ascii', 0, 4)).toBe('glTF');
  } finally {
    await client.close();
    await rm(dir, { recursive: true, force: true });
  }
}, 60000);

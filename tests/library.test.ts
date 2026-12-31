import type { Spec } from '../src/components/registry';
import { expect, it } from 'vitest';
import { createLibrary, builtins } from '../src/components/catalog';
import { StudioRuntime } from '../scripts/mcp-runtime';
const lib = createLibrary();
it('creates configurable editable components and rejects invalid input before writing', () => {
  const r = new StudioRuntime();
  for (const spec of [
    { id: 'missing' },
    { id: 'shaft', args: { width: 3 } },
    { id: 'shaft', args: { length: -1 } },
  ] as Spec[])
    expect(() => lib.compile(spec)).toThrow();
  const model = lib.compile({ id: 'shaft', args: { length: 0.6 } });
  expect(model.parts[0].dimensions).toEqual([0.04, 0.6, 0.04]);
  expect(r.createAssembly(model, 4, 0).ok).toBe(true);
  expect(r.agentSnapshot().revision).toBe(1);
});
it('expands each default as a valid editable assembly', () => {
  for (const item of builtins) {
    const model = lib.compile({ id: item.id });
    expect(model.parts.length).toBeGreaterThan(0);
    const runtime = new StudioRuntime();
    const r = runtime.createAssembly(model, 4, 0);
    if (!r.ok) throw Error(item.id + ': ' + r.error);
  }
});
it('bounds hardware counts and bore sizes', () => {
  expect(() => lib.compile({ id: 'spring', args: { turns: 999 } })).toThrow();
  expect(() => lib.compile({ id: 'washer', args: { bore: 1 } })).toThrow();
});
it('keeps a tube hollow and scales structural repetitions', () => {
  expect(lib.compile({ id: 'tube' }).parts).toHaveLength(4);
  expect(lib.compile({ id: 'stairs', args: { steps: 11 } }).parts).toHaveLength(13);
  expect(() => lib.compile({ id: 'channel', args: { thickness: 0.1 } })).toThrow();
});
it('rigs the moving eye and piston with the requested stroke', () => {
  const model = lib.compile({ id: 'hydraulic-cylinder', args: { stroke: 0.3 } });
  expect(model.joints[0].keys.map((k) => k.value)).toEqual([0, 0.3, 0]);
  expect(model.parts.filter((p) => p.parent === 'slide')).toHaveLength(3);
  expect(() => lib.compile({ id: 'hydraulic-cylinder', args: { stroke: 0.6 } })).toThrow();
});
it('allows roller reuse with distinct widths and motion', () => {
  const model = lib.assembly(
    {
      name: 'rig',
      nodes: [
        { id: 'one', use: 'roll' },
        { id: 'two', use: 'roll', at: [1, 0, 0] },
      ],
    },
    { roll: { id: 'roller', args: { turn: 60, width: 0.3 } } },
  );
  expect(model.joints.map((j) => j.keys[1].value)).toEqual([60, 60]);
  expect(model.parts[0].dimensions[1]).toBe(0.3);
});
const spacer = {
  id: 'spacer',
  description: 'Sample rectangular block',
  defaults: { width: 0.3 },
  nodes: [{ id: 'base', size: ['width', 0.1, '0.5*width'] as [string, number, string] }],
};
it('validates custom definitions before registration and reuses exported data in isolation', () => {
  const a = createLibrary(),
    b = createLibrary();
  expect(() => a.register({ ...spacer, nodes: [{ id: 'bad', size: ['unknown', 1, 1] }] })).toThrow();
  a.register(spacer);
  expect(() => a.register(spacer)).toThrow();
  expect(() => b.compile({ id: 'spacer' })).toThrow();
  const copy = a.export('spacer');
  b.register(copy);
  copy.defaults.width = 3;
  expect(b.compile({ id: 'spacer' }).parts[0].dimensions).toEqual([0.3, 0.1, 0.15]);
  expect(a.compile({ id: 'spacer', args: { width: 0.8 } }).parts[0].dimensions).toEqual([0.8, 0.1, 0.4]);
});
it('pages compact results and exposes default dimensions on demand', () => {
  const page = lib.search({ limit: 2 });
  expect(page.next).toBe(2);
  expect(page.items[0]).not.toHaveProperty('defaults');
  expect(lib.search({ offset: page.next }).items[0]).toEqual(lib.search().items[2]);
  expect(lib.search({ query: 'hydraulic-cylinder' }).items[0].defaults?.stroke).toBe(0.4);
  expect(lib.search({ query: 'rod', family: 'vehicle' }).total).toBeGreaterThan(0);
  expect(() => lib.search({ limit: 500 })).toThrow();
});
it('keeps nested dependencies pinned across updates and portable across sessions', () => {
  const a = createLibrary(),
    b = createLibrary();
  const pair = {
    id: 'pair',
    description: 'Matched blocks',
    defaults: {},
    dependencies: { stock: { id: 'spacer', version: 1 } },
    nodes: [
      { id: 'left', use: 'stock' },
      { id: 'right', use: 'stock', at: [2, 0, 0] as [number, number, number] },
    ],
  };
  expect(() => a.register(pair)).toThrow();
  a.register(spacer);
  a.register(pair);
  a.register({ ...spacer, version: 2, defaults: { width: 1 } });
  expect(a.compile({ id: 'spacer' }).parts[0].dimensions[0]).toBe(1);
  expect(a.compile({ id: 'pair' }).parts.map((p) => p.dimensions[0])).toEqual([0.3, 0.3]);
  b.register(a.export('spacer', 1));
  b.register(a.export('pair'));
  expect(b.compile({ id: 'pair' })).toEqual(a.compile({ id: 'pair' }));
  expect(() =>
    a.register({ ...pair, id: 'broken', dependencies: { stock: { id: 'shaft', version: 2 } } }),
  ).toThrow();
  expect(() => a.compile({ id: 'pair', version: 3 })).toThrow();
  expect(() => a.register({ ...spacer, id: 'shaft', version: 2 })).toThrow();
});
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createStudioMcpServer } from '../scripts/studio-mcp';
it('discovers and instantiates pinned components through the agent gateway', async () => {
  const server = createStudioMcpServer(undefined, undefined, 'agent'),
    client = new Client({ name: 'cad', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  await client.connect(b);
  const call = async (tool: string, args: Record<string, unknown>) => {
    const reply = await client.callTool({ name: 'studio_call', arguments: { tool, args } });
    return JSON.parse((reply.content as { text: string }[])[0].text);
  };
  try {
    expect(await call('search_components', { query: 'shaft' })).toMatchObject({
      items: expect.arrayContaining([expect.objectContaining({ id: 'shaft', version: 1 })]),
    });
    await call('register_component', { definition: spacer });
    expect(await call('export_component', { id: 'spacer', version: 1 })).toMatchObject({
      id: 'spacer',
      version: 1,
    });
    const args = { id: 'hydraulic-cylinder', version: 1, expectedRevision: 0 };
    expect(await call('create_component', { ...args, dryRun: true })).toMatchObject({ revision: 0 });
    expect(await call('create_component', args)).toMatchObject({ ok: true, revision: 1 });
    expect(await call('create_component', args)).toMatchObject({ code: 'STALE_REVISION' });
  } finally {
    await client.close();
  }
});
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
it('exports the cylinder animation as a native GLB translation channel', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'library-'));
  try {
    const r = new StudioRuntime();
    const created = r.createAssembly(lib.compile({ id: 'hydraulic-cylinder' }), 4, 0);
    if (!created.ok) throw Error(created.error);
    const outputPath = join(dir, 'ram.glb');
    const result = await r.exportGlbFile({ rootId: created.result.rootId, outputPath });
    expect(result.khronos.numErrors).toBe(0);
    const bytes = await readFile(outputPath);
    const gltf = JSON.parse(bytes.toString('utf8', 20, 20 + bytes.readUInt32LE(12)));
    expect(gltf.animations[0].channels).toContainEqual(
      expect.objectContaining({ target: expect.objectContaining({ path: 'translation' }) }),
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

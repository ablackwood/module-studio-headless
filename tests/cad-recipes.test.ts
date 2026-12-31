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
import { EditorStore } from '../src/model/store';
import { inspectRecipe, recipeSchema, runRecipe } from '../src/engineering/recipe';
const box = { kind: 'box' as const, key: 'base', size: [30, 20, 10] as [number, number, number] };
const job = (...steps: unknown[]) => recipeSchema.parse({ name: 'body', steps });
it('rebuilds by key and keeps identity through edits, rejection and undo', async () => {
  new StudioRuntime();
  const store = new EditorStore();
  const rt = {
    agentSnapshot: () => store.getSnapshot(),
    buildRecipe: (input: Parameters<typeof runRecipe>[1], rev: number, dry?: boolean) =>
      runRecipe(store, input, rev, dry),
  };
  const start = await rt.buildRecipe(job(box), 0);
  const objectId = start.objectId!;
  expect(start.volume).toBeCloseTo(6e-6, 10);
  const change = { objectId, replace: { ...box, size: [40, 20, 10] as [number, number, number] } };
  expect((await rt.buildRecipe(change, 1, true)).revision).toBe(1);
  expect(await rt.buildRecipe(change, 1)).toMatchObject({ revision: 2, objectId });
  await expect(rt.buildRecipe(change, 1)).rejects.toThrow(/STALE/);
  await expect(rt.buildRecipe({ ...change, replace: { ...box, key: 'gone' } }, 2)).rejects.toThrow(/Missing/);
  expect(inspectRecipe(rt.agentSnapshot().project, objectId).steps[0]).toEqual(change.replace);
  store.undo();
  expect(inspectRecipe(rt.agentSnapshot().project, objectId).steps[0]).toEqual(box);
});
it('builds solid profile extrusions, revolutions, sweeps and lofts', async () => {
  const points = [
    [-2, -2],
    [2, -2],
    [2, 2],
    [-2, 2],
  ];
  const rt = new StudioRuntime();
  for (const [spec, volume] of [
    [{ kind: 'extrude', points, depth: 20 }, 320],
    [
      {
        kind: 'revolve',
        points: [
          [1, 0],
          [3, 0],
          [3, 5],
          [1, 5],
        ],
        degrees: 360,
      },
      40 * Math.PI,
    ],
    [
      {
        kind: 'sweep',
        points,
        path: [
          [0, 0, 0],
          [0, 0, 20],
          [10, 0, 20],
        ],
      },
      480,
    ],
    [
      {
        kind: 'loft',
        sections: [
          { z: 0, points },
          { z: 10, points: points.map((v) => v.map((x) => x * 2)) },
        ],
      },
      1120 / 3,
    ],
  ] as const)
    expect((await rt.buildRecipe(job({ ...spec, key: 'main' }), 0, true)).volume * 1e9).toBeCloseTo(volume, 3);
  await expect(
    rt.buildRecipe(
      job({
        kind: 'sweep',
        key: 'bad',
        points,
        path: [
          [0, 0, 0],
          [1, 2, 3],
        ],
      }),
      0,
    ),
  ).rejects.toThrow(/origin/);
});
it('retains expression-driven add, cut and common solids and rolls back empty results', async () => {
  const rt = new StudioRuntime();
  const tool = { kind: 'box', key: 'die', size: ['span', 20, 10] };
  const make = (operation: string, x: number) => ({
    ...job(box, { key: 'trim', kind: 'boolean', operation, tool, at: [x, 0, 0] }),
    mm: { span: 20 },
  });
  for (const [op, volume] of [
    ['intersect', 3000],
    ['subtract', 3000],
    ['union', 7000],
  ] as const)
    expect((await rt.buildRecipe(make(op, 10), 0, true)).volume * 1e9).toBeCloseTo(volume, 3);
  await expect(rt.buildRecipe(make('intersect', 100), 0)).rejects.toThrow();
  expect(rt.agentSnapshot().revision).toBe(0);
});
it('retains analytic edge finishes, open shells and tapered extrusions', async () => {
  const rt = new StudioRuntime();
  const volume = async (...steps: unknown[]) => (await rt.buildRecipe(job(...steps), 0, true)).volume * 1e9;
  for (const kind of ['fillet', 'chamfer']) {
    const v = await volume(box, { key: 'round', kind, edges: [['+x', '+z']], radius: 1 });
    expect(v).toBeLessThan(6000);
    expect(v).toBeGreaterThan(5950);
  }
  expect(await volume(box, { key: 'cup', kind: 'shell', open: '+z', wall: 2 })).toBeCloseTo(6000 - 26 * 16 * 8, 3);
  expect(
    await volume({
      key: 'draft',
      kind: 'extrude',
      depth: 10,
      endScale: 0.5,
      points: [
        [0, 0],
        [4, 0],
        [4, 4],
        [0, 4],
      ],
    }),
  ).toBeCloseTo(280 / 3, 3);
  await expect(volume(box, { key: 'bad', kind: 'shell', open: '+z', wall: 14 })).rejects.toThrow();
});
it('cuts through, blind and seated holes and builds matching plain shank fasteners', async () => {
  const rt = new StudioRuntime();
  const hole = { kind: 'hole', key: 'mount', diameter: 4, entry: [0, 0, 5] };
  const volume = async (...steps: unknown[]) => (await rt.buildRecipe(job(...steps), 0, true)).volume * 1e9;
  expect(await volume(box, hole)).toBeCloseTo(6000 - Math.PI * 40, 3);
  expect(await volume(box, { ...hole, depth: 5 })).toBeCloseTo(6000 - Math.PI * 20, 3);
  expect(await volume(box, { ...hole, seat: { kind: 'counterbore', diameter: 8, depth: 2 } })).toBeCloseTo(
    6000 - Math.PI * 64,
    3,
  );
  expect(await volume(box, { ...hole, seat: { kind: 'countersink', diameter: 8, depth: 2 } })).toBeCloseTo(
    6000 - Math.PI * (32 + 56 / 3),
    3,
  );
  expect(
    await volume({ kind: 'fastener', key: 'bolt', diameter: 4, length: 10, headDiameter: 8, headHeight: 2 }),
  ).toBeCloseTo(Math.PI * 72, 3);
});
import { listRecipeEdges } from '../src/engineering/recipe';
it('resolves named face pairs after regeneration and rejects stale or ambiguous support', async () => {
  const rt = new StudioRuntime(),
    built = await rt.buildRecipe(job(box), 0);
  const edges = listRecipeEdges(rt.agentSnapshot().project, built.objectId!);
  expect(edges).toHaveLength(12);
  const edge = edges[0].pair;
  const finish = { key: 'finish', kind: 'chamfer', radius: 1, edges: [edge] };
  const x = await rt.buildRecipe(job({ ...box, size: [45, 30, 20] }, finish), 1);
  expect(x.volume).toBeLessThan(0.045 * 0.03 * 0.02);
  await expect(rt.buildRecipe(job({ ...box, key: 'other' }, finish), 2)).rejects.toThrow(/ambiguous/);
  expect(rt.agentSnapshot().revision).toBe(2);
});
import { encodeProject, decodeProject } from '../src/io/project';
it('reopens parameterized history, regenerates dependent tools and preserves the last valid BREP on failure', async () => {
  new StudioRuntime();
  const store = new EditorStore();
  const recipe = recipeSchema.parse({
    name: 'stock',
    mm: { span: 30, bore: 4 },
    derive: { offset: 'span / 4', clearance: 'bore + 1 mm' },
    steps: [
      { ...box, size: ['span', 20, 10] },
      { key: 'mount', kind: 'hole', entry: ['offset', 0, 5], diameter: 'clearance' },
    ],
  });
  const created = await runRecipe(store, recipe, 0);
  const objectId = created.objectId!;
  const reopened = new EditorStore(await decodeProject(await encodeProject(store.getSnapshot().project)));
  const update = { objectId, set: { span: 40, bore: 5 } };
  const r = await runRecipe(reopened, update, 0);
  expect(r.volume * 1e9).toBeCloseTo(8000 - 90 * Math.PI, 3);
  const snap = reopened.getSnapshot();
  expect(inspectRecipe(snap.project, objectId).mm).toEqual(update.set);
  for (const set of [{ bore: -5 }, { offset: 4 }, { span: 'span + 1 mm' }] as Record<string, string | number>[]) {
    await expect(runRecipe(reopened, { objectId, set }, 1)).rejects.toThrow();
    expect(reopened.getSnapshot().project).toBe(snap.project);
  }
  const cancelled = new AbortController();
  cancelled.abort();
  await expect(runRecipe(reopened, update, 1, false, cancelled.signal)).rejects.toThrow();
  expect(reopened.getSnapshot().project).toBe(snap.project);
});
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createStudioMcpServer } from '../scripts/studio-mcp';
it('creates, inspects and updates history through the agent gateway', async () => {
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
    const created = await call('create_cad_recipe', { expectedRevision: 0, recipe: job(box) });
    expect(created).toMatchObject({ ok: true, revision: 1 });
    const objectId = created.result.objectId;
    const view = await call('inspect_cad_recipe', { objectId, edges: true });
    expect(view.result.edges).toHaveLength(12);
    const args = {
      objectId,
      expectedRevision: 1,
      append: { kind: 'chamfer', key: 'breakEdge', radius: 1, edges: [view.result.edges[0].pair] },
    };
    expect(await call('edit_cad_recipe', args)).toMatchObject({ ok: true, revision: 2, result: { features: 2 } });
    expect(await call('edit_cad_recipe', args)).toMatchObject({ ok: false, code: 'STALE_REVISION' });
  } finally {
    await client.close();
  }
});

import { expect, it } from 'vitest';
import { AgentSession } from '../src/agent/api';
import { bracketFeature } from '../src/agent/mechanicalRecipes';
import { createProject } from '../src/model/document';
import { EditorStore } from '../src/model/store';
import { registerHeadlessNodeKernels } from '../scripts/headless-kernels';
import { decodeProject, encodeProject } from '../src/io/project';
import { resolveEngineering } from '../src/model/engineering';
import { sketchConstraintInput } from '../src/engineering/schema';
import createJob from '../examples/plate-create.json';
import { createPartInput } from '../src/engineering/partSpec';
import { sketchArc } from '../src/cad/sketch';
import { exportStl } from '../src/io/stlExport';
import { StudioRuntime } from '../scripts/mcp-runtime';

const length = (text: string, value = 0) => ({ text, dimension: 'length' as const, value, references: [] });
async function fixture() {
  registerHeadlessNodeKernels();
  const store = new EditorStore(createProject()),
    api = new AgentSession(store);
  const feature = bracketFeature({ width: 0.12, height: 0.08, armWidth: 0.03, thickness: 0.006, holeDiameter: 0.01 });
  if (feature.kind !== 'extrude' || !feature.sketch) throw Error();
  const point = { entityId: 'horizontal-lower', point: 'center' as const };
  feature.sketch.constraints = [
    { id: 'center', kind: 'fixed', point, position: [0.105, 0.015] },
    { id: 'radius', kind: 'radius', entityId: point.entityId, expression: length('5 mm', 0.005) },
  ];
  expect(
    sketchConstraintInput.safeParse({ ...feature.sketch.constraints[0], position: ['pitch', 0.015] }).success,
  ).toBe(false);
  const made = await api.applyCadFeature(feature, 0);
  if (!made.ok) throw Error(made.error);
  const { objectId, exportRootId: ownerId } = made.result;
  const p = store.getSnapshot().project;
  const source = p.geometrySourcesById[p.objectsById[objectId].sourceId!];
  if (source.type !== 'cad' || !ownerId) throw Error();
  const parameter = { version: 1 as const, id: 'a', ownerId, name: 'stock', expression: length('3 mm') };
  const definition = resolveEngineering({
    version: 1,
    parametersById: {
      a: parameter,
      b: { ...parameter, id: 'b', name: 'extra', expression: length('3 mm') },
      c: { ...parameter, id: 'c', name: 'total', expression: length('stock + extra') },
    },
    bindings: [
      { id: 'depth', objectId, featureId: source.history[0].id, property: 'depth', expression: length('total') },
    ],
  });
  expect(() =>
    resolveEngineering({
      ...definition,
      parametersById: { a: parameter, b: { ...parameter, id: 'b', ownerId: 'other' } },
    }),
  ).toThrow(/globally/);
  const bound = await api.editEngineering(definition, 1);
  if (!bound.ok) throw Error(bound.error);
  const reopened = new EditorStore(await decodeProject(await encodeProject(store.getSnapshot().project)));
  return { store: reopened, api: new AgentSession(reopened), objectId, definition };
}
it('round trips fixed arc centers, radius and bound extrusion depth', async () => {
  const { api, objectId, definition, store } = await fixture();
  definition.parametersById.a.expression.text = '4 mm';
  const revision = store.getSnapshot().revision;
  const result = await api.editEngineering(definition, revision);

  if (!result.ok) throw Error(result.error);
  expect(result.result.rebuiltBodies).toBe(1);
  const measured = await api.measureBody({ objectId });
  if (!measured.ok) throw Error(measured.error);
  expect((measured.result as { volume: number }).volume).toBeCloseTo(
    (0.03 * 0.17 - 2 * Math.PI * 0.005 ** 2) * 0.007,
    11,
  );
  const p = store.getSnapshot().project,
    s = p.geometrySourcesById[p.objectsById[objectId].sourceId!];
  if (s.type !== 'cad' || s.history[0].feature.kind !== 'extrude') throw Error();
  expect(s.history[0].feature.sketch?.constraints?.map((c) => c.id)).toEqual(['center', 'radius']);
}, 60000);

it('merges two local inputs atomically, rejects invalid batches and supports undo', async () => {
  const { api, objectId, store } = await fixture();
  const before = store.getSnapshot();
  const edit = (set: Record<string, string>, dryRun = false) =>
    api.runOperation('updatePartParameters', { objectId, set, dryRun }, before.revision);
  const invalid: Record<string, string>[] = [
    { stock: '4 mm', extra: '3 deg' },
    { total: '1 mm' },
    { stock: 'extra', extra: 'stock' },
    { missing: '3 mm' },
  ];
  for (const set of invalid) expect((await edit(set)).ok).toBe(false);
  const set = { extra: '5 mm', stock: '4 mm' };
  expect(await edit(set, true)).toMatchObject({ ok: true, result: { rebuiltBodies: 1, committed: false } });
  expect(store.getSnapshot()).toBe(before);
  expect(await edit(set)).toMatchObject({ ok: true, result: { committed: true } });
  expect(store.getSnapshot().project.engineering!.parametersById.c.expression.value).toBeCloseTo(0.009);
  expect(await edit(set)).toMatchObject({ code: 'STALE_REVISION' });
  store.undo();
  expect(store.getSnapshot().project).toEqual(before.project);
}, 60000);

const { spec } = createPartInput.parse({ spec: createJob[0].args.spec });
function plateSession() {
  registerHeadlessNodeKernels();
  const store = new EditorStore(createProject());
  return { store, api: new AgentSession(store) };
}
function geometry(store: EditorStore, id: string) {
  const p = store.getSnapshot().project;
  const s = p.geometrySourcesById[p.objectsById[id].sourceId!];
  if (s.type !== 'cad' || s.history[0].feature.kind !== 'extrude') throw Error();
  const { depth, sketch } = s.history[0].feature;
  const arcs = sketch!.holes!.map((h) => {
    const a = h.segments[0];
    if (a.kind !== 'arc') throw Error();
    return { ...sketchArc(h.start, a.via, a.end), id: a.id };
  });
  return { depth, arcs };
}
it('compiles a native plate and replays signed locations, bore and depth', async () => {
  const { api, store } = plateSession();
  const made = await api.runAsync('createParametricPart', { spec }, 0);
  if (!made.ok) throw Error(JSON.stringify(made));
  const { objectId } = made.result;
  async function check(pitch: number, d: number, t: number) {
    const { arcs, depth } = geometry(store, objectId);
    expect(depth * 1000).toBeCloseTo(t);
    expect(arcs.map((a) => a.id)).toEqual(['left-lower', 'right-lower']);
    arcs.forEach((a, i) => {
      expect(a.center[0] * 1000).toBeCloseTo((i - 0.5) * pitch, 6);
      expect(a.center[1]).toBeCloseTo(0, 9);
      expect(a.radius * 2000).toBeCloseTo(d, 6);
    });
    const measured = await api.measureBody({ objectId });
    if (!measured.ok) throw Error(measured.error);
    expect((measured.result as { volume: number }).volume * 1e9).toBeCloseTo(
      (3300 - 2 * Math.PI * (d / 2) ** 2) * t,
      3,
    );
  }
  await check(68, 4.6, 5);
  const edit = (set: Record<string, string>) =>
    api.runAsync('updatePartParameters', { objectId, set }, store.getSnapshot().revision);
  const before = store.getSnapshot();
  expect(await edit({ thickness: '6 mm', pitch: '110 mm' })).toMatchObject({
    code: 'HOLE_OUTSIDE_PLATE',
    details: { path: 'features[1].x' },
  });
  expect(await edit({ pitch: '4 mm' })).toMatchObject({ code: 'HOLES_INTERSECT' });
  expect(store.getSnapshot()).toBe(before);
  for (const [name, value, pitch, d, t] of [
    ['pitch', '72 mm', 72, 4.6, 5],
    ['thickness', '0.25 in', 72, 4.6, 6.35],
    ['bore', '5 mm', 72, 5, 6.35],
  ] as const) {
    const result = await edit({ [name]: value });
    if (!result.ok) throw Error(JSON.stringify(result));
    await check(pitch, d, t);
  }
}, 60000);
it('accepts 32 independent through bores and rejects excess or malformed specs', async () => {
  const { api, store } = plateSession();
  const features = [
    spec.features[0],
    ...Array.from({ length: 32 }, (_, i) => ({
      kind: 'throughHole',
      key: 'cut' + i,
      x: (i % 16) * 6 - 45 + ' mm',
      y: (i < 16 ? -6 : 6) + ' mm',
      diameter: 'bore',
    })),
  ];
  const before = store.getSnapshot();
  for (const change of [
    { features: [...features, features[1]] },
    { features: [...spec.features, spec.features[1]] },
    { version: 2 },
    { unknown: true },
    { inputs: { constructor: spec.inputs.bore } },
    { derived: { halfPitch: { dimension: 'length', text: 'halfPitch' } } },
    { derived: { halfPitch: { dimension: 'length', text: 'noSuchName' } } },
    { inputs: { ...spec.inputs, bore: { dimension: 'length', text: '3 deg' } } },
  ])
    expect((await api.createParametricPart({ spec: { ...spec, ...change } }, 0)).ok).toBe(false);
  expect(store.getSnapshot()).toBe(before);
  const result = await api.createParametricPart({ spec: { ...spec, features } }, 0);
  if (!result.ok) throw Error(result.error);
}, 90000);

it('cancels in-flight creation and never publishes previews', async () => {
  const rt = new StudioRuntime();
  const before = await rt.getSessionStatus();
  const abort = new AbortController();
  const pending = rt.request('createParametricPart', { spec, expectedRevision: 0 }, abort.signal);
  abort.abort();
  expect(await pending).toMatchObject({ ok: false, code: 'CANCELLED' });
  expect(await rt.request('createParametricPart', { spec, expectedRevision: 0, dryRun: true })).toMatchObject({
    ok: true,
    revision: 0,
    result: { committed: false },
  });
  expect(await rt.getSessionStatus()).toEqual(before);
}, 60000);

it('reopens two same-label plates, rejects broken bindings and commits only one competing edit', async () => {
  const { api, store } = plateSession();
  const a = await api.runAsync('createParametricPart', { spec }, 0);
  const b = await api.runAsync('createParametricPart', { spec }, 1);
  if (!a.ok || !b.ok) throw Error(JSON.stringify([a, b]));
  const project = await decodeProject(await encodeProject(store.getSnapshot().project));
  const reopened = new EditorStore(project),
    session = new AgentSession(reopened);
  const before = reopened.getSnapshot();
  const objectId = b.result.objectId;
  const invalid = structuredClone(project);
  Object.assign(invalid.engineering!.bindings[0].plate!, { version: 2 });
  await expect(encodeProject(invalid)).rejects.toThrow();
  const binding = project.engineering!.bindings.find((row) => row.objectId === objectId)!;
  const broken = await session.editCadFeature(
    objectId,
    binding.featureId,
    { kind: 'box', dimensions: [0.1, 0.2, 0.1] },
    before.revision,
  );
  expect(broken.ok).toBe(false);
  expect(reopened.getSnapshot()).toBe(before);
  const update = (pitch: string) =>
    session.runAsync('updatePartParameters', { objectId, set: { pitch } }, before.revision);
  const results = await Promise.all([update('72 mm'), update('76 mm')]);
  expect(results.filter((r) => r.ok)).toHaveLength(1);
  expect(results.find((r) => !r.ok)).toMatchObject({ code: 'STALE_REVISION' });
  expect(geometry(reopened, a.result.objectId).arcs[0].center[0]).toBeCloseTo(-0.034, 8);
  expect(geometry(reopened, objectId).arcs[0].center[0]).toBeCloseTo(results[0].ok ? -0.036 : -0.038, 8);
  const after = reopened.getSnapshot().project;
  expect(after.engineering!.bindings.map((b) => b.featureId)).toEqual(
    project.engineering!.bindings.map((b) => b.featureId),
  );
  expect((await exportStl(after, b.result.exportRootId)).bytes.byteLength).toBeGreaterThan(84);
  expect(session.inspectPartParameters({ objectId })).toMatchObject({
    ok: true,
    result: {
      parameters: expect.arrayContaining([
        expect.objectContaining({ name: 'halfPitch', dependencies: ['pitch'], editable: false }),
        expect.objectContaining({ name: 'pitch', editable: true, shared: false }),
      ]),
    },
  });
}, 90000);

if (process.env.PARAM_BENCH)
  it('compares paired warm engineering edits', async () => {
    const { store, objectId, definition } = await fixture();
    const original = store.getSnapshot().project;
    definition.parametersById.a.expression.text = '4 mm';
    const bytes = (x: unknown) => Buffer.byteLength(JSON.stringify(x));
    const runs = [];
    for (let i = 0; i <= 5; i++) {
      for (const mode of i % 2 ? ['full', 'partial'] : ['partial', 'full']) {
        const api = new AgentSession(new EditorStore(original));
        const args = mode === 'full' ? { definition } : { objectId, set: { stock: '4 mm' } };
        const start = performance.now();
        const response = await api.runOperation(mode === 'full' ? 'editEngineering' : 'updatePartParameters', args, 0);
        const ms = performance.now() - start;
        if (!response.ok) throw Error(response.error);
        const rebuiltBodies = (response.result as { rebuiltBodies: number }).rebuiltBodies;
        expect(rebuiltBodies).toBe(1);
        const measured = await api.measureBody({ objectId });
        if (!measured.ok) throw Error(measured.error);
        expect((measured.result as { volume: number }).volume).toBeCloseTo(
          (0.03 * 0.17 - 2 * Math.PI * 0.005 ** 2) * 0.007,
          11,
        );
        if (i)
          runs.push({
            mode,
            ms,
            calls: 1,
            rebuiltBodies,
            request: bytes({ ...args, expectedRevision: 0 }),
            response: bytes(response),
          });
      }
    }
    console.log('WARM_RUNS ' + JSON.stringify(runs));
  }, 90000);

it('protects shared legacy values and resolves replacement dependencies irrespective of order', async () => {
  const { api, store, definition, objectId } = await fixture();
  definition.parametersById.a.ownerId = null;
  expect((await api.editEngineering(definition, 0)).ok).toBe(true);
  expect(api.inspectPartParameters({ objectId })).toMatchObject({
    result: {
      parameters: expect.arrayContaining([expect.objectContaining({ name: 'stock', editable: false, shared: true })]),
    },
  });
  expect(await api.updatePartParameters({ objectId, set: { stock: '2 mm' } }, 1)).toMatchObject({
    code: 'NOT_EDITABLE',
  });
  const plate = await api.runAsync('createParametricPart', { spec }, store.getSnapshot().revision);
  if (!plate.ok) throw Error(plate.error);
  const id = plate.result.objectId;
  for (const set of [
    { thickness: 'bore + 1 mm', bore: '5 mm' },
    { bore: '6 mm', thickness: 'bore + 1 mm' },
  ]) {
    const result = await api.runAsync('updatePartParameters', { objectId: id, set }, store.getSnapshot().revision);
    if (!result.ok) throw Error(result.error);
    expect(geometry(store, id).depth * 1000).toBeCloseTo(parseFloat(set.bore) + 1, 7);
  }
}, 60000);

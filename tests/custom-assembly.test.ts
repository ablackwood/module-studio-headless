import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { modelRequest, runModelRequest } from '../scripts/model-request';
import { AgentSession } from '../src/agent/api';
import custom from '../examples/custom.request.json';

const { parts, joints } = custom.recipe;

it('rejects unsafe data, invalid hierarchies, motion and excessive geometry', () => {
  for (const changes of [
    { parts: [] }, { parts: [parts[0], ...parts] }, { parts: Array(97).fill(parts[0]) },
    { parts: [...parts, { ...parts[0], id: 'other', parent: 'missing' }] },
    { parts: [{ ...parts[0], script: 'run' }, ...parts.slice(1)] },
    { joints: [...joints].reverse() }, { joints: [{ ...joints[0], axis: [0,0,0] }, joints[1]] },
    { joints: [{ ...joints[0], keys: [...joints[0].keys].reverse() }, joints[1]] },
  ]) expect(modelRequest.safeParse({ ...custom, recipe: { ...custom.recipe, ...changes } }).success).toBe(false);
  expect(modelRequest.safeParse({ ...custom, exports: ['glb', 'mechanism'] }).success).toBe(false);
});

it('exports nested motion and static assemblies exceeding the raw script limit', async () => {
  const root = await mkdtemp(join(tmpdir(), 'custom-assembly-'));
  try {
    const gate = join(root, 'gate');
    const report = await runModelRequest(JSON.stringify(custom), gate);
    expect(report.attempts.at(-1)?.metrics.errors).toBe(0);
    const bytes = await readFile(join(gate, 'transfer-gate.glb'));
    const gltf = JSON.parse(bytes.toString('utf8', 20, 20 + bytes.readUInt32LE(12)));
    const channels = gltf.animations[0].channels;
    const slide = channels.find((c: any) => c.target.path === 'translation');
    const hinge = channels.find((c: any) => c.target.path === 'rotation');
    expect(gltf.nodes[slide.target.node].children).toContain(hinge.target.node);
    const png = (pose: string) => readFile(join(gate, 'transfer-gate-' + pose + '.png'));
    expect((await png('rest')).equals(await png('full'))).toBe(false);

    const blocks = Array.from({ length: 20 }, (_, i) => ({
      ...parts[0], id: 'block' + i, position: [0, 0, i * 0.2],
    }));
    const rack = { ...custom, recipe: { ...custom.recipe, joints: [], parts: blocks },
      exports: ['glb', 'png'] };
    const result = await runModelRequest(JSON.stringify(rack), join(root, 'rack'));
    expect(result.passed).toBe(true);
    const api = new AgentSession();
    expect(api.runAgentScript(Array(65).fill({ operation: 'addContainer', args: { kind: 'module' } })))
      .toMatchObject({ ok: false, error: expect.stringContaining('64') });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 60_000);

it('builds cone parts as frustums with [bottom, height, top] diameters', async () => {
  const { buildPrimitiveGeometry } = await import('../src/geometry/primitive');
  const g = buildPrimitiveGeometry({ id: 'c', type: 'primitive', primitive: 'cone', dimensions: [2, 1.5, 0.4] });
  const p = g.getAttribute('position');
  const radiusAt = (y: number) => Math.max(...Array.from({ length: p.count }, (_, i) => i)
    .filter(i => Math.abs(p.getY(i) - y) < 1e-6).map(i => Math.hypot(p.getX(i), p.getZ(i))));
  expect(radiusAt(-0.75)).toBeCloseTo(1, 6);
  expect(radiusAt(0.75)).toBeCloseTo(0.2, 6);

  const root = await mkdtemp(join(tmpdir(), 'custom-cone-'));
  try {
    const bin = { name: 'cone-bin', recipe: { kind: 'custom', name: 'Cone bin', joints: [], parts: [
      { id: 'barrel', shape: 'cone', dimensions: [2, 1.5, 2], position: [0, 2.25, 0] },
      { id: 'hopper', shape: 'cone', dimensions: [0.4, 1.2, 2], position: [0, 0.9, 0] },
    ] }, exports: ['glb', 'moduleproj'] };
    const report = await runModelRequest(JSON.stringify(bin), join(root, 'bin'));
    expect(report.attempts.at(-1)?.metrics.errors).toBe(0);
    const bytes = await readFile(join(root, 'bin', 'cone-bin.glb'));
    const gltf = JSON.parse(bytes.toString('utf8', 20, 20 + bytes.readUInt32LE(12)));
    const extents = gltf.meshes.flatMap((m: any) => m.primitives.map((q: any) => gltf.accessors[q.attributes.POSITION]))
      .map((a: any) => a.max[0] - a.min[0]).sort();
    expect(extents[0]).toBeCloseTo(2, 2);
    expect(modelRequest.safeParse({ ...bin, recipe: { ...bin.recipe, parts: [{ ...bin.recipe.parts[0], shape: 'frustum' }] } }).success).toBe(false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 60_000);

it('builds wedge parts as right-triangular prisms, upright at -X, sloping down to +X', async () => {
  const root = await mkdtemp(join(tmpdir(), 'custom-wedge-'));
  try {
    const gable = { name: 'wedge-gable', recipe: { kind: 'custom', name: 'Wedge gable', joints: [], parts: [
      { id: 'infill', shape: 'wedge', dimensions: [4, 2, 0.2], position: [2, 1, 0] },
    ] }, exports: ['glb', 'moduleproj'] };
    expect(modelRequest.safeParse(gable).success).toBe(true);
    const report = await runModelRequest(JSON.stringify(gable), join(root, 'gable'));
    expect(report.attempts.at(-1)?.metrics.errors).toBe(0);
    const bytes = await readFile(join(root, 'gable', 'wedge-gable.glb'));
    const json = bytes.toString('utf8', 20, 20 + bytes.readUInt32LE(12)), gltf = JSON.parse(json);
    const position = gltf.meshes.flatMap((m: any) => m.primitives.map((q: any) => gltf.accessors[q.attributes.POSITION]))[0];
    // centred extents 4 x 2 x 0.2
    expect(position.max[0] - position.min[0]).toBeCloseTo(4, 3);
    expect(position.max[1] - position.min[1]).toBeCloseTo(2, 3);
    expect(position.max[2] - position.min[2]).toBeCloseTo(0.2, 3);
    // The profile it is built from: every vertex on or under the slope from (-2, 1) to (2, -1), the upright side at -2.
    const { buildPrimitiveGeometry } = await import('../src/geometry/primitive');
    const g = buildPrimitiveGeometry({ id: 'w', type: 'primitive', primitive: 'profile', profile: [[0, 0], [1, 0], [0, 1]], dimensions: [4, 2, 0.2] });
    const p = g.getAttribute('position');
    for (let i = 0; i < p.count; i++) expect(p.getY(i)).toBeLessThanOrEqual(-p.getX(i) / 2 + 1e-6);
    expect(Array.from({ length: p.count }, (_, i) => p.getX(i)).filter(x => Math.abs(x + 2) < 1e-6).length).toBeGreaterThan(0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 60_000);

it('builds static groups as named nodes that parts hang under, and refuses empty or unknown ones', async () => {
  const root = await mkdtemp(join(tmpdir(), 'custom-groups-'));
  try {
    const kit = { name: 'kit-groups', recipe: { kind: 'custom', name: 'Kit groups', joints: [],
      groups: [{ id: 'part_a', position: [0, 0, 0] }, { id: 'part_b', position: [5, 0, 0] }],
      parts: [
        { id: 'a_0', parent: 'part_a', shape: 'box', dimensions: [1, 1, 1], position: [0, 0.5, 0] },
        { id: 'b_0', parent: 'part_b', shape: 'wedge', dimensions: [1, 1, 0.2], position: [0, 0.5, 0] },
      ] }, exports: ['glb'] };
    const report = await runModelRequest(JSON.stringify(kit), join(root, 'kit'));
    expect(report.attempts.at(-1)?.metrics.errors).toBe(0);
    const bytes = await readFile(join(root, 'kit', 'kit-groups.glb'));
    const gltf = JSON.parse(bytes.toString('utf8', 20, 20 + bytes.readUInt32LE(12)));
    const named = (name: string) => gltf.nodes.find((n: any) => n.name === name);
    expect(named('part_b').translation?.[0]).toBeCloseTo(5, 4);
    expect(named('part_b').children.map((i: number) => gltf.nodes[i].name)).toContain('b_0');
    expect(gltf.animations ?? []).toHaveLength(0);
    const parse = (recipe: object) => modelRequest.safeParse({ ...kit, recipe: { ...kit.recipe, ...recipe } }).success;
    expect(parse({ groups: [...kit.recipe.groups, { id: 'part_c', position: [0, 0, 0] }] })).toBe(false);
    expect(parse({ parts: [{ ...kit.recipe.parts[0], parent: 'part_x' }, kit.recipe.parts[1]] })).toBe(false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 60_000);


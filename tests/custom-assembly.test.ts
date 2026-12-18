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

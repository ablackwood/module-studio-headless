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

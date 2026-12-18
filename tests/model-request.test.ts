import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { modelRequest, requestSchema, runModelRequest } from '../scripts/model-request';
import { decodeMechanismSidecar, verifyMechanismAsset } from '../src/io/mechanism';
import lift from '../examples/lift.request.json';
import schema from '../request.schema.json';

it('keeps the agent contract current and rejects paths, arbitrary steps and unpaired rigs', () => {
  expect(requestSchema()).toEqual(schema);
  for (const changes of [
    { name: '../other' }, { outputPath: 'other' }, { steps: [] }, { exports: ['mechanism'] },
    { exports: ['glb', 'glb'] }, { recipe: { ...lift.recipe, script: 'custom' } },
  ]) expect(modelRequest.safeParse({ ...lift, ...changes }).success).toBe(false);
});

it('delivers only requested files and pairs the refined GLB with its own runtime rig', async () => {
  const root = await mkdtemp(join(tmpdir(), 'model-job-'));
  try {
    const folder = join(root, 'delivery');
    const request = JSON.stringify({ ...lift, quality: { maxDrawCalls: 8 }, exports: ['glb', 'mechanism'] });
    const result = await runModelRequest(request, folder);
    expect(result.files).toEqual(['hydraulic-lift.glb', 'hydraulic-lift.mechanism.json']);
    expect(result.attempts.at(-1)?.metrics.drawCalls).toBeLessThanOrEqual(8);
    const bytes = await readFile(join(folder, result.files[0]));
    await verifyMechanismAsset(Uint8Array.from(bytes).buffer,
      decodeMechanismSidecar(await readFile(join(folder, result.files[1]))));
    expect(JSON.parse(await readFile(join(folder, 'validation.json'), 'utf8'))).toMatchObject({
      passed: true, envelope: { valid: true }, files: result.files,
    });
    await expect(runModelRequest(request, folder)).rejects.toMatchObject({ code: 'EEXIST' });
    await expect(runModelRequest(JSON.stringify({ ...lift, quality: { maxTriangles: 1 } }),
      join(root, 'failed'))).rejects.toThrow('Quality targets unmet');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 60_000);

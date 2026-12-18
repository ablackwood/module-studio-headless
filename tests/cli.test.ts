import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';

const cli = resolve('bin/studio.mjs');
const example = resolve('examples/box.json');

it('refines a CAD export to meet measured size and detail targets over stdio', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'studio-quality-'));
  try {
    const run = spawnSync(process.execPath, [cli, 'run', resolve('examples/quality.json')],
      { cwd, encoding: 'utf8', timeout: 90_000 });
    expect(run.status, run.stderr + run.stdout).toBe(0);
    const { result } = JSON.parse(run.stdout);
    expect(result[1].result.passed).toBe(false);
    expect(result[2].revision).toBe(result[1].revision);
    const { attempts, outputPath } = result[2].result;
    expect(attempts[0].failures).toContainEqual(expect.objectContaining({ metric: 'dimensionError.x' }));
    const last = attempts.at(-1);
    expect(last.passed).toBe(true);
    expect(last.metrics.triangles).toBeGreaterThan(attempts[0].metrics.triangles);
    expect(Math.abs(last.metrics.dimensions[0] - 0.048)).toBeLessThan(0.000015);
    expect((await stat(outputPath)).size).toBe(last.metrics.bytes);
    expect(result[3].result.valid).toBe(true);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}, 100_000);

it('runs a CAD job over stdio from outside the checkout and reopens its exported project', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'studio-cli-'));
  try {
    const run = spawnSync(process.execPath, [cli, 'run', example], { cwd, encoding: 'utf8', timeout: 90_000 });
    expect(run.status, run.stderr + run.stdout).toBe(0);
    const { result } = JSON.parse(run.stdout);
    expect(result[1].result.volume).toBeCloseTo(0.000024, 10);
    expect(result[3].result.projectId).toBeTruthy();
    expect(result[6].result).toMatchObject({ valid: true, numErrors: 0 });
    expect(result[7].result).toMatchObject({
      view: 'sheet', shading: 'smooth', shadows: true, outputPath: join(cwd, 'output', 'box-sheet.png'),
    });
    expect((await stat(result[7].result.outputPath)).size).toBe(result[7].result.bytes);
    for (const ext of ['moduleproj', 'glb', 'stl']) {
      expect((await stat(join(cwd, 'output', `box.${ext}`))).size).toBeGreaterThan(84);
    }
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}, 100_000);

it('rejects missing step references and never executes the next tool', () => {
  const input = JSON.stringify([
    { tool: 'get_object', args: { id: { $from: '9.result.objectId' } } },
    { tool: 'new_project' },
  ]);
  const run = spawnSync(process.execPath, [cli, 'run', '-'], { input, encoding: 'utf8', timeout: 30_000 });
  expect(run.status).toBe(1);
  expect(JSON.parse(run.stdout)).toMatchObject({ ok: false, error: expect.stringContaining('Unknown result reference') });
}, 40_000);

import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { mechanicalRecipe } from '../src/agent/mechanicalRecipes';
import { qualityTargets } from '../src/agent/modelQuality';
import { StudioRuntime } from './mcp-runtime';

import { treeRecipe } from '../src/vegetation/recipe';
import { generateVegetation } from './vegetation';

const assemblyRequest = z.strictObject({
  name: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/),
  recipe: mechanicalRecipe,
  animation: z.strictObject({ duration: z.number().min(0.1).max(120) }).optional(),
  quality: qualityTargets.omit({ maxCadDetail: true }).optional(),
  exports: z.array(z.enum(['glb', 'moduleproj', 'mechanism', 'png', 'stl'])).min(1).max(5),
}).refine(r => new Set(r.exports).size === r.exports.length, 'Duplicate export format.')
  .refine(r => !r.exports.includes('mechanism') ||
    (r.recipe.kind === 'hydraulic-lift' && r.exports.includes('glb')), 'Mechanism requires hydraulic-lift and glb.');

const vegetationRequest = z.strictObject({
  name: assemblyRequest.shape.name,
  recipe: treeRecipe,
  exports: z.array(z.enum(['glb', 'png'])).min(1).max(2),
}).refine(job => job.exports.includes('glb') && new Set(job.exports).size === job.exports.length,
  'Tree exports require glb and optionally png.');

export const modelRequest = z.union([assemblyRequest, vegetationRequest]);

export function requestSchema() {
  const schema = z.toJSONSchema(modelRequest, { io: 'input' });
  return {
    ...schema,
    allOf: [
      { properties: { exports: { uniqueItems: true } } },
      { if: { properties: { recipe: { required: ['generator'] } } },
        then: { properties: { exports: { contains: { const: 'glb' } } } } },
      {
        if: { properties: { exports: { contains: { const: 'mechanism' } } } },
        then: { properties: {
          recipe: { properties: { kind: { const: 'hydraulic-lift' } } },
          exports: { contains: { const: 'glb' } },
        } },
      },
    ],
  };
}

export async function runModelRequest(input: string, directory: string) {
  if (Buffer.byteLength(input) > 16_384) throw new Error('Request exceeds 16 KiB.');
  const data = JSON.parse(input);
  if (data?.recipe?.generator === 'tree') {
    const job = vegetationRequest.parse(data);
    return generateVegetation(job.recipe, directory, job.name, job.exports.includes('png'));
  }
  const job = assemblyRequest.parse(data);
  const runtime = new StudioRuntime();
  const duration = job.animation?.duration ?? 4;
  const created = runtime.createAssembly(job.recipe, duration, 0);
  if (!created.ok) throw new Error(created.error);
  const { rootId, mechanismId, actionName } = created.result;
  let envelope;
  if (mechanismId) {
    const response = await runtime.request('validateMechanismEnvelope', {
      id: mechanismId, controlId: 'lift', min: 0, max: 1, samples: 101,
    });
    envelope = z.object({ ok: z.literal(true), result: z.object({
      valid: z.literal(true), maximumResidual: z.number(),
    }) }).parse(response).result;
  }
  await mkdir(directory);
  const path = (suffix: string) => join(directory, `${job.name}${suffix}`);
  const formats = job.exports;
  const quality = await runtime.modelQuality(rootId, job.quality ?? {},
    formats.includes('glb') ? path('.glb') : undefined, formats.includes('mechanism'));
  if (!quality.passed) throw new Error(`Quality targets unmet: ${JSON.stringify(quality.attempts)}`);
  if (formats.includes('moduleproj')) await runtime.saveProjectFile({ filePath: path('.moduleproj') });
  if (formats.includes('stl')) await runtime.exportStlFile({ rootId, outputPath: path('.stl') });
  if (formats.includes('png')) {
    await runtime.preview({ rootId, view: 'sheet', outputPath: path('-rest.png') });
    await runtime.preview({ rootId, view: 'sheet', outputPath: path('-full.png'),
      ...(job.recipe.kind === 'custom' && !job.recipe.joints.length ? {} : {
        jointAnimation: { name: actionName ?? 'Articulation', time: duration / 2 },
      }) });
  }
  const report = { name: job.name, passed: true, envelope, targets: quality.targets,
    attempts: quality.attempts, files: (await readdir(directory)).sort() };
  await writeFile(join(directory, 'validation.json'), JSON.stringify(report, null, 2));
  return report;
}

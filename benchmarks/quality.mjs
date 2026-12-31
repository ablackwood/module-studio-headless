// Companion check. Preserve existing token accounting and source recipes.
import { inspectFile } from '../scripts/quality.ts';
import { resolve } from 'node:path';
import { writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
export async function quality(out, loader) {
  const files = loader
    ? ['loader.glb']
    : ['original.stl', 'plate.stl', 'pallet.glb', 'hydraulic-lift/lift.glb', 'excavator.glb'];
  const results = [];
  for (const file of files) {
    const plate = file.endsWith('.stl');
    // Rounded Phase 7 reference envelopes in meters, plus selected non-mating pairs.
    const motion = (min, max, pair) => ({ samples: 17, envelope: { min, max }, collision: { pairs: [pair] } });
    const cases = {
      'pallet.glb': {
        alignment: [{ pair: ['runner0', 'runner2'], axis: 'y', feature: 'min', tolerance: 0.0001 }],
        collision: { pairs: [['runner0', 'runner2']] },
      },
      'hydraulic-lift/lift.glb': { motion: motion([-0.1, -0.1, -0.2], [1.1, 1.5, 0.2], ['Arm_pin', 'Base_pin']) },
      'excavator.glb': { motion: motion([-1.8, -0.1, -2.8], [3.4, 3, 1.7], ['rollerL0rim', 'rollerR0rim']) },
      'loader.glb': { motion: motion([-2.8, -0.1, -2.9], [4.7, 3.2, 1.3], ['tooth0', 'tooth6']) },
    };
    const checks = plate
      ? {
          printing: { build: [0.22, 0.22, 0.25], minWall: 0.001 },
          dimensions: [{ size: [0.11, 0.03, file === 'plate.stl' ? 0.00635 : 0.005], tolerance: 0.00001 }],
        }
      : { connection: { gap: 0.0001 }, ...cases[file] };
    const result = await inspectFile(resolve(out, 'output', file), checks);
    results.push({ file, checks, result });
  }
  await writeFile(resolve(out, 'quality.json'), JSON.stringify(results, null, 2) + '\n', { flag: 'wx' });
  for (const { file, result } of results) assert.equal(result.errors, 0, file + JSON.stringify(result.issues));
}

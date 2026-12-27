// Reproduce the TREE-02 source catalog. Use a new output directory on every run.
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { species, treeRecipe } from '../src/vegetation/recipe';
import { generateVegetation } from './vegetation';

const output = process.argv[2];
if (!output) throw Error('Supply a new catalog directory.');
const root = resolve(output);
await mkdir(root);
for (const [i, kind] of species.entries()) {
  const recipe = treeRecipe.parse({ generator: 'tree', species: kind, seed: 1842+i, asymmetry: .53 });
  await generateVegetation(recipe, resolve(root, i+'-'+kind));
  for (const [j, age] of ['sapling','young','old'].entries()) {
    const showcase = age === 'old' && kind === 'oak';
    const settings = treeRecipe.parse({
      ...recipe, age, seed: showcase ? 1849 : 2842+i+101*j,
      branchDepth: age === 'sapling' ? 2 : 3,
      asymmetry: showcase ? .53 : age === 'old' ? .67 : .43,
      canopyDensity: showcase ? .51 : age === 'sapling' ? .42 : age === 'young' ? .68 : .54,
    });
    await generateVegetation(settings, resolve(root, showcase ? '7-oak' : age+'-'+kind), kind, showcase);
  }
}

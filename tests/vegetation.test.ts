import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Mesh, Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { expect, it } from 'vitest';
import { modelRequest, runModelRequest } from '../scripts/model-request';
import { generateVegetation, planVegetation } from '../scripts/vegetation';
import { treeLevels } from '../src/vegetation/mesh';
import { species, treeRecipe, variantSeeds } from '../src/vegetation/recipe';
import { grow } from '../src/vegetation/skeleton';

const oak = { generator: 'tree', species: 'oak', seed: 1842, height: 14 };

it('bounds work, rejects unrecognized parameters and limits cloud exports', () => {
  for (const change of [{ variants: 17 }, { seed: -1 }, { branchDepth: 5 }, { height: 0 },
    { wind: 'yes' }, { script: 'x' }, { species: 'unknown' }, { lodLevels: 0 }]) {
    expect(treeRecipe.safeParse({ ...oak, ...change }).success).toBe(false);
  }
  for (const formats of [['glb', 'stl'], ['png'], ['glb', 'glb'], ['mechanism']]) {
    expect(modelRequest.safeParse({ name: 'test', recipe: oak, exports: formats }).success).toBe(false);
  }
});

it('keeps branches attached and tapered, and seeds reproducible in isolation', () => {
  const recipe = treeRecipe.parse({ ...oak, variants: 16, branchDepth: 4, seed: 0xffffffff });
  const seeds = variantSeeds(recipe);
  expect(new Set(seeds).size).toBe(16);
  const tree = grow(recipe, seeds[3]);
  expect(tree.limbs).toEqual(grow({ ...recipe, seed: seeds[3], variants: 1 }).limbs);
  expect(tree.trunk.points).not.toEqual(grow(recipe).trunk.points);
  expect(Math.max(...tree.limbs.map(l => l.depth))).toBe(4);
  for (const limb of [...tree.limbs.slice(1), ...tree.roots]) {
    expect(tree.limbs[limb.parent!].points).toContain(limb.points[0]);
    expect(limb.radii[0]).toBeGreaterThan(limb.radii.at(-1)!);
  }
});

it.each(species)('preserves grounded dimensions and simplifies %s', speciesName => {
  const recipe = treeRecipe.parse({ ...oak, species: speciesName });
  const counts = planVegetation(recipe).trianglesPerLod;
  expect(counts).toHaveLength(4);
  const tree = grow(recipe);
  let footprint: Vector3 | undefined;
  let lod = 0;
  for (const mesh of treeLevels(tree)) {
    const box = mesh.geometry.boundingBox!;
    expect(box.min.y).toBe(0);
    expect(box.max.y).toBeCloseTo(14);
    const size = box.getSize(new Vector3());
    footprint ??= size;
    expect(size.distanceTo(footprint)).toBeLessThan(.00001);
    expect(counts[lod]).toBeLessThanOrEqual([15000, 2000, 500, 150][lod]);
    if (lod) expect(counts[lod]).toBeLessThan(counts[lod - 1]);
    const { wind, position } = mesh.geometry.attributes;
    expect(wind.array.every(n => n >= 0 && n <= 1)).toBe(true);
    expect(wind.array.every((n, i) => i % 3 || position.getY(i / 3) > 0 || n === 0)).toBe(true);
    lod++;
  }
});

it('TREE-02 preserves distinct ages and uses the finest forks in the canopy', () => {
  for (const species of ['oak','spruce']) {
    const recipe = treeRecipe.parse({ ...oak, species });
    const counts = ['sapling','young','mature','old'].map(age =>
      planVegetation(treeRecipe.parse({ ...recipe, age })).trianglesPerLod[0]);
    expect(new Set(counts).size).toBe(4);
    const geometry = (branchDepth: number) => {
      const mesh = treeLevels(grow({ ...recipe, branchDepth })).next().value!;
      const data = mesh.geometry.attributes.position.array;
      mesh.geometry.dispose();
      mesh.material.dispose();
      return data;
    };
    const near = geometry(3), finer = geometry(4);
    expect(near.some((n: number,i: number) => n !== finer[i])).toBe(true);
  }
});

it('supports sparse, bare and windless variants', () => {
  for (const age of ['sapling', 'young', 'mature', 'old']) {
    const recipe = treeRecipe.parse({ ...oak, age, branchDepth: 1, rootFlare: 0, canopyDensity: 0, wind: false });
    const tree = grow(recipe);
    expect(tree.roots).toHaveLength(0);
    for (const mesh of treeLevels(tree)) expect(mesh.geometry.attributes.wind).toBeUndefined();
    const counts = planVegetation(recipe).trianglesPerLod;
    expect(counts.every((n, i) => !i || n < counts[i - 1])).toBe(true);
  }
});

it('writes repeatable validated GLBs and preview sheets without overwriting existing outputs', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'studio-vegetation-'));
  try {
    const recipe = treeRecipe.parse({ ...oak, lodLevels: 2, variants: 2 });
    const output = join(dir, 'trees');
    const report = await runModelRequest(JSON.stringify({ name: 'test', recipe, exports: ['glb','png'] }), output);
    expect(report.files).toEqual(expect.arrayContaining(['views.png', 'levels.png', 'manifest.json']));
    const manifest = JSON.parse(await readFile(join(output, 'manifest.json'), 'utf8'));
    expect(manifest.models).toHaveLength(4);
    expect(manifest.recipe).toEqual(recipe);
    expect(manifest.models[0].warnings).toBe(0);
    const file = manifest.models[0].file;
    const bytes = await readFile(join(output, file));
    const { scene } = await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '');
    const mesh = scene.children[0] as Mesh;
    expect(mesh.isMesh).toBe(true);
    expect(mesh.geometry.attributes._wind.itemSize).toBe(3);
    expect(mesh.geometry.attributes.color.count).toBe(mesh.geometry.attributes.position.count);
    await generateVegetation({ ...recipe, variants: 1, lodLevels: 1 }, join(dir, 'second'), 'test', false);
    expect(bytes.equals(await readFile(join(dir, 'second', file)))).toBe(true);
    await expect(generateVegetation(recipe, output)).rejects.toMatchObject({ code: 'EEXIST' });
    await expect(generateVegetation(recipe, resolve('exports/trees'))).rejects.toThrow('protected');
    await expect(generateVegetation(recipe, 'relative')).rejects.toThrow('absolute');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 30000);

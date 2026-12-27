import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { validateBytes } from 'gltf-validator';
import type { Mesh } from 'three';
import { PNG } from 'pngjs';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { renderPreview } from '../src/io/preview';
import { treeLevels } from '../src/vegetation/mesh';
import { grow } from '../src/vegetation/skeleton';
import { variantSeeds, type TreeRecipe } from '../src/vegetation/recipe';
import { registerHeadlessNodeKernels } from './headless-kernels';
import { assertSafeOutputPath } from './mcp-runtime';

function measure(mesh: Mesh) {
  const geometry = mesh.geometry;
  const { position, normal } = geometry.attributes;
  const box = geometry.boundingBox!;
  if (box.min.y !== 0 || Math.abs(box.max.y - mesh.userData.height) > .00001 ||
      Object.values(geometry.attributes).some(a => a.count !== position.count || !a.array.every(Number.isFinite))) {
    throw new Error('Invalid tree bounds or vertex attributes: ' + mesh.name);
  }
  let radius = 0;
  for (let i = 0; i < position.count; i++) {
    if (Math.hypot(normal.getX(i), normal.getY(i), normal.getZ(i)) < .99) throw new Error('Degenerate face: ' + mesh.name);
    radius = Math.max(radius, Math.hypot(position.getX(i), position.getZ(i)));
  }
  return { triangles: position.count / 3, min: box.min.toArray(), max: box.max.toArray(), radius };
}

export function planVegetation(recipe: TreeRecipe) {
  const seeds = variantSeeds(recipe);
  const sample = grow(recipe);
  const levels = Array.from(treeLevels(sample), mesh => {
    try { return measure(mesh).triangles; }
    finally { mesh.geometry.dispose(); mesh.material.dispose(); }
  });
  return { recipe, seeds, glbs: seeds.length * levels.length, trianglesPerLod: levels };
}

export async function generateVegetation(recipe: TreeRecipe, outputPath: string, name: string = recipe.species,
  preview = true, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const folder = dirname(assertSafeOutputPath(join(outputPath, 'tree.glb'), '.glb'));
  const plan = planVegetation(recipe);
  registerHeadlessNodeKernels();
  await mkdir(dirname(folder), { recursive: true });
  await mkdir(folder);
  const tile = 256;
  const sheet = preview ? new PNG({ width: tile * recipe.lodLevels, height: tile * recipe.variants }) : undefined;
  const models = [];
  for (const [index, seed] of plan.seeds.entries()) {
    const tree = grow(recipe, seed);
    let previous = Infinity;
    for (const mesh of treeLevels(tree)) {
      const lod = mesh.userData.lod as number;
      try {
        signal?.throwIfAborted();
        const stats = measure(mesh);
        if (stats.triangles >= previous) throw new Error('Tree LOD failed to simplify');
        previous = stats.triangles;
        const binary = await new GLTFExporter().parseAsync(mesh, { binary: true });
        if (!(binary instanceof ArrayBuffer)) throw new Error('Expected GLB');
        const bytes = new Uint8Array(binary);
        const { issues } = await validateBytes(bytes, { maxIssues: 100 });
        if (issues.numErrors) throw new Error(JSON.stringify(issues.messages));
        const file = mesh.name + '.glb';
        await writeFile(join(folder, file), bytes);
        models.push({ file, seed, lod, ...stats, bytes: bytes.length, warnings: issues.numWarnings });
        if (sheet) {
          const cell = PNG.sync.read(renderPreview(mesh, 'front', tile));
          PNG.bitblt(cell, sheet, 0, 0, tile, tile, tile * lod, tile * index);
          if (!index && !lod) await writeFile(join(folder, 'views.png'), renderPreview(mesh, 'sheet', 1024));
        }
      } finally {
        mesh.geometry.dispose();
        mesh.material.dispose();
      }
    }
  }
  if (sheet) await writeFile(join(folder, 'levels.png'), PNG.sync.write(sheet));
  const manifest = { version: 1, name, recipe, units: 'm', up: '+Y',
    wind: recipe.wind ? { _WIND: ['swayWeight', 'phase', 'foliageMask'] } : null, models };
  await writeFile(join(folder, 'manifest.json'), JSON.stringify(manifest, null, 2));
  const report = { name, passed: true, outputPath: folder, trianglesPerLod: plan.trianglesPerLod,
    attempts: models.map(model => ({ file: model.file, metrics: { errors: 0, drawCalls: 1, triangles: model.triangles } })),
    glbs: models.length, warnings: models.reduce((n, model) => n + model.warnings, 0),
    files: (await readdir(folder)).sort() };
  await writeFile(join(folder, 'validation.json'), JSON.stringify(report, null, 2));
  return report;
}

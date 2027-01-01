import {verifyVehicle,vehicleSidecar} from '../../src/vehicle/package';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { mkdir, readFile, writeFile, stat, rm } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { Group, Mesh, MeshStandardMaterial } from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { validateBytes } from 'gltf-validator';
import { z } from 'zod';
import { compactGlb } from '../../src/io/compactGlb';
import { loadRigid } from '../quality';
import { registerHeadlessNodeKernels } from '../headless-kernels';
import { parts, levels, simplify } from './lod';
import { consolidate } from './materials';
import { atlas, embed } from './atlas';
import { batches } from './instances';
import { collision, footprint, socket, sockets } from './physics';
import { budget, measure, source } from './metrics';
import { paint, variant } from './variant';
export const gameInput = z
  .object({
    profile: z.literal('foundry-vale').optional(),
    filePath: z.string(),
    vehicleMotion: z.boolean().optional(),
    directory: z.string(),
    variants: z.array(variant).min(1).max(32).optional(),
    sockets: z.array(socket).optional(),
    budget: budget.optional(),
    strict: z.boolean().optional(),
    atlas: z.boolean().optional(),
    instances: z.boolean().optional(),
  })
  .strict();
export async function exportGameAsset(input: z.input<typeof gameInput>) {
  const args = gameInput.parse(input);
  const { filePath, directory } = args;
  if (!isAbsolute(directory)) throw Error('Expected absolute destination');
  const vehicle=args.vehicleMotion?await verifyVehicle(Uint8Array.from(await readFile(filePath)).buffer,await readFile(filePath.replace(/\.glb$/i,'.vehicle.json'),'utf8')):undefined;
  const specs = args.variants ?? [{ id: 'base' }];
  if (new Set(specs.map((s) => s.id.toLowerCase())).size !== specs.length) throw Error('Duplicate variant');
  if (typeof FileReader === 'undefined') registerHeadlessNodeKernels();
  const { scene, animations } = await loadRigid(filePath);
  if (scene instanceof Mesh && /\.stl$/i.test(filePath)) {
    scene.material = new MeshStandardMaterial();
    scene.geometry = mergeVertices(scene.geometry, 1e-6);
  }
  const base = new Group();
  base.add(scene);
  const original = parts(base);
  const stats = source(original, (await stat(filePath)).size);
  const variants = [];
  await mkdir(directory);
  try {
    for (const spec of specs) {
      if(vehicle&&(spec.scale??1)!==1)throw Error('Recompile vehicle at requested scale')
      const root = base.clone();
      root.scale.setScalar(spec.scale ?? 1);
      const meshes = parts(root);
      for (const m of meshes) m.material = m.material.clone();
      paint(meshes, spec);
      const files: Array<
        ReturnType<typeof measure> & {
          level: number;
          file: string;
          settings: (typeof levels)[number];
          atlas: boolean;
          batches: ReturnType<typeof batches>;
          warnings: number;
        }
      > = [];
      const record = {
        id: spec.id,
        collision: collision(meshes),
        footprint: footprint(meshes),
        sockets: sockets(meshes, args.sockets ?? []),
        files,
      };
      for (const [level, settings] of levels.entries()) {
        const tree = root.clone();
        const list = parts(tree);
        tree.traverse((o) => {
          o.userData = {};
        });
        for (const m of list) m.geometry = await simplify(m.geometry, level);
        const image =
          args.atlas === false || new Set(list.map((m) => m.material.color.getHex())).size === 1
            ? undefined
            : atlas(list);
        if (!image) consolidate(list);
        const groups = vehicle || args.instances === false ? [] : batches(list, animations);
        const bytes = compactGlb(
          (await new GLTFExporter().parseAsync(tree, {
            binary: true,
            animations,
            onlyVisible: false,
          })) as ArrayBuffer,
        );
        const data = image ? embed(bytes, image) : Buffer.from(bytes);
        const { issues } = await validateBytes(data);
        if (issues.numErrors)
          throw Error(JSON.stringify(issues.messages.filter((x) => !x.severity).slice(0, 3)));
        const costs = measure(data, args.budget);
        if (level === 0 && costs.metrics.triangles !== stats.triangles) throw Error('Triangle mismatch');
        if (args.strict && costs.failures.length)
          throw Error('Budget exceeded ' + JSON.stringify(costs.failures));
        const file = spec.id + '-lod' + level + '.glb';
        await writeFile(join(directory, file), data, { flag: 'wx' });
        if(vehicle){
          const side=await vehicleSidecar(vehicle.profile,Uint8Array.from(data).buffer)
          await writeFile(join(directory,file.replace('.glb','.vehicle.json')),JSON.stringify(side),{flag:'wx'})
        }
        files.push({
          level,
          file,
          settings,
          ...costs,
          atlas: !!image,
          batches: groups,
          warnings: issues.numWarnings,
        });
      }
      variants.push(record);
    }
    const manifest = join(directory, 'manifest.json');
    const clips = animations.map((c) => ({ name: c.name, duration: c.duration, tracks: c.tracks.length }));
    await writeFile(
      manifest,
      JSON.stringify({
        version: 1,
        profile: 'foundry-vale',
        units: 'm',
        up: 'Y',
        source: stats,
        clips,
        variants,
      }),
      { flag: 'wx' },
    );
    return {
      manifest,
      variants: variants.length,
      levels: levels.length,
      violations: variants.flatMap((v) => v.files).reduce((n, f) => n + f.failures.length, 0),
    };
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}

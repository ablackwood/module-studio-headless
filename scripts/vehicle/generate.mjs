import { writeFile, readFile, mkdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { build } from 'esbuild';
import { z } from 'zod';
import { fixture } from '../../src/vehicle/fixtures.ts';
import { compileVehicle } from '../../src/vehicle/compiler.ts';
import { declaration } from '../../src/vehicle/schema.ts';
import { compileProcedural } from '../../src/agent/procedural.ts';
import { StudioRuntime } from '../mcp-runtime.ts';
import { packSweep, verifyVehicle } from '../../src/vehicle/package.ts';
import { exportGameAsset } from '../game/index.ts';
import { scenarios, solve } from './scenarios.mjs';
import { pose } from '../../src/vehicle/clearance.ts';
import { start } from '../../src/vehicle/runtime.ts';
import assert from 'node:assert/strict';
const dest = resolve(process.argv[2] || 'output/vehicles');
await mkdir(dest, { recursive: true });
const json = (file, v) => writeFile(join(dest, file), JSON.stringify(v, null, 2));
const profiles = {},
  results = [];
await json('vehicle.schema.json', z.toJSONSchema(declaration));
for (const id of ['front', 'rear', 'hinge', 'multi', 'tracks', 'stationary', 'tow', 'wide']) {
  const recipe = id === 'wide' ? fixture('tow', 4) : fixture(id);
  await json(id + '.recipe.json', recipe);
  const rt = new StudioRuntime();
  const created = rt.createAssembly(compileProcedural(recipe), 4, 0);
  if (!created.ok) throw Error(created.error);
  const filePath = join(dest, id + '.glb');
  const info = await rt.exportGlbFile({
    rootId: created.result.rootId,
    outputPath: filePath,
    options: { compression: 'meshopt' },
    vehicle: compileVehicle(recipe),
  });
  assert.equal(info.khronos.numErrors, 0);
  const asset = await verifyVehicle(
    Uint8Array.from(await readFile(filePath)).buffer,
    await readFile(info.vehiclePath, 'utf8'),
  );
  profiles[id] = asset.profile;
  if (id === 'front') {
    await json('job.json', [
      { tool: 'inspect_vehicle', args: { recipe } },
      { tool: 'create_procedural_assembly', args: { recipe, expectedRevision: 0 } },
      {
        tool: 'export_glb_file',
        args: { rootId: { $from: '1.result.rootId' }, vehicleMotion: true, outputPath: 'tipper.glb' },
      },
    ]);
    if (process.env.CHECK_GAME)
      await exportGameAsset({ filePath, directory: join(dest, 'game'), vehicleMotion: true });
  }
}
for (const t of scenarios(profiles)) {
  const { result, p, ok, issue, hit } = solve(profiles, t);
  console.log(t.title, issue || 'clear', ok);
  assert(ok, t.title);
  if ((t.model === 'tow' && t.obstacles.length) || t.model === 'wide') assert.equal(hit.part, 'trailer');
  if (t.dump) {
    const b = pose(
        p,
        result.states.find((s) => s.timeS === 6),
      ).parts.find((x) => x.id === 'bucket'),
      bed = t.obstacles.find((b) => b.id === 'bed');
    assert(
      [0, 2].every((i) => b.center[i] >= bed.min[i] && b.center[i] <= bed.max[i]) && b.min[1] > bed.max[1],
    );
  }
  if (!results.length) {
    const { buffer, header } = await packSweep(
      result,
      JSON.parse(await readFile(join(dest, 'front.vehicle.json'), 'utf8')).sha256,
    );
    await writeFile(join(dest, 'front.sweeps.bin'), new Uint8Array(buffer));
    await json('front.sweeps.json', {
      header,
      initial: start(p, t.initial),
      controls: t.controls,
      errorM: result.errorM,
    });
  }
  results.push({
    title: t.title,
    issue,
    contact: hit?.fromS,
    errorM: result.errorM,
    steps: result.states.length - 1,
  });
}
await json('checks.json', results);
await json('profiles.json', profiles);
await build({
  entryPoints: ['src/vehicle/browser.ts'],
  bundle: true,
  format: 'esm',
  outfile: join(dest, 'vehicle.mjs'),
  minify: true,
});
if (!process.env.DATA_ONLY) {
  const html = await readFile('scripts/vehicle/view.html', 'utf8');
  const app = await build({
    entryPoints: ['scripts/vehicle/view.mjs'],
    bundle: true,
    minify: true,
    write: false,
  });
  await writeFile(
    join(dest, 'Vehicle-Motion.html'),
    html.replace('/*APP*/', () =>
      ('const profiles=' + JSON.stringify(profiles) + ';' + app.outputFiles[0].text).replaceAll(
        '</script',
        '<\\/script',
      ),
    ),
  );
}

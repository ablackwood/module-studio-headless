import { spawnSync } from 'node:child_process';
import { readFileSync as read, writeFileSync as write, mkdirSync, symlinkSync } from 'node:fs';
import { resolve } from 'node:path';
import { getEncoding } from 'js-tiktoken';
import { verify } from './verify.mjs';
import assert from 'node:assert/strict';
mkdirSync(process.argv[2], { recursive: true });
const enc = getEncoding('o200k_base');
const render = read('./independent/render.mjs', 'utf8').split("for (const id of ['plate-edited'])")[0];
const extra = `const {scene,animations}=await new GLTFLoader().parseAsync(Uint8Array.from(read('loader.glb')).buffer,'');
sheet(scene,'loader');
const mixer=new AnimationMixer(scene);
mixer.clipAction(animations[0]).play();mixer.setTime(3);
sheet(scene,'raised');`;
for (let i = 1; i <= 3; i++) {
  const dir = resolve(process.argv[2] + '/scratch' + i);
  mkdirSync(dir);
  mkdirSync(dir + '/models');
  mkdirSync(dir + '/output');
  symlinkSync(resolve('../../node_modules'), dir + '/node_modules');
  for (const f of ['models/scene.mjs', 'models/solver.mjs', 'models/loader.mjs', 'models/tire.scad'])
    write(dir + '/' + f, read('./independent/' + f));
  write(dir + '/render.mjs', render + extra);
  const count = (x) => enc.encode(JSON.stringify(x).replaceAll(dir, '<run>'), [], []).length;
  function run(entry, files) {
    const request = { tool: 'node', args: { entry, files } };
    const start = performance.now();
    const { status, stdout, stderr } = spawnSync(process.execPath, [entry], { cwd: dir, encoding: 'utf8' });
    assert.equal(status, 0, stderr);
    const reply = { status, stdout, stderr };
    return { input: count(request), output: count(reply), reply, ms: Math.round(performance.now() - start) };
  }
  const build = run(
    'models/loader.mjs',
    Object.fromEntries(['models/loader.mjs', 'models/tire.scad'].map((f) => [f, read(dir + '/' + f, 'utf8')])),
  );
  const preview = run('render.mjs', { append: extra });
  const checked = await verify(dir, true);
  const { bytes, ...proof } = checked;
  const verification = count({ pass: true, ...proof });
  const input = build.input + preview.input,
    reply = build.output + preview.output;
  write(
    dir + '/replay.json',
    JSON.stringify([{ name: 'loader', input, reply, verification, total: input + reply + verification }]),
  );
  write(
    dir + '/metrics.json',
    JSON.stringify({ cases: [{ name: 'loader', images: 2, ms: build.ms + preview.ms }], build, preview }),
  );
  console.log(i, checked, input, reply, verification);
}

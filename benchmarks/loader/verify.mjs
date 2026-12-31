import { readFile, writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { PNG } from 'pngjs';
import { validateBytes } from 'gltf-validator';
import { Vector3, AnimationMixer, LoopOnce } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
export async function verify(out, independent = false) {
  const read = (file) => readFile(out + '/output/' + file);
  if (!independent) {
    const { results } = JSON.parse(await readFile(out + '/loader.json'));
    assert.deepEqual(results[1].result, []);
    assert(results.at(-1).result.valid);
    assert((await read('loader.moduleproj')).length > 1000);
  }
  const sheets = await Promise.all(['loader.png', 'raised.png'].map(async (f) => PNG.sync.read(await read(f))));
  for (const { data, width, height } of sheets) assert(width === height && width >= 512 && new Set(data).size > 8);
  assert(!sheets[0].data.equals(sheets[1].data));
  const bytes = Uint8Array.from(await read('loader.glb'));
  const { issues } = await validateBytes(bytes);
  assert.equal(issues.numErrors, 0);
  const { scene, animations } = await new GLTFLoader().parseAsync(bytes.buffer, '');
  let bodies = 0,
    triangles = 0;
  scene.traverse((o) => {
    if (o.isMesh) {
      bodies++;
      triangles += (o.geometry.index?.count ?? o.geometry.attributes.position.count) / 3;
    }
  });
  assert.equal(bodies, 74);
  assert.equal(animations.length, 1);
  const clip = animations[0];
  assert.equal(clip.duration, 6);
  assert.equal(clip.tracks.length, 11);
  const mixer = new AnimationMixer(scene),
    action = mixer.clipAction(clip).setLoop(LoopOnce, 1);
  action.clampWhenFinished = true;
  action.play();
  const v = (...p) => new Vector3(...p),
    Y = v(0, 1, 0),
    Z = v(0, 0, 1);
  const pos = (id) => scene.getObjectByName(id).getWorldPosition(v());
  let worst = 0,
    pin = 0,
    stroke = 0;
  for (let i = 0; i <= 120; i++) {
    mixer.setTime(i / 20);
    scene.updateMatrixWorld(true);
    function angle(...middle) {
      const a = [0, ...middle, 0],
        k = Math.min(3, Math.floor(i / 30));
      return ((a[k] + (a[k + 1] - a[k]) * (i / 30 - k)) * Math.PI) / 180;
    }
    const yaw = angle(22, 22, 0),
      lift = angle(26, 52, 26),
      curl = angle(-14, -84, -26);
    const arm = (p) =>
      p
        .applyAxisAngle(Z, lift)
        .add(v(0.45, 1.72, 0))
        .applyAxisAngle(Y, yaw);
    const tooth = arm(
      v(1.42, -0.33, 0)
        .applyAxisAngle(Z, curl)
        .add(v(2.2, -1.28, 0)),
    );
    worst = Math.max(worst, pos('tooth3').distanceTo(tooth));
    for (const [j, s] of [-1, 1].entries()) {
      const eye = pos('ram' + j + 'eye'),
        base = pos('ram' + j + 'base');
      pin = Math.max(
        pin,
        eye.distanceTo(arm(v(1.34, -0.58, s * 0.42))),
        base.distanceTo(v(0.45, 0.86, s * 0.42).applyAxisAngle(Y, yaw)),
      );
      stroke = Math.max(stroke, eye.distanceTo(base) - Math.hypot(1.34, 0.28));
      for (const front of [false, true]) {
        const expected = v(0.18, 0, 0)
          .applyAxisAngle(Z, angle(-100, -100, 0))
          .add(v(front ? 1.57 : -1.57, 0.74, s * 1.04));
        if (front) expected.applyAxisAngle(Y, yaw);
        worst = Math.max(worst, expected.distanceTo(pos((front ? 'front' : 'rear') + 'UnitW' + j + 'stripe')));
      }
    }
  }
  assert(worst < 0.0001 && pin < 0.002 && stroke > 0.6, JSON.stringify({ worst, pin, stroke }));
  const loader = {
    bodies,
    triangles,
    bytes: bytes.length,
    warnings: issues.numWarnings,
    maxPinErrorMm: pin * 1000,
    strokeMm: stroke * 1000,
    maxErrorMm: worst * 1000,
  };
  await writeFile(out + '/checks.json', JSON.stringify({ loader }, null, 2));
  return loader;
}

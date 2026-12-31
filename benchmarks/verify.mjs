import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { PNG } from 'pngjs';
import { Box3, Vector3, AnimationMixer, LoopOnce } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { decodeMechanismSidecar, verifyMechanismAsset } from '../src/io/mechanism.ts';
import { decodeProject } from '../src/io/project.ts';
import { registerHeadlessNodeKernels } from '../scripts/headless-kernels.ts';

const near = (actual, target, tol = 1e-5) =>
  assert(Math.abs(actual - target) < tol, actual + ' expected ' + target);
const vec = (v, expected) => v.toArray().forEach((x, i) => near(x, expected[i]));
function checkPlate(file, xCenter, t) {
  const count = file.readUInt32LE(80);
  assert.equal(file.length, 84 + 50 * count);
  const bounds = new Box3(),
    edges = new Map(),
    bores = [-xCenter, xCenter].map((x) => ({ x, min: Infinity, max: 0, levels: new Set() }));
  let volume = 0;
  const id = (p) =>
    p
      .toArray()
      .map((n) => Math.round(n * 1e5))
      .join(',');
  for (let i = 0; i < count; i++) {
    const [normal, a, b, c] = [0, 1, 2, 3].map((k) => {
      const at = 84 + i * 50 + 12 * k;
      return new Vector3(...[0, 4, 8].map((d) => file.readFloatLE(at + d)));
    });
    const cross = b.clone().sub(a).cross(c.clone().sub(a));
    assert(cross.dot(normal) > 0);
    volume += a.dot(cross) / 6;
    for (const [p, q] of [
      [a, b],
      [b, c],
      [c, a],
    ]) {
      bounds.expandByPoint(p);
      const u = id(p),
        v = id(q),
        key = [u, v].sort().join('/');
      const e = edges.get(key) ?? { count: 0, balance: 0 };
      e.count++;
      e.balance += u < v ? 1 : -1;
      edges.set(key, e);
      for (const bore of bores) {
        const radius = Math.hypot(p.x - bore.x, p.y);
        if (radius > 4) continue;
        assert(Math.abs(radius - 2.3) < 1e-4);
        bore.levels.add(Math.round(p.z * 1000));
        bore.max = Math.max(bore.max, radius);
        if (Math.hypot(q.x - p.x, q.y - p.y) < 1)
          bore.min = Math.min(bore.min, Math.hypot((p.x + q.x) / 2 - bore.x, (p.y + q.y) / 2));
      }
    }
  }
  for (const e of edges.values()) assert.deepEqual(e, { count: 2, balance: 0 });
  const dimensions = bounds.getSize(new Vector3()).toArray();
  dimensions.forEach((d, i) => assert(Math.abs(d - [110, 30, t][i]) < 0.0001));
  assert(Math.abs(volume - (3300 - 2 * Math.PI * 2.3 ** 2) * t) < 3);
  for (const bore of bores) {
    assert.deepEqual([...bore.levels].sort(), [0, Math.round(t * 1000)]);
    assert(bore.min >= 2.29 && bore.min <= 2.3);
  }
  vec(bounds.min, [-55, -15, 0]);
  return { dimensions, triangles: count, volume, minimumRadius: Math.min(...bores.map((b) => b.min)) };
}
function node(scene, id) {
  const obj = scene.getObjectByName(id);
  assert(obj, 'Missing exported node ' + id);
  return obj;
}
function position(scene, id) {
  return node(scene, id).getWorldPosition(new Vector3());
}
function pallet(scene) {
  const check = (id, center, size) => {
    const box = new Box3().setFromObject(node(scene, id), true);
    vec(box.getCenter(new Vector3()), center);
    vec(box.getSize(new Vector3()), size);
  };
  for (let i = 0; i < 3; i++) check('runner' + i, [(i - 1) * 0.54, 0.05, 0], [0.09, 0.1, 0.8]);
  for (let i = 0; i < 5; i++) check('deck' + i, [0, 0.1125, (i - 2) * 0.16], [1.2, 0.025, 0.16]);
  for (let i = 0; i < 73; i++)
    check(
      'brick' + i,
      [((i % 6) - 2.5) * 0.2, 0.1575 + 0.065 * Math.floor(i / 24), ((Math.floor(i / 6) % 4) - 1.5) * 0.1],
      [0.194, 0.065, 0.094],
    );
  vec(new Box3().setFromObject(scene, true).getSize(new Vector3()), [1.2, 0.385, 0.8]);
}
function animate(scene, clips, duration, channels) {
  assert.equal(clips.length, 1);
  assert.equal(clips[0].tracks.length, channels);
  near(clips[0].duration, duration);
  const mixer = new AnimationMixer(scene);
  const action = mixer.clipAction(clips[0]).setLoop(LoopOnce, 1);
  action.clampWhenFinished = true;
  action.play();
  return (time) => {
    mixer.setTime(time);
    scene.updateMatrixWorld(true);
  };
}
function lift(scene, clips) {
  const pose = animate(scene, clips, 4, 3);
  let maxError = 0,
    min = Infinity,
    max = 0;
  for (let i = 0; i <= 1000; i++) {
    pose(i * 0.004);
    const tip = position(scene, 'Rod_eye'),
      base = position(scene, 'Base_eye'),
      pin = position(scene, 'Arm_pin'),
      fixed = position(scene, 'Base_pin');
    maxError = Math.max(
      maxError,
      Math.hypot(pin.x - tip.x, pin.y - tip.y),
      Math.hypot(base.x - fixed.x, base.y - fixed.y),
    );
    const length = tip.distanceTo(base);
    min = Math.min(min, length);
    max = Math.max(max, length);
  }
  assert(maxError < 0.0001);
  near(max - min, 0.36219);
  return { maxPinErrorMm: maxError * 1000, strokeMm: (max - min) * 1000 };
}
function excavator(scene, clips) {
  const pose = animate(scene, clips, 6, 10);
  const z = new Vector3(0, 0, 1),
    y = new Vector3(0, 1, 0);
  let worst = 0;
  for (let i = 0; i <= 120; i++) {
    pose(i * 0.05);
    const r = (a, b, c) => {
      const k = Math.min(3, Math.floor(i / 30)),
        frames = [0, a, b, c, 0];
      return ((frames[k] + (frames[k + 1] - frames[k]) * (i / 30 - k)) * Math.PI) / 180;
    };
    const swing = r(0, 45, 45),
      boom = r(8, 22, 12),
      stick = r(-12, -18, 5),
      curl = r(-22, -35, 10);
    const tip = new Vector3(0.48, -0.41, 0)
      .applyAxisAngle(z, curl)
      .add(new Vector3(0.6, -1.38, 0))
      .applyAxisAngle(z, stick)
      .add(new Vector3(1.55, 1.05, 0))
      .applyAxisAngle(z, boom)
      .add(new Vector3(0.55, 0.6, 0))
      .applyAxisAngle(y, swing)
      .add(new Vector3(0, 0.74, 0));
    worst = Math.max(worst, tip.distanceTo(position(scene, 'tooth2')));
    for (const side of ['L', 'R'])
      for (let n = 0; n < 3; n++) {
        const mark = position(scene, 'roller' + side + n + 'mark');
        const expected = new Vector3(0.105, 0, 0)
          .applyAxisAngle(z, r(90, 90, 0))
          .add(new Vector3(n - 1, 0.34, side === 'L' ? -0.82 : 0.82));
        worst = Math.max(worst, mark.distanceTo(expected));
      }
    vec(position(scene, 'base'), [0, 0.57, 0]);
  }
  assert(worst < 0.0001, 'Excavator tracking error in m ' + worst);
  return { maxErrorMm: worst * 1000 };
}
export async function verify(out) {
  registerHeadlessNodeKernels();
  const bytes = (path) => readFile(join(out, 'output', path));
  const project = async (name) => decodeProject(await bytes(name + '.moduleproj'));
  // Require the same preview deliverables even when a candidate merges calls.
  for (const group of [
    ['plate'],
    ['pallet'],
    ['excavator', 'raised'],
    ['hydraulic-lift/lowered', 'hydraulic-lift/half', 'hydraulic-lift/raised'],
  ]) {
    const views = [];
    for (const id of group) {
      const { width, height, data } = PNG.sync.read(await bytes(id + '.png'));
      assert(width >= 512 && height >= 512 && width === height, 'Missing full-size sheet ' + id);
      assert(new Set(data).size > 8, 'Empty preview ' + id);
      assert(!views.some((previous) => previous.equals(data)), 'Repeated pose ' + id);
      views.push(data);
    }
  }
  const scored = {};
  for (const name of ['plate-create', 'plate-edit', 'pallet', 'hydraulic-lift', 'excavator']) {
    const { results, trace } = JSON.parse(await readFile(join(out, name + '.json'), 'utf8'));
    const values = (tool) => results.filter((_, i) => trace[i].tool === tool);
    const last = (tool) => values(tool).at(-1).result;
    assert.deepEqual(last('validate_scene'), []);
    const edit = name === 'plate-edit';
    if (edit || name === 'plate-create') {
      const p = await project(edit ? 'plate-edited' : 'plate');
      const pitch = edit ? 72 : 68,
        t = edit ? 6.35 : 5;
      const binding = p.engineering.bindings.find((b) => b.plate);
      assert(binding, 'No editable plate binding');
      const params = Object.values(p.engineering.parametersById);
      const expected = (3300 - 2 * Math.PI * 2.3 ** 2) * t;
      near(last('measure_body').volume * 1e9, expected, 0.0005);
      for (const [param, value] of Object.entries({ pitch, thickness: t, bore: 4.6 })) {
        const item = params.find((v) => (v.local?.name ?? v.name) === param);
        near(item.expression.value * 1000, value);
      }
      if (edit) {
        const original = await project('plate');
        const source = original.engineering.bindings.find((b) => b.plate);
        assert.equal(binding.objectId, source.objectId);
        assert.equal(binding.featureId, source.featureId);
        assert.deepEqual(
          params.map((p) => p.id).sort(),
          Object.keys(original.engineering.parametersById).sort(),
        );
        const [preview, commit, bad] = values('update_part_parameters');
        assert.equal(bad.code, 'HOLE_OUTSIDE_PLATE');
        assert.equal(bad.details.path, 'features[1].x');
        assert(!preview.result.committed && commit.result.committed);
        assert.deepEqual(preview.result.changed, commit.result.changed);
        assert.equal(preview.revision, values('inspect_part_parameters')[0].revision);
        assert.equal(commit.revision, preview.revision + 1);
        assert.equal(values('inspect_part_parameters').at(-1).revision, commit.revision);
        for (const [param, value] of Object.entries({ pitch, thickness: t }))
          near(last('inspect_part_parameters').parameters.find((p) => p.name === param).value * 1000, value);
      }
      scored[name] = checkPlate(await bytes(edit ? 'plate.stl' : 'original.stl'), pitch / 2, t);
      continue;
    }
    const file = name === 'hydraulic-lift' ? 'hydraulic-lift/lift' : name;
    await project(file);
    const valid = last('validate_glb_file');
    assert(valid.valid && valid.numErrors === 0);
    const data = Uint8Array.from(await bytes(file + '.glb')).buffer;
    const { scene, animations } = await new GLTFLoader().parseAsync(data, '');
    let bodies = 0,
      triangles = 0;
    scene.traverse((o) => {
      if (o.isMesh) {
        bodies++;
        triangles += (o.geometry.index?.count ?? o.geometry.attributes.position.count) / 3;
      }
    });
    assert.equal(bodies, { pallet: 81, 'hydraulic-lift': 9, excavator: 41 }[name]);
    let check = {};
    if (name === 'pallet') {
      assert.equal(animations.length, 0);
      pallet(scene);
    } else if (name === 'excavator') check = excavator(scene, animations);
    else {
      const envelope = last('validate_mechanism_envelope');
      assert(envelope.valid && envelope.samples === 101 && envelope.maximumResidual < 1e-8);
      const rig = decodeMechanismSidecar(await bytes(file + '.mechanism.json'));
      await verifyMechanismAsset(data, rig);
      assert.equal(rig.mechanisms[0].id, envelope.mechanismId);
      check = lift(scene, animations);
    }
    scored[name] = { bodies, triangles, bytes: data.byteLength, warnings: valid.numWarnings, ...check };
  }
  await writeFile(join(out, 'checks.json'), JSON.stringify(scored, null, 2) + '\n');
  console.log('All five passed', scored);
}

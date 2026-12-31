import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { AnimationMixer, Box3, Matrix4 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { validateBytes } from 'gltf-validator';
import { exportGameAsset } from '../scripts/game/index.ts';
import { loadRigid } from '../scripts/quality.ts';
import { measure } from '../scripts/game/metrics.ts';
const roles = {
  original: ['solid', 'mount'],
  plate: ['solid', 'mount'],
  pallet: ['runner1', 'pickup'],
  lift: ['Hinge_pin', 'pivot'],
  excavator: ['bucketPin', 'bucket'],
  loader: ['wrist', 'bucket'],
};
function poses({ scene, animations }, batches = []) {
  const mixer = new AnimationMixer(scene);
  for (const clip of animations) mixer.clipAction(clip).play();
  return [0, 0.25, 0.5, 0.75, 0.99].map((t) => {
    mixer.setTime(t * (animations[0]?.duration ?? 0));
    scene.updateMatrixWorld(true);
    const matrices = new Map();
    scene.traverse((m) => {
      if (!m.isMesh) return;
      if (!m.isInstancedMesh) matrices.set(m.name, m.matrixWorld.clone());
      else {
        const parts = batches.find((g) => g.name === m.name).parts;
        assert.equal(parts.length, m.count);
        parts.forEach((p, i) => {
          const mat = new Matrix4();
          m.getMatrixAt(i, mat);
          matrices.set(p, mat.premultiply(m.matrixWorld));
        });
      }
    });
    return matrices;
  });
}
async function reload(bytes) {
  // Node lacks ImageBitmap. Skip only the PNG for pose checks, validate the complete GLB separately.
  const data = Buffer.from(bytes),
    end = 20 + data.readUInt32LE(12);
  const doc = JSON.parse(data.toString('utf8', 20, end));
  delete doc.images;
  delete doc.textures;
  for (const m of doc.materials) if (m.pbrMetallicRoughness) delete m.pbrMetallicRoughness.baseColorTexture;
  data.fill(32, 20, end);
  data.write(JSON.stringify(doc), 20);
  return new GLTFLoader().parseAsync(Uint8Array.from(data).buffer, '');
}
export async function game(out) {
  const dest = resolve(out, 'game');
  await mkdir(dest);
  const read = async (p) => JSON.parse(await readFile(p, 'utf8'));
  const results = [];
  for (const { file } of await read(resolve(out, 'quality.json'))) {
    const id = file.split('/').pop().split('.')[0];
    const [part, role] = roles[id];
    const filePath = resolve(out, 'output', file),
      directory = resolve(dest, id);
    const { manifest } = await exportGameAsset({
      filePath,
      directory,
      sockets: [{ part, role }],
      strict: true,
      budget: { triangles: 5000, drawCalls: 55, materials: 6, bytes: 125000 },
    });
    const { source, variants } = await read(manifest);
    const v = variants[0],
      levels = [];
    const original = await loadRigid(filePath);
    const box = new Box3().setFromObject(original.scene, true);
    const reference = poses(original);
    assert.equal(v.collision.length, reference[0].size);
    assert(v.footprint.supports.length && v.sockets[0].role === role);
    for (const f of v.files) {
      const data = await readFile(resolve(directory, f.file));
      const { issues } = await validateBytes(data);
      assert.equal(issues.numErrors + issues.numWarnings, 0);
      assert.deepEqual(measure(data).metrics, f.metrics);
      const model = await reload(data);
      assert.deepEqual(
        model.animations.map((c) => [c.name, c.tracks.length, c.duration]),
        original.animations.map((c) => [c.name, c.tracks.length, c.duration]),
      );
      if (!f.level) {
        const bounds = new Box3().setFromObject(model.scene, true);
        for (const key of ['min', 'max']) assert(bounds[key].distanceTo(box[key]) < 0.00001, id + ' bounds');
      }
      poses(model, f.batches).forEach((pose, i) => {
        assert.equal(pose.size, reference[i].size);
        for (const [name, m] of reference[i])
          assert(
            m.elements.every((x, j) => Math.abs(x - pose.get(name).elements[j]) < 0.00001),
            id + ' ' + name,
          );
      });
      levels.push({ ...f.metrics, violations: f.failures.length, warnings: issues.numWarnings });
    }
    assert.equal(levels.length, 3);
    results.push({
      id,
      file,
      source,
      levels,
      manifestBytes: (await readFile(manifest)).length,
      colliders: v.collision.length,
      supports: v.footprint.supports.length,
      role,
    });
  }
  await writeFile(resolve(out, 'game.json'), JSON.stringify(results, null, 2));
}

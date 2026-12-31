import { it, expect } from 'vitest';
import {
  Mesh,
  MeshStandardMaterial,
  BoxGeometry,
  Group,
  SphereGeometry,
  NumberKeyframeTrack,
  AnimationClip,
} from 'three';
import { mkdtemp, rm, writeFile, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PNG } from 'pngjs';
import { simplify } from '../scripts/game/lod';
import { consolidate } from '../scripts/game/materials';
import { atlas } from '../scripts/game/atlas';
import { batches } from '../scripts/game/instances';
import { collision, footprint, sockets } from '../scripts/game/physics';
import { paint } from '../scripts/game/variant';
import { exportGameAsset } from '../scripts/game/index';
function boxes() {
  const root = new Group();
  return ['a', 'b', 'c'].map((name, i) => {
    const m = new Mesh(new BoxGeometry(), new MeshStandardMaterial());
    m.name = name;
    m.position.set(i * 2, i === 2 ? 2 : 0, 0);
    root.add(m);
    return m;
  });
}
it('simplifies curved meshes independently of the source', async () => {
  const g = new SphereGeometry();
  const low = await simplify(g, 2);
  expect(low.index!.count).toBeLessThan(g.index!.count);
  expect((await simplify(g, 0)).index!.count).toBe(g.index!.count);
});
it('retains roughness differences', () => {
  const m = boxes();
  m[0].material.roughness = 0.1;
  expect(consolidate(m)).toBe(2);
});
it('maps distinct colors to texel centers', () => {
  const m = boxes();
  m[0].material.color.set(0xff0000);
  const png = PNG.sync.read(atlas(m));
  expect([...png.data.slice(0, 4)]).toEqual([255, 0, 0, 255]);
  expect(m.map((x) => x.geometry.getAttribute('uv').getX(0))).toEqual([0.25, 0.75, 0.75]);
});
it('skips animation targets when batching siblings', () => {
  const m = boxes();
  consolidate(m);
  const clip = new AnimationClip('pose', 1, [new NumberKeyframeTrack('a.position[x]', [0, 1], [0, 2])]);
  expect(batches(m, [clip])[0].parts).toEqual(['b', 'c']);
});
it('preserves part-local box axes and world placement', () => {
  const c = collision(boxes())[1];
  expect(c.size).toEqual([1, 1, 1]);
  expect(c.matrix[12]).toBe(2);
});
it('separates contact and projected hulls', () => {
  const f = footprint(boxes());
  expect(f.supports).toEqual(['a', 'b']);
  expect(f.offsetY).toBe(0.5);
  expect(Math.max(...f.outline.map((p) => p[0]))).toBe(4.5);
});
it('resolves attachment positions and rejects invalid directions', () => {
  const m = boxes(),
    ref = { part: 'c', role: 'hook' };
  expect(sockets(m, [ref])[0].position).toEqual([4, 2, 0]);
  expect(() => sockets(m, [{ ...ref, direction: [0, 0, 0] }])).toThrow();
});
async function fixture(run: (filePath: string, directory: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'game-'));
  try {
    const file = join(root, 'triangle.stl');
    const b = Buffer.alloc(134);
    b.writeUInt32LE(1, 80);
    b.writeFloatLE(1, 92);
    b.writeFloatLE(100, 108);
    b.writeFloatLE(100, 124);
    await writeFile(file, b);
    await run(file, join(root, 'package'));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
it('rolls back a failed strict budget and reports advisory violations', () =>
  fixture(async (filePath, directory) => {
    const args = { filePath, directory, budget: { bytes: 1 } };
    await expect(exportGameAsset({ ...args, strict: true })).rejects.toThrow(/Budget/);
    expect((await exportGameAsset(args)).violations).toBe(3);
  }));
it('applies deterministic palette choices with named overrides', () => {
  const a = boxes(),
    b = boxes();
  for (const group of [a, b])
    paint(group, { id: 'blue', palette: ['#000000', '#ffffff'], seed: 81, paint: { a: '#0000ff' } });
  expect(a.map((m) => m.material.color.getHex())).toEqual(b.map((m) => m.material.color.getHex()));
  expect(a[0].material.color.getHex()).toBe(255);
});
it('creates independent Foundry Vale variants and protects existing packages', () =>
  fixture(async (filePath, directory) => {
    const args = { filePath, directory, variants: [{ id: 'base' }, { id: 'large', scale: 2 }] };
    const { manifest } = await exportGameAsset(args);
    const m = JSON.parse(await readFile(manifest, 'utf8'));
    expect(m.variants[1].footprint.outline[1][0]).toBeCloseTo(0.2);
    expect(await readdir(directory)).toHaveLength(7);
    await expect(exportGameAsset(args)).rejects.toThrow(/EEXIST/);
    expect(await readdir(directory)).toHaveLength(7);
  }));

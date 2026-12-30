import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { Vector3, Box3 } from 'three';

const file = await readFile(process.argv[2]);
const count = file.readUInt32LE(80);
assert.equal(file.length, 84 + 50 * count);
const bounds = new Box3(),
  edges = new Map(),
  bores = [-36, 36].map((x) => ({ x, min: Infinity, max: 0, levels: new Set() }));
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
dimensions.forEach((d, i) => assert(Math.abs(d - [110, 30, 6.35][i]) < 0.0001));
assert(Math.abs(volume - (3300 - 2 * Math.PI * 2.3 ** 2) * 6.35) < 3);
for (const bore of bores) {
  assert.deepEqual([...bore.levels].sort(), [0, 6350]);
  assert(bore.min >= 2.29 && bore.min <= 2.3);
}
console.log(
  JSON.stringify(
    {
      dimensions,
      triangles: count,
      pairedEdges: edges.size,
      signedVolume: volume,
      bores: bores.map((b) => ({ ...b, levels: [...b.levels] })),
    },
    null,
    2,
  ),
);

import { writeFile } from 'node:fs/promises';
import { Matrix4, Vector3 } from 'three';
import { compileVehicle } from '../src/vehicle/compiler.ts';
import { fixture } from '../src/vehicle/fixtures.ts';
import { primitives, sweepCache, overlaps } from '../src/vehicle/clearance.ts';
import { packSweep } from '../src/vehicle/package.ts';
import { sampleVehicleRig, rad } from '../src/vehicle/runtime.ts';
import assert from 'node:assert/strict';
const records = [];
let seed = 731;
const random = () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 2 ** 32;
function time(fn, n) {
  const runs = [];
  for (let i = 0; i < n; i++) {
    const t = performance.now();
    fn();
    runs.push(performance.now() - t);
  }
  runs.sort((a, b) => a - b);
  return [runs[Math.floor(n / 2)], runs[Math.ceil(n * 0.95) - 1]];
}
for (const id of ['front', 'hinge', 'tracks', 'rear', 'tow', 'wide', 'multi', 'stationary']) {
  const recipe = id === 'wide' ? fixture('tow', 4) : fixture(id),
    t0 = performance.now(),
    p = compileVehicle(recipe),
    compileMs = performance.now() - t0;
  const moves = primitives(p),
    q = moves.find((x) => x.id === 'forwardLeft') ?? moves[0];
  const cold = time(() => sweepCache()(p, q.initial, q.controls), 12),
    cache = sweepCache();
  cache(p, q.initial, q.controls);
  const warm = time(() => cache(p, q.initial, q.controls), 100);
  let cacheBytes = 0,
    samples = 0,
    misses = 0,
    maxErrorM = 0,
    excess = 0,
    comparisons = 0,
    falsePositives = 0,
    probes = 0;
  for (const { sweep } of moves) {
    cacheBytes += (await packSweep(sweep, 'bench')).buffer.byteLength;
    let i = 0;
    for (const slice of sweep.slices) {
      const { states } = sweep;
      while (states[i + 1].timeS < slice.toS - 1e-9) i++;
      const a = states[i],
        b = states[i + 1],
        ra = sampleVehicleRig(p, a),
        rb = sampleVehicleRig(p, b);
      for (let j = 0; j <= 4; j++) {
        const u = (slice.fromS + ((slice.toS - slice.fromS) * j) / 4 - a.timeS) / (b.timeS - a.timeS);
        const mix = (x, y) => x + u * (y - x);
        const root = new Matrix4()
          .makeRotationY(mix(a.yawRad, b.yawRad))
          .setPosition(mix(a.xM, b.xM), 0, mix(a.zM, b.zM));
        const transforms = new Map();
        for (const frame of p.frames) {
          const m = frame.parent ? transforms.get(frame.parent).clone() : root.clone();
          const v = new Vector3(...frame.rest);
          if (frame.axis)
            m.multiply(new Matrix4().makeTranslation(v))
              .multiply(
                new Matrix4().makeRotationAxis(
                  new Vector3(...frame.axis),
                  mix(ra[frame.id], rb[frame.id]) * rad,
                ),
              )
              .multiply(new Matrix4().makeTranslation(v.negate()));
          transforms.set(frame.id, m);
        }
        samples++;
        for (const [idx, piece] of p.pieces.entries()) {
          const box = slice.boxes[idx],
            min = [Infinity, Infinity, Infinity],
            max = min.map((x) => -x);
          for (let k = 0; k < 8; k++) {
            const pt = new Vector3(...piece.center.map((x, r) => x + ((k >> r) & 1 ? 1 : -1) * piece.half[r]))
              .applyMatrix4(transforms.get(piece.parent) ?? root)
              .toArray();
            for (let r = 0; r < 3; r++) {
              min[r] = Math.min(pt[r], min[r]);
              max[r] = Math.max(pt[r], max[r]);
            }
          }
          const gap = Math.max(...min.map((v, r) => Math.max(box.min[r] - v, max[r] - box.max[r])));
          maxErrorM = Math.max(maxErrorM, gap);
          if (gap > 1e-9) misses++;
          const area = (b) => (b.max[0] - b.min[0]) * (b.max[2] - b.min[2]);
          excess += area(box) - area({ min, max });
          comparisons++;
          const probe = box.min.map((x, r) => x + random() * (box.max[r] - x));
          const thin = { min: probe, max: probe.map((x) => x + 0.001) };
          if (!overlaps({ min, max }, thin)) falsePositives++;
          probes++;
        }
      }
    }
  }
  const record = {
    id,
    compileMs,
    profileBytes: JSON.stringify(p).length,
    cacheBytes,
    peakKiB: process.resourceUsage().maxRSS,
    warm,
    cold,
    samples,
    maxErrorM,
    misses,
    excessM2: excess / comparisons,
    probes,
    falsePositives,
    primitives: moves.length,
    maxInflationM: Math.max(...moves.map((m) => m.sweep.errorM)),
  };
  console.log(record);
  assert.equal(misses, 0);
  records.push(record);
}
await writeFile(
  process.argv[2] || 'output/vehicle-bench.json',
  JSON.stringify({ seed: 731, records }, null, 2),
);

import type { CadDisplay } from './types';

const cross = (a: number[], b: number[], c: number[]) => [
  (b[1] - a[1]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[1] - a[1]),
  (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]),
  (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]),
];
function envelope(display: CadDisplay, indices = display.indices, faceIds = display.triangleFaceIds) {
  const bounds = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  let volume = 0;
  const coverage = new Set<string>();
  for (let i = 0; i < indices.length; i += 3) {
    const points = indices.slice(i, i + 3).map(id => display.positions.slice(id * 3, id * 3 + 3));
    const [a, b, c] = points, n = cross(a, b, c);
    volume += a.reduce((sum, value, k) => sum + value * n[k], 0) / 6;
    points.forEach(p => p.forEach((v, k) => { bounds[k] = Math.min(bounds[k], v); bounds[k + 3] = Math.max(bounds[k + 3], v); }));
    if (n.some(v => v !== 0)) coverage.add(faceIds[i / 3]);
  }
  return { bounds, volume, coverage };
}
/** Only repeated *exact double-precision positions* are redundant pole cells.
 * Float32-only collapse is a detail/scale error, never permission to erase area. */
export function cleanCadTessellation(display: CadDisplay) {
  const kept: number[] = [], faceIds: string[] = [], removed: { triangle: number; faceId: string }[] = [];
  for (let i = 0; i < display.indices.length; i += 3) {
    const ids = display.indices.slice(i, i + 3);
    const points = ids.map(id => display.positions.slice(id * 3, id * 3 + 3));
    const duplicate = points.some((p, j) => points.slice(j + 1).some(q => p.every((v, k) => v === q[k])));
    if (duplicate) removed.push({ triangle: i / 3, faceId: display.triangleFaceIds[i / 3] });
    else { kept.push(...ids); faceIds.push(display.triangleFaceIds[i / 3]); }
  }
  if (!removed.length) return { display, removed };
  const before = envelope(display), after = envelope(display, kept, faceIds);
  // Coverage of every area-bearing face and all extremal positions must remain;
  // no normal/UV seam welding and no nonzero signed-volume contribution is lost.
  if (before.bounds.some((v, i) => v !== after.bounds[i]) || before.volume !== after.volume ||
    before.coverage.size !== after.coverage.size || !kept.length)
    throw new Error('Redundant CAD pole cleanup would change bounds, signed volume or surface coverage.');
  const remap = new Map<number, number>(), positions: number[] = [], normals: number[] = [], uvs: number[] = [];
  const indices = kept.map(id => {
    let mapped = remap.get(id);
    if (mapped === undefined) {
      mapped = remap.size; remap.set(id, mapped);
      positions.push(...display.positions.slice(id * 3, id * 3 + 3));
      normals.push(...display.normals.slice(id * 3, id * 3 + 3));
      if (display.uvs) uvs.push(...display.uvs.slice(id * 2, id * 2 + 2));
    }
    return mapped;
  });
  return { display: { ...display, positions, normals, indices, triangleFaceIds: faceIds,
    ...(display.uvs ? { uvs } : {}) }, removed };
}

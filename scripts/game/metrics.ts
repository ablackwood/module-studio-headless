import { z } from 'zod';
import type { Part } from './lod';
const count = z.number().int().nonnegative().optional();
export const budget = z
  .object({ triangles: count, drawCalls: count, materials: count, bytes: count })
  .strict();
export function source(meshes: Part[], bytes: number) {
  return {
    triangles: meshes.reduce(
      (n, m) => n + (m.geometry.index ?? m.geometry.getAttribute('position')).count / 3,
      0,
    ),
    instances: 0,
    drawCalls: meshes.length,
    materials: new Set(meshes.map((m) => m.material)).size,
    bytes,
  };
}
type NodeRef = {
  mesh?: number;
  extensions?: { EXT_mesh_gpu_instancing?: { attributes: Record<string, number> } };
};
export function measure(bytes: Buffer, limits: z.infer<typeof budget> = {}) {
  const d = JSON.parse(bytes.toString('utf8', 20, 20 + bytes.readUInt32LE(12)));
  const metrics = {
    triangles: 0,
    instances: 0,
    drawCalls: 0,
    materials: d.materials.length,
    bytes: bytes.length,
  };
  for (const n of d.nodes as NodeRef[]) {
    if (n.mesh === undefined) continue;
    const attrs = n.extensions?.EXT_mesh_gpu_instancing?.attributes;
    const copies = attrs ? d.accessors[Object.values(attrs)[0]].count : 1;
    if (attrs) metrics.instances += copies;
    for (const p of d.meshes[n.mesh].primitives) {
      metrics.drawCalls++;
      metrics.triangles += (copies * d.accessors[p.indices ?? p.attributes.POSITION].count) / 3;
    }
  }
  const failures = [];
  for (const key of Object.keys(limits) as (keyof typeof limits)[]) {
    const limit = limits[key];
    if (limit !== undefined && metrics[key] > limit) failures.push({ key, limit, actual: metrics[key] });
  }
  return { metrics, failures };
}

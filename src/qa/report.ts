import { z } from 'zod';
import { Vector3, type Object3D, type AnimationClip } from 'three';
import { bodies, topology, type Finding, finding } from './geometry';
import {
  dimensions,
  dimension,
  connection,
  disconnected,
  collision,
  conflicts,
  alignment,
  align,
  bounds,
} from './spatial';
import { motion, sweep } from './motion';
import { printing, manufacture } from './print';
export const options = z.strictObject({
  dimensions: z.array(dimension).max(128).optional(),
  connection: connection.optional(),
  collision: collision.optional(),
  alignment: z.array(alignment).max(128).optional(),
  motion: motion.optional(),
  printing: printing.optional(),
  limit: z.number().int().min(0).max(100).default(8),
  listParts: z.boolean().default(false),
});
export function audit(root: Object3D, clips: AnimationClip[], input: z.input<typeof options> = {}) {
  const s = options.parse(input),
    parts = bodies(root),
    issues: Finding[] = [];
  let triangles = 0,
    shells = 0;
  for (const p of parts) {
    const r = topology(p, !!s.printing);
    triangles += r.triangles;
    shells += r.shells;
    issues.push(...r.issues);
    if (r.shells > 1 && !s.printing) issues.push(finding('multipleShells', p.id, r.shells, 'review'));
  }
  if (s.dimensions) issues.push(...dimensions(parts, s.dimensions));
  if (s.connection) issues.push(...disconnected(parts, s.connection));
  if (s.collision) for (const f of conflicts(parts, s.collision)) issues.push(f);
  if (s.alignment) issues.push(...align(parts, s.alignment));
  if (s.printing) issues.push(...manufacture(parts, shells, s.printing));
  let envelope;
  if (s.motion) {
    const { issues: findings, ...result } = sweep(root, clips, s.motion);
    for (const f of findings) issues.push(f);
    envelope = result;
  }
  const errors = issues.filter((i) => i.level === 'error').length;
  issues.sort((a, b) => a.level.localeCompare(b.level));
  return {
    status: errors ? 'fail' : issues.length ? 'review' : 'pass',
    meshes: parts.length,
    triangles,
    shells,
    size: bounds(parts)
      .getSize(new Vector3())
      .toArray()
      .map((x) => +x.toFixed(8)),
    errors,
    reviews: issues.length - errors,
    issues: issues.slice(0, s.limit),
    omitted: Math.max(0, issues.length - s.limit),
    envelope,
    parts: s.listParts ? parts.map((p) => p.id) : undefined,
  };
}

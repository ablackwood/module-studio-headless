import { z } from 'zod';
import { Box3 } from 'three';
import { clearance, pose, checkOptions } from '../assembly/clearance';
import type { Model } from '../assembly/layout';
export const inspection = checkOptions
  .omit({ poses: true })
  .extend({ samples: z.number().int().min(2).max(129).default(17) });
export function inspectMotion(model: Model, options: z.input<typeof inspection> = {}) {
  const { samples, ...checks } = inspection.parse(options);
  const times = new Set(Array.from({ length: samples }, (_, i) => i / (samples - 1)));
  for (const j of model.joints) for (const k of j.keys) times.add(k.at);
  const poses = [...times].sort((a, b) => a - b),
    bounds = new Box3();
  for (const t of poses) for (const p of pose(model, t)) bounds.union(p.aabb);
  const issues: ReturnType<typeof clearance>['issues'] = [];
  let total = 0,
    checked = 0,
    interferences = 0;
  for (let i = 0; i < poses.length; i += 33) {
    const result = clearance(model, { ...checks, poses: poses.slice(i, i + 33) });
    issues.push(...result.issues.slice(0, checks.limit - issues.length));
    total += result.total;
    checked += result.checked;
    interferences += result.interferences;
  }
  return {
    samples: poses.length,
    min: bounds.min.toArray(),
    max: bounds.max.toArray(),
    total,
    checked,
    interferences,
    issues,
    truncated: issues.length < total,
  };
}

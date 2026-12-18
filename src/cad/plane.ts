import type { Vec3 } from '../model/types';
import type { CadExtrusionOptions } from './types';
import { Vector3 } from 'three';

export function extrusionDirection(normal: Vec3, options: CadExtrusionOptions, xAxis?: Vec3): Vec3 {
  const n = new Vector3(...normal).normalize();
  const x = new Vector3(...(xAxis ?? cadPlaneAxes(n.toArray()).x)).normalize(), y = n.clone().cross(x);
  const tilt = (options.tiltAngle ?? 0) * Math.PI / 180, bearing = (options.tiltDirection ?? 0) * Math.PI / 180;
  return n.multiplyScalar(Math.cos(tilt)).addScaledVector(x, Math.sin(tilt) * Math.cos(bearing))
    .addScaledVector(y, Math.sin(tilt) * Math.sin(bearing)).normalize().toArray();
}

/** Deterministic right-handed face coordinates, independent of render triangles. */
export function cadPlaneAxes(normal: Vec3): { x: Vec3; y: Vec3 } {
  const length = Math.hypot(...normal);
  if (!Number.isFinite(length) || Math.abs(length - 1) > 1e-7) throw new Error('A verified unit planar normal is required.');
  const reference: Vec3 = Math.abs(normal[0]) < .9 ? [1, 0, 0] : [0, 1, 0];
  const dot = reference.reduce((sum, n, i) => sum + n * normal[i], 0);
  const projected = reference.map((n, i) => n - dot * normal[i]) as Vec3;
  const scale = Math.hypot(...projected);
  const x = projected.map(n => n / scale) as Vec3;
  const y: Vec3 = [normal[1] * x[2] - normal[2] * x[1],
    normal[2] * x[0] - normal[0] * x[2], normal[0] * x[1] - normal[1] * x[0]];
  return { x, y };
}

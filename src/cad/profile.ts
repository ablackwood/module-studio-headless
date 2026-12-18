/** Native polygon tolerance in meters, independent of display tessellation. */
export const PROFILE_TOLERANCE = 1e-9;
export function validateCadProfile(value: unknown, radial = false): asserts value is [number, number][] {
  const fail = (message: string): never => { throw new Error(`Profile: ${message}`); };
  if (!Array.isArray(value) || value.length < 3 || value.length > 64) fail('use 3–64 points.');
  const points = value as [number, number][];
  if (!points.every(p => Array.isArray(p) && p.length === 2 && p.every(n => Number.isFinite(n) && Math.abs(n) <= 10)))
    fail('coordinates must be finite and between −10000 and 10000 mm.');
  if (radial && points.some(p => p[0] < 0)) fail('radius cannot be negative or cross the Z axis.');
  const cross = (a: number[], b: number[], c: number[]) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const on = (a: number[], b: number[], p: number[]) => Math.abs(cross(a, b, p)) <= PROFILE_TOLERANCE * Math.hypot(b[0] - a[0], b[1] - a[1]) &&
    p[0] >= Math.min(a[0], b[0]) - PROFILE_TOLERANCE && p[0] <= Math.max(a[0], b[0]) + PROFILE_TOLERANCE &&
    p[1] >= Math.min(a[1], b[1]) - PROFILE_TOLERANCE && p[1] <= Math.max(a[1], b[1]) + PROFILE_TOLERANCE;
  let area = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i], b = points[(i + 1) % points.length], c = points[(i + 2) % points.length];
    if (Math.hypot(a[0] - b[0], a[1] - b[1]) <= PROFILE_TOLERANCE) fail('adjacent points must differ; do not repeat the first point at the end.');
    if (on(a, b, c) || on(b, c, a)) fail('adjacent segments must not overlap or backtrack.');
    area += a[0] * b[1] - b[0] * a[1];
    for (let j = i + 1; j < points.length; j++) {
      if (j === i + 1 || i === 0 && j === points.length - 1) continue;
      const c = points[j], d = points[(j + 1) % points.length];
      if (on(a, b, c) || on(a, b, d) || on(c, d, a) || on(c, d, b) ||
        cross(a, b, c) * cross(a, b, d) < 0 && cross(c, d, a) * cross(c, d, b) < 0) fail('outline must not cross or touch itself.');
    }
  }
  if (Math.abs(area) <= 1e-14) fail('outline must enclose an area.');
}

import { Vector3 } from 'three';
import type { CadSketch, CadSketchContour, SketchPoint } from './types';
import { PROFILE_TOLERANCE as T } from './profile';
import { validateSketchConstraints } from './constraints';

const tau = Math.PI * 2;
const angle = (a: number) => (a % tau + tau) % tau;
const distance = (a: SketchPoint, b: SketchPoint) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const cross = (a: SketchPoint, b: SketchPoint) => a[0] * b[1] - a[1] * b[0];
const sub = (a: SketchPoint, b: SketchPoint): SketchPoint => [a[0] - b[0], a[1] - b[1]];
export function sketchArc(start: SketchPoint, via: SketchPoint, end: SketchPoint) {
  const a = sub(via, start), b = sub(end, start), determinant = 2 * cross(a, b);
  if (distance(start, via) <= T || distance(via, end) <= T || distance(start, end) <= T ||
    Math.abs(determinant) <= T * Math.max(Math.hypot(...a), Math.hypot(...b))) {
    throw new Error('Sketch arc needs three distinct, non-collinear points.');
  }
  const aa = a[0] ** 2 + a[1] ** 2, bb = b[0] ** 2 + b[1] ** 2;
  const center: SketchPoint = [start[0] + (aa * b[1] - bb * a[1]) / determinant,
    start[1] + (a[0] * bb - b[0] * aa) / determinant];
  const radius = distance(center, start);
  if (!Number.isFinite(radius) || radius < .00000001 || radius > 10) throw new Error('Sketch arc radius must be 0.00001–10000 mm; use a line for a near-straight arc.');
  const at = (p: SketchPoint) => Math.atan2(p[1] - center[1], p[0] - center[0]);
  const begin = at(start), ccw = angle(at(end) - begin);
  const sweep = angle(at(via) - begin) < ccw ? ccw : ccw - tau;
  return { center, radius, begin, sweep };
}
type Curve = { start: SketchPoint; end: SketchPoint; arc?: ReturnType<typeof sketchArc> };
function onCurve(curve: Curve, point: SketchPoint, interior = false) {
  if (interior && (distance(curve.start, point) <= T || distance(curve.end, point) <= T)) return false;
  if (!curve.arc) {
    const d = sub(curve.end, curve.start), p = sub(point, curve.start), length = Math.hypot(...d);
    const along = (p[0] * d[0] + p[1] * d[1]) / length;
    return Math.abs(cross(d, p)) / length <= T && along >= -T && along <= length + T;
  }
  const { center, radius, begin, sweep } = curve.arc;
  const a = Math.atan2(point[1] - center[1], point[0] - center[0]);
  const progress = sweep > 0 ? angle(a - begin) : angle(begin - a);
  return Math.abs(distance(center, point) - radius) <= T &&
    (progress <= Math.abs(sweep) + T / radius || tau - progress <= T / radius);
}
function midpoint(curve: Curve): SketchPoint {
  if (!curve.arc) return [(curve.start[0] + curve.end[0]) / 2, (curve.start[1] + curve.end[1]) / 2];
  const { center, radius, begin, sweep } = curve.arc, a = begin + sweep / 2;
  return [center[0] + radius * Math.cos(a), center[1] + radius * Math.sin(a)];
}
export function sketchIntersections(a: Curve, b: Curve): { points: SketchPoint[]; overlap: boolean } {
  if (!a.arc && !b.arc) {
    const d = sub(a.end, a.start), e = sub(b.end, b.start), q = sub(b.start, a.start), det = cross(d, e);
    if (Math.abs(det) <= T * Math.max(Math.hypot(...d), Math.hypot(...e))) {
      const overlap = [a.start, a.end, midpoint(a)].some(p => onCurve(b, p, true)) ||
        [b.start, b.end, midpoint(b)].some(p => onCurve(a, p, true));
      return { points: [a.start, a.end, b.start, b.end].filter(p => onCurve(a, p) && onCurve(b, p)), overlap };
    }
    const t = cross(q, e) / det, u = cross(q, d) / det;
    return { points: t >= 0 && t <= 1 && u >= 0 && u <= 1 ? [[a.start[0] + t * d[0], a.start[1] + t * d[1]]] : [], overlap: false };
  }
  if (!a.arc || !b.arc) {
    const line = a.arc ? b : a, circle = (a.arc ? a : b).arc!, d = sub(line.end, line.start), p = sub(line.start, circle.center);
    const aa = d[0] ** 2 + d[1] ** 2, bb = 2 * (p[0] * d[0] + p[1] * d[1]), cc = p[0] ** 2 + p[1] ** 2 - circle.radius ** 2;
    const discriminant = bb ** 2 - 4 * aa * cc;
    if (discriminant < -T * T * aa) return { points: [], overlap: false };
    const root = Math.sqrt(Math.max(0, discriminant));
    return { points: [(-bb - root) / (2 * aa), (-bb + root) / (2 * aa)].map(t =>
      [line.start[0] + t * d[0], line.start[1] + t * d[1]] as SketchPoint).filter(p => onCurve(a, p) && onCurve(b, p)), overlap: false };
  }
  const ca = a.arc, cb = b.arc, d = distance(ca.center, cb.center);
  if (d <= T && Math.abs(ca.radius - cb.radius) <= T) return {
    points: [a.start, a.end, b.start, b.end].filter(p => onCurve(a, p) && onCurve(b, p)),
    overlap: [a.start, a.end, midpoint(a)].some(p => onCurve(b, p, true)) ||
      [b.start, b.end, midpoint(b)].some(p => onCurve(a, p, true)),
  };
  if (d <= T || d > ca.radius + cb.radius + T || d < Math.abs(ca.radius - cb.radius) - T) return { points: [], overlap: false };
  const along = (ca.radius ** 2 - cb.radius ** 2 + d ** 2) / (2 * d), height = Math.sqrt(Math.max(0, ca.radius ** 2 - along ** 2));
  const x = (cb.center[0] - ca.center[0]) / d, y = (cb.center[1] - ca.center[1]) / d;
  return { points: [-1, 1].map(sign => [ca.center[0] + along * x - sign * height * y,
    ca.center[1] + along * y + sign * height * x] as SketchPoint).filter(p => onCurve(a, p) && onCurve(b, p)), overlap: false };
}
export function sketchCurves(sketch: CadSketchContour): Curve[] {
  return sketch.segments.map((segment, i) => {
    const start = i ? sketch.segments[i - 1].end : sketch.start;
    return { start, end: segment.end, ...(segment.kind === 'arc' ? { arc: sketchArc(start, segment.via, segment.end) } : {}) };
  });
}
export function sketchArea(sketch: CadSketchContour): number {
  return sketchCurves(sketch).reduce((sum, c) => sum + (c.arc
    ? c.arc.radius ** 2 * c.arc.sweep + c.arc.center[0] * (c.end[1] - c.start[1]) - c.arc.center[1] * (c.end[0] - c.start[0])
    : cross(c.start, c.end)), 0) / 2;
}
export function sketchBounds(sketch: CadSketch) {
  const points = [sketch.start, ...sketch.segments.map(s => s.end)];
  for (const curve of sketchCurves(sketch)) if (curve.arc) {
    const { center, radius } = curve.arc;
    for (const a of [0, Math.PI / 2, Math.PI, Math.PI * 1.5]) {
      const p: SketchPoint = [center[0] + radius * Math.cos(a), center[1] + radius * Math.sin(a)];
      if (onCurve(curve, p)) points.push(p);
    }
  }
  return { min: [Math.min(...points.map(p => p[0])), Math.min(...points.map(p => p[1]))] as SketchPoint,
    max: [Math.max(...points.map(p => p[0])), Math.max(...points.map(p => p[1]))] as SketchPoint };
}
export function sketchPointOnSegment(sketch: CadSketchContour, index: number, point: SketchPoint, tolerance = T) {
  const segment = sketch.segments[index], start = index ? sketch.segments[index - 1].end : sketch.start;
  const curve: Curve = { start, end: segment.end, ...(segment.kind === 'arc' ? { arc: sketchArc(start, segment.via, segment.end) } : {}) };
  if (curve.arc) {
    const a = curve.arc;
    return Math.abs(distance(a.center, point) - a.radius) < tolerance &&
      onCurve(curve, [a.center[0] + a.radius * (point[0] - a.center[0]) / distance(a.center, point),
        a.center[1] + a.radius * (point[1] - a.center[1]) / distance(a.center, point)]);
  }
  const d = sub(curve.end, curve.start), p = sub(point, curve.start), length = Math.hypot(...d), along = (p[0] * d[0] + p[1] * d[1]) / length;
  return Math.abs(cross(d, p)) / length < tolerance && along >= -tolerance && along <= length + tolerance;
}
export class SketchContourError extends Error {
  constructor(message: string, readonly entities: number[], readonly contour = 0) { super(message); }
}
export function sketchContainsPoint(contour: CadSketchContour, point: SketchPoint): boolean {
  let crossings = 0;
  for (const curve of sketchCurves(contour)) {
    if (onCurve(curve, point)) return false;
    if (!curve.arc) {
      if ((curve.start[1] > point[1]) !== (curve.end[1] > point[1])) {
        const x = curve.start[0] + (point[1] - curve.start[1]) * (curve.end[0] - curve.start[0]) / (curve.end[1] - curve.start[1]);
        if (x > point[0]) crossings++;
      }
    } else {
      const { center, radius, begin, sweep } = curve.arc;
      const v = (point[1] - center[1]) / radius;
      if (Math.abs(v) >= 1) continue;
      for (const a of [Math.asin(v), Math.PI - Math.asin(v)]) {
        const progress = sweep > 0 ? angle(a - begin) : angle(begin - a);
        const derivative = Math.cos(a) * Math.sign(sweep);
        const end = Math.abs(sweep);
        // Half-open crossings include lower endpoints and exclude upper endpoints.
        if (progress < end - 1e-12 && progress > 1e-12 || Math.min(progress, tau - progress) <= 1e-12 && derivative > 0 ||
          Math.abs(progress - end) <= 1e-12 && derivative < 0) {
          if (center[0] + radius * Math.cos(a) > point[0]) crossings++;
        }
      }
    }
  }
  return crossings % 2 === 1;
}
export function sketchContours(value: CadSketch): CadSketchContour[] { return [value, ...(value.holes ?? [])]; }
export function validateCadSketch(value: CadSketch, radial = false): void {
  if (!value || value.version !== 1 || value.closed !== true || !Array.isArray(value.segments) ||
    value.segments.length < 2 || value.segments.length > 64) throw new Error('Sketch requires one closed contour with 2–64 exact line/arc segments.');
  const point = (p: unknown) => Array.isArray(p) && p.length === 2 && p.every(n => Number.isFinite(n) && Math.abs(n) <= 10);
  const vector = (p: unknown) => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite);
  const plane = value.plane;
  if (!plane || !vector(plane.origin) || plane.origin.some(n => Math.abs(n) > 10) || !vector(plane.x) || !vector(plane.y) ||
    Math.abs(Math.hypot(...plane.x) - 1) > 1e-7 || Math.abs(Math.hypot(...plane.y) - 1) > 1e-7 ||
    Math.abs(new Vector3(...plane.x).dot(new Vector3(...plane.y))) > 1e-7) throw new Error('Sketch plane requires a bounded origin and orthonormal X/Y axes.');
  if (!point(value.start) || value.segments.some(s => !s || !['line', 'arc'].includes(s.kind) ||
    typeof s.id !== 'string' || !s.id || s.id.length > 100 || !point(s.end) || (s.kind === 'arc' && !point(s.via))) ||
    new Set(value.segments.map(s => s.id)).size !== value.segments.length) throw new Error('Sketch entities require unique IDs and finite meter coordinates within ±10 m.');
  if (distance(value.start, value.segments.at(-1)!.end) > 1e-12) throw new Error('Sketch closing endpoint must equal its start.');
  const curves = sketchCurves(value);
  for (let i = 0; i < curves.length; i++) {
    if (distance(curves[i].start, curves[i].end) <= T) throw new Error('Sketch segments need distinct endpoints; use two arcs for a closed circle.');
    for (let j = i + 1; j < curves.length; j++) {
      const { points, overlap } = sketchIntersections(curves[i], curves[j]);
      const allowed = [curves[i].start, curves[i].end].filter(p => distance(p, curves[j].start) <= T || distance(p, curves[j].end) <= T);
      const adjacent = j === i + 1 || i === 0 && j === curves.length - 1;
      if (overlap || points.some(p => !adjacent || !allowed.some(a => distance(a, p) <= T))) {
        throw new SketchContourError(`Sketch segments ${i + 1} and ${j + 1} ${overlap ? 'overlap or backtrack' : 'cross or touch away from their shared endpoint'}. Select those numbered entities to correct the contour.`, [i, j]);
      }
    }
  }
  if (Math.abs(sketchArea(value)) <= 1e-14) throw new Error('Sketch must enclose a non-zero area.');
  if (radial && sketchBounds(value).min[0] < -T) throw new Error('Revolve sketch must not cross its radius-zero axis, including arc extrema.');
  if (value.holes !== undefined && (!Array.isArray(value.holes) || value.holes.length > 32)) throw new Error('Sketch supports at most 32 inner contours.');
  const contours = sketchContours(value);
  for (const [index, hole] of (value.holes ?? []).entries()) {
    if (!hole || !Array.isArray(hole.segments)) throw new Error('Every hole requires a closed line/arc contour.');
    try { validateCadSketch({ version: 1, plane: value.plane, start: hole.start, segments: hole.segments, closed: hole.closed }, radial); }
    catch (cause) {
      if (cause instanceof SketchContourError) throw new SketchContourError(`Hole ${index + 1}: ${cause.message}`, cause.entities, index + 1);
      throw cause;
    }
  }
  if (contours.reduce((n, c) => n + c.segments.length, 0) > 68) throw new Error('Sketch supports at most 68 entities across its outer boundary and holes.');
  const ids = contours.flatMap(c => c.segments.map(s => s.id));
  if (new Set(ids).size !== ids.length) throw new Error('Sketch entity IDs must be unique across all contours.');
  for (let i = 1; i < contours.length; i++) {
    if (!sketchContainsPoint(value, contours[i].start)) throw new Error(`Hole ${i} must lie strictly inside the outer contour.`);
    for (let j = 0; j < i; j++) {
      if (sketchCurves(contours[i]).some(a => sketchCurves(contours[j]).some(b => {
        const result = sketchIntersections(a, b); return result.overlap || result.points.length > 0;
      }))) throw new Error(`Hole ${i} touches or crosses contour ${j === 0 ? 'outer' : j}.`);
      if (j > 0 && (sketchContainsPoint(contours[j], contours[i].start) || sketchContainsPoint(contours[i], contours[j].start)))
        throw new Error('Nested or overlapping holes are unsupported; use separate non-touching inner contours.');
    }
    validateSketchConstraints(value);
  }
}

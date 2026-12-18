import type { CadSketch, CadSketchContour, SketchPoint } from './types';
import { sketchArc, sketchContours, sketchCurves, sketchIntersections, validateCadSketch } from './sketch';
import { PROFILE_TOLERANCE as T } from './profile';

const distance = (a: SketchPoint, b: SketchPoint) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const point = (p: SketchPoint) => {
  if (!p.every(n => Number.isFinite(n) && Math.abs(n) <= 10)) throw new Error('Sketch coordinates must be finite and within +/-10 m.');
};
export function rectangleContour(a: SketchPoint, b: SketchPoint, id: string): CadSketchContour {
  point(a); point(b);
  if (Math.abs(a[0] - b[0]) <= T || Math.abs(a[1] - b[1]) <= T) throw new Error('Rectangle needs nonzero width and height.');
  return { start: a, closed: true, segments: [[b[0], a[1]], b, [a[0], b[1]], a].map((end, i) =>
    ({ id: `${id}/${i}`, kind: 'line', end: end as SketchPoint })) };
}
export function circleContour(center: SketchPoint, radius: number, id: string): CadSketchContour {
  point(center);
  if (!Number.isFinite(radius) || radius < 1e-8 || radius > 10) throw new Error('Circle radius must be 0.00001-10000 mm.');
  const start: SketchPoint = [center[0] + radius, center[1]];
  return { start, closed: true, segments: [
    { id: `${id}/0`, kind: 'arc', via: [center[0], center[1] + radius], end: [center[0] - radius, center[1]] },
    { id: `${id}/1`, kind: 'arc', via: [center[0], center[1] - radius], end: start },
  ] };
}
export function moveSketchEndpoint(contour: CadSketchContour, index: number, end: SketchPoint): CadSketchContour {
  point(end);
  if (index < 0 || index >= contour.segments.length) throw new Error('Select a sketch entity first.');
  const next = structuredClone(contour);
  next.segments[index].end = end;
  if (next.closed && index === next.segments.length - 1) next.start = end;
  return next;
}
export function dimensionSketchLine(contour: CadSketchContour, index: number, length: number, degrees: number): CadSketchContour {
  const segment = contour.segments[index], start = index ? contour.segments[index - 1]?.end : contour.start;
  if (!segment || segment.kind !== 'line' || !start) throw new Error('Length/angle editing requires a selected line.');
  if (!Number.isFinite(length) || length <= T || length > 10 || !Number.isFinite(degrees)) throw new Error('Enter a positive length up to 10000 mm and a finite angle.');
  const angle = degrees * Math.PI / 180;
  return moveSketchEndpoint(contour, index, [start[0] + length * Math.cos(angle), start[1] + length * Math.sin(angle)]);
}
export function dimensionSketchArc(contour: CadSketchContour, index: number, radius: number): CadSketchContour {
  const segment = contour.segments[index], start = index ? contour.segments[index - 1]?.end : contour.start;
  if (!segment || segment.kind !== 'arc' || !start) throw new Error('Radius editing requires a selected circular arc.');
  const original = sketchArc(start, segment.via, segment.end), chord = distance(start, segment.end);
  if (!Number.isFinite(radius) || radius < chord / 2 || radius > 10) throw new Error('Arc radius must be at least half its endpoint distance and at most 10000 mm.');
  const middle: SketchPoint = [(start[0] + segment.end[0]) / 2, (start[1] + segment.end[1]) / 2];
  const perpendicular: SketchPoint = [-(segment.end[1] - start[1]) / chord, (segment.end[0] - start[0]) / chord];
  const side = Math.sign((original.center[0] - middle[0]) * perpendicular[0] + (original.center[1] - middle[1]) * perpendicular[1]) ||
    (Math.abs(original.sweep) > Math.PI ? -Math.sign(original.sweep) : Math.sign(original.sweep));
  const height = Math.sqrt(Math.max(0, radius * radius - chord * chord / 4));
  const center: SketchPoint = [middle[0] + side * height * perpendicular[0], middle[1] + side * height * perpendicular[1]];
  const minor = 2 * Math.asin(chord / (2 * radius));
  const sweep = Math.sign(original.sweep) * (Math.abs(original.sweep) > Math.PI + 1e-10 ? Math.PI * 2 - minor : minor);
  const at = Math.atan2(start[1] - center[1], start[0] - center[0]) + sweep / 2;
  const next = structuredClone(contour);
  next.segments[index] = { ...segment, via: [center[0] + radius * Math.cos(at), center[1] + radius * Math.sin(at)] };
  return next;
}
export function sketchCircle(contour: CadSketchContour) {
  if (!contour.closed || contour.segments.length !== 2 || contour.segments.some(s => s.kind !== 'arc')) return undefined;
  const curves = sketchCurves(contour), a = curves[0].arc!, b = curves[1].arc!;
  if (distance(a.center, b.center) > T || Math.abs(a.radius - b.radius) > T ||
    Math.sign(a.sweep) !== Math.sign(b.sweep) || Math.abs(Math.abs(a.sweep + b.sweep) - Math.PI * 2) > 1e-8) return undefined;
  return { center: a.center, radius: a.radius };
}
export function dimensionSketchCircle(contour: CadSketchContour, radius: number): CadSketchContour {
  const circle = sketchCircle(contour);
  if (!circle) throw new Error('Circle radius editing requires a complete two-arc circle.');
  if (!Number.isFinite(radius) || radius < 1e-8 || radius > 10) throw new Error('Circle radius must be 0.00001-10000 mm.');
  const scale = radius / circle.radius, move = (p: SketchPoint): SketchPoint =>
    [circle.center[0] + (p[0] - circle.center[0]) * scale, circle.center[1] + (p[1] - circle.center[1]) * scale];
  return { ...contour, start: move(contour.start), segments: contour.segments.map(s =>
    s.kind === 'arc' ? { ...s, via: move(s.via), end: move(s.end) } : { ...s, end: move(s.end) }) };
}
export function sketchCorner(contour: CadSketchContour, index: number, kind: 'fillet' | 'chamfer', size: number, id: string): CadSketchContour {
  const incoming = contour.segments[index], nextIndex = (index + 1) % contour.segments.length;
  const outgoing = contour.segments[nextIndex];
  if (!incoming || !outgoing || incoming.kind !== 'line' || outgoing.kind !== 'line' ||
    !contour.closed && index === contour.segments.length - 1) throw new Error('Select a corner joining two straight lines; open endpoints and arc corners are unsupported.');
  if (!Number.isFinite(size) || size <= T || size > 10) throw new Error('Enter a positive corner radius/setback up to 10000 mm.');
  const a = index ? contour.segments[index - 1].end : contour.start, b = incoming.end, c = outgoing.end;
  const la = distance(a, b), lc = distance(b, c);
  const u: SketchPoint = [(a[0] - b[0]) / la, (a[1] - b[1]) / la], v: SketchPoint = [(c[0] - b[0]) / lc, (c[1] - b[1]) / lc];
  const theta = Math.acos(Math.max(-1, Math.min(1, u[0] * v[0] + u[1] * v[1])));
  if (!Number.isFinite(theta) || theta <= 1e-8 || Math.PI - theta <= 1e-8) throw new Error('A corner requires two non-collinear, non-backtracking lines.');
  const setback = kind === 'chamfer' ? size : size / Math.tan(theta / 2);
  if (setback >= Math.min(la, lc) - T) throw new Error('Corner radius/setback reaches another vertex. Reduce the size.');
  const before: SketchPoint = [b[0] + u[0] * setback, b[1] + u[1] * setback];
  const after: SketchPoint = [b[0] + v[0] * setback, b[1] + v[1] * setback];
  let corner: CadSketchContour['segments'][number] = { id, kind: 'line', end: after };
  if (kind === 'fillet') {
    const bisector = Math.hypot(u[0] + v[0], u[1] + v[1]), d = size / Math.sin(theta / 2);
    const center: SketchPoint = [b[0] + (u[0] + v[0]) / bisector * d, b[1] + (u[1] + v[1]) / bisector * d];
    const cb = distance(center, b);
    corner = { id, kind: 'arc', via: [center[0] + (b[0] - center[0]) / cb * size, center[1] + (b[1] - center[1]) / cb * size], end: after };
  }
  const result = structuredClone(contour);
  result.segments[index].end = before;
  result.segments.splice(index + 1, 0, corner);
  if (contour.closed && index === contour.segments.length - 1) result.start = after;
  return result;
}
export function trimExtendSketchLine(contour: CadSketchContour, target: CadSketchContour, targetIndex: number, mode: 'trim' | 'extend'): CadSketchContour {
  if (contour.closed || !contour.segments.length) throw new Error('Trim/extend currently operates on the last line of an open contour. Open the contour first.');
  const index = contour.segments.length - 1, line = sketchCurves(contour)[index], boundary = sketchCurves(target)[targetIndex];
  if (line.arc || !boundary) throw new Error('Select a reference entity; the last open entity must be a straight line.');
  const length = distance(line.start, line.end), direction: SketchPoint = [(line.end[0] - line.start[0]) / length, (line.end[1] - line.start[1]) / length];
  if (length <= T) throw new Error('The last line has zero length.');
  const limit = mode === 'extend' ? 20 : length;
  const ray = { start: line.start, end: [line.start[0] + direction[0] * limit, line.start[1] + direction[1] * limit] as SketchPoint };
  const result = sketchIntersections(ray, boundary);
  if (result.overlap) throw new Error('Trim/extend target overlaps the line. Select a crossing reference.');
  const candidates = result.points.map(p => ({ p, along: (p[0] - line.start[0]) * direction[0] + (p[1] - line.start[1]) * direction[1] }))
    .filter(p => mode === 'trim' ? p.along > T && p.along < length - T : p.along > length + T)
    .sort((a, b) => mode === 'trim' ? b.along - a.along : a.along - b.along);
  if (!candidates.length) throw new Error(`No crossing reference lies ${mode === 'trim' ? 'inside' : 'beyond'} the last line. Draft unchanged.`);
  return moveSketchEndpoint(contour, index, candidates[0].p);
}
export function validateSketchEdit(sketch: CadSketch): CadSketch {
  if (sketchContours(sketch).every(c => c.closed)) validateCadSketch(sketch);
  else {
    const contours = sketchContours(sketch), ids = contours.flatMap(c => c.segments.map(s => s.id));
    if (ids.length > 64 || new Set(ids).size !== ids.length) throw new Error('Sketch requires at most 64 entities with unique IDs.');
    for (const contour of contours) {
      if (contour.closed) validateCadSketch({ version: 1, plane: sketch.plane, ...contour });
      for (const curve of sketchCurves(contour)) if (distance(curve.start, curve.end) <= T) throw new Error('Sketch entities require distinct endpoints.');
    }
  }
  return sketch;
}
export function snapSketchPoint(raw: SketchPoint, contours: CadSketchContour[], tolerance: number, options: {
  geometry: boolean; grid?: number; axisFrom?: SketchPoint; ignorePoint?: SketchPoint;
}): { point: SketchPoint; label: string; diagnostics: string[] } {
  const candidates: { point: SketchPoint; label: string }[] = [], diagnostics: string[] = [];
  if (options.geometry) for (const contour of contours) {
    candidates.push({ point: contour.start, label: 'Endpoint' });
    for (let i = 0; i < contour.segments.length; i++) {
      const segment = contour.segments[i], start = i ? contour.segments[i - 1].end : contour.start;
      candidates.push({ point: segment.end, label: 'Endpoint' });
      if (segment.kind === 'line') candidates.push({ point: [(start[0] + segment.end[0]) / 2, (start[1] + segment.end[1]) / 2], label: 'Midpoint' });
      else {
        try {
          const arc = sketchArc(start, segment.via, segment.end), angle = arc.begin + arc.sweep / 2;
          candidates.push({ point: arc.center, label: 'Circle center' },
            { point: [arc.center[0] + arc.radius * Math.cos(angle), arc.center[1] + arc.radius * Math.sin(angle)], label: 'Arc midpoint' });
        } catch (cause) { diagnostics.push(cause instanceof Error ? cause.message : String(cause)); }
      }
    }
  }
  const nearest = candidates.map(c => ({ ...c, distance: distance(raw, c.point) }))
    .filter(c => c.distance <= tolerance && (!options.ignorePoint || distance(c.point, options.ignorePoint) > T)).sort((a, b) => a.distance - b.distance)[0];
  if (nearest) return { point: nearest.point, label: nearest.label, diagnostics };
  const point: SketchPoint = options.grid ? raw.map(n => Math.round(n / options.grid!) * options.grid!) as SketchPoint : [...raw];
  let label = options.grid ? 'Grid' : '';
  if (options.axisFrom) {
    if (Math.abs(raw[0] - options.axisFrom[0]) <= tolerance) { point[0] = options.axisFrom[0]; label = 'Vertical'; }
    else if (Math.abs(raw[1] - options.axisFrom[1]) <= tolerance) { point[1] = options.axisFrom[1]; label = 'Horizontal'; }
  }
  return { point, label, diagnostics };
}

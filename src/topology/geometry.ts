import type { EditableMeshSource, Vec3 } from '../model/types';

// Metres. The relative term also protects the eventual Float32 render positions.
export const LIMITS = {
  // Rounded c4: 488 vertices / 1356 edges / 870 faces / 2712 corners.
  // A 256-point profile requires two 256-corner caps and 256 side quads.
  vertices: 1024, edges: 2048, faces: 1024, corners: 4096, faceCorners: 256,
  idLength: 256, coordinate: 1e6, uv: 1e6,
  absoluteTolerance: 1e-9, relativeTolerance: 2e-7, normalCancellation: 1e-10,
} as const;
export const GENERATED_LIMITS = { ...LIMITS, vertices: 8192, edges: 16384, faces: 8192, corners: 24576 } as const;
export const CHARACTER_LIMITS = { ...LIMITS, vertices: 65535, edges: 131072, faces: 65535, corners: 262144 } as const;

export type Point2 = [number, number];
export interface FaceGeometry {
  points: Vec3[];
  projected: Point2[];
  normal: Vec3;
  area: number;
  dropAxis: number;
  triangles: [number, number, number][];
  min: Vec3;
  max: Vec3;
}
export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const mul = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 =>
  [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const length = (a: Vec3): number => Math.hypot(...a);
export const distance = (a: Vec3, b: Vec3): number => length(sub(a, b));
export const edgeKey = (a: string, b: string): string => JSON.stringify(a < b ? [a, b] : [b, a]);
export function tolerance(vertices: EditableMeshSource['vertices']): number {
  let magnitude = 0;
  for (const vertex of vertices) for (const value of vertex.position) magnitude = Math.max(magnitude, Math.abs(value));
  return Math.max(LIMITS.absoluteTolerance, magnitude * LIMITS.relativeTolerance);
}
export function project(p: Vec3, drop: number): Point2 {
  return drop === 0 ? [p[1], p[2]] : drop === 1 ? [p[0], p[2]] : [p[0], p[1]];
}
const cross2 = (a: Point2, b: Point2, c: Point2): number =>
  (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
const distance2 = (a: Point2, b: Point2): number => Math.hypot(a[0] - b[0], a[1] - b[1]);

export function onSegment2(p: Point2, a: Point2, b: Point2, eps: number): boolean {
  const d = distance2(a, b);
  return Math.abs(cross2(a, b, p)) <= eps * d &&
    p[0] >= Math.min(a[0], b[0]) - eps && p[0] <= Math.max(a[0], b[0]) + eps &&
    p[1] >= Math.min(a[1], b[1]) - eps && p[1] <= Math.max(a[1], b[1]) + eps;
}

// Includes touching and collinear overlap: authoring does not silently weld geometry.
export function segmentsMeet(a: Point2, b: Point2, c: Point2, d: Point2, eps: number): boolean {
  if (onSegment2(a, c, d, eps) || onSegment2(b, c, d, eps) ||
      onSegment2(c, a, b, eps) || onSegment2(d, a, b, eps)) return true;
  const ab = eps * distance2(a, b), cd = eps * distance2(c, d);
  const x = cross2(a, b, c), y = cross2(a, b, d), z = cross2(c, d, a), w = cross2(c, d, b);
  return ((x > ab && y < -ab) || (x < -ab && y > ab)) &&
    ((z > cd && w < -cd) || (z < -cd && w > cd));
}

// -1 outside, 0 boundary, 1 strictly inside.
export function pointInPolygon(p: Point2, polygon: Point2[], eps: number): number {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[j], b = polygon[i];
    if (onSegment2(p, a, b, eps)) return 0;
    if ((a[1] > p[1]) !== (b[1] > p[1]) &&
        p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside ? 1 : -1;
}

function triangulate(points: Point2[], eps: number): [number, number, number][] {
  let signedArea = 0;
  for (let i = 1; i < points.length - 1; i++) signedArea += cross2(points[0], points[i], points[i + 1]);
  const sign = Math.sign(signedArea);
  const remaining = points.map((_, i) => i);
  const triangles: [number, number, number][] = [];
  while (remaining.length > 3) {
    let clipped = false;
    for (let k = 0; k < remaining.length; k++) {
      const a = remaining[(k + remaining.length - 1) % remaining.length], b = remaining[k];
      const c = remaining[(k + 1) % remaining.length];
      const threshold = eps * Math.max(distance2(points[a], points[b]), distance2(points[b], points[c]), distance2(points[a], points[c]));
      if (sign * cross2(points[a], points[b], points[c]) <= threshold) continue;
      const contains = remaining.some(p => p !== a && p !== b && p !== c &&
        sign * cross2(points[a], points[b], points[p]) >= -threshold &&
        sign * cross2(points[b], points[c], points[p]) >= -threshold &&
        sign * cross2(points[c], points[a], points[p]) >= -threshold);
      if (contains) continue;
      triangles.push([a, b, c]);
      remaining.splice(k, 1);
      clipped = true;
      break;
    }
    if (!clipped) throw new Error('Face cannot be triangulated without degenerate triangles at the supported tolerance.');
  }
  const [a, b, c] = remaining;
  if (sign * cross2(points[a], points[b], points[c]) <=
      eps * Math.max(distance2(points[a], points[b]), distance2(points[b], points[c]), distance2(points[a], points[c]))) {
    throw new Error('Face triangulation contains a degenerate triangle.');
  }
  triangles.push([a, b, c]);
  return triangles;
}

export function analyzeFace(points: Vec3[], eps: number): FaceGeometry {
  let areaVector: Vec3 = [0, 0, 0];
  const origin = points[0];
  const min: Vec3 = [...origin], max: Vec3 = [...origin];
  for (let i = 0; i < points.length; i++) {
    const a = points[i], b = points[(i + 1) % points.length];
    if (distance(a, b) <= eps) throw new Error('Face has a zero-length edge or feature below tolerance.');
    areaVector = add(areaVector, cross(sub(a, origin), sub(b, origin)));
    for (let axis = 0; axis < 3; axis++) {
      min[axis] = Math.min(min[axis], a[axis]); max[axis] = Math.max(max[axis], a[axis]);
    }
  }
  const diameter = distance(min, max), area2 = length(areaVector);
  if (area2 <= eps * diameter) throw new Error('Face is degenerate or self-intersecting (zero area).');
  const normal = mul(areaVector, 1 / area2);
  if (points.some(p => Math.abs(dot(sub(p, origin), normal)) > eps)) throw new Error('Face is nonplanar; move a complete planar face or a supported vertex set.');
  const dropAxis = Math.abs(normal[0]) >= Math.abs(normal[1]) && Math.abs(normal[0]) >= Math.abs(normal[2])
    ? 0 : Math.abs(normal[1]) >= Math.abs(normal[2]) ? 1 : 2;
  const projected = points.map(p => project(sub(p, origin), dropAxis));
  for (let i = 0; i < points.length; i++) {
    const previous = points[(i + points.length - 1) % points.length], next = points[(i + 1) % points.length];
    if (length(cross(sub(previous, points[i]), sub(next, points[i]))) <=
        eps * Math.max(distance(previous, points[i]), distance(next, points[i]))) {
      throw new Error('Collinear or folded consecutive face corners are unsupported; remove redundant corners.');
    }
    for (let j = i + 1; j < points.length; j++) {
      if (j === i + 1 || (i === 0 && j === points.length - 1)) continue;
      if (segmentsMeet(projected[i], projected[(i + 1) % points.length],
        projected[j], projected[(j + 1) % points.length], eps)) throw new Error('Face is self-intersecting or self-touching.');
    }
  }
  return { points, projected, normal, area: area2 / 2, dropAxis, triangles: triangulate(projected, eps), min, max };
}

export function defaultUVs(face: Pick<FaceGeometry, 'projected'>): Point2[] {
  const min: Point2 = [Infinity, Infinity], max: Point2 = [-Infinity, -Infinity];
  for (const p of face.projected) for (let i = 0; i < 2; i++) {
    min[i] = Math.min(min[i], p[i]); max[i] = Math.max(max[i], p[i]);
  }
  return face.projected.map(p => [(p[0] - min[0]) / (max[0] - min[0]), (p[1] - min[1]) / (max[1] - min[1])]);
}

function onSegment3(p: Vec3, a: Vec3, b: Vec3, eps: number): boolean {
  const ab = sub(b, a), t = dot(sub(p, a), ab) / dot(ab, ab);
  return t >= 0 && t <= 1 && distance(p, add(a, mul(ab, t))) <= eps;
}

/** Only a shared topological vertex or whole shared edge may contact another face. */
export function facesIntersect(a: FaceGeometry, b: FaceGeometry, common: Vec3[], eps: number): boolean {
  if (a.min.some((v, i) => v > b.max[i] + eps || b.min[i] > a.max[i] + eps)) return false;
  if (common.length > 0 && common.length <= 2 && Math.abs(dot(a.normal, b.normal)) > 1 - 1e-12 &&
      Math.abs(dot(sub(b.points[0], a.points[0]), a.normal)) <= eps) {
    const origin = common[0];
    const center = (points: Vec3[]) => mul(points.reduce((sum, point) => add(sum, point), [0, 0, 0] as Vec3), 1 / points.length);
    const direction = common.length === 2 ? cross(sub(common[1], origin), a.normal) : sub(center(b.points), center(a.points));
    const magnitude = length(direction);
    if (magnitude > eps) {
      const axis = mul(direction, 1 / magnitude);
      const side = (points: Vec3[]) => points.filter(point => !common.some(vertex =>
        vertex[0] === point[0] && vertex[1] === point[1] && vertex[2] === point[2]))
        .map(point => dot(sub(point, origin), axis));
      const sa = side(a.points), sb = side(b.points);
      // Strict separating half-spaces prove contact is confined to the already
      // validated shared edge/vertex. Concave or collinear cases fall through.
      if (sa.length && sb.length && ((sa.every(value => value > eps) && sb.every(value => value < -eps)) ||
          (sb.every(value => value > eps) && sa.every(value => value < -eps)))) return false;
    }
  }
  const allowed = (p: Vec3): boolean => common.some(v => distance(p, v) <= eps) ||
    (common.length === 2 && onSegment3(p, common[0], common[1], eps));
  const inside = (p: Vec3, f: FaceGeometry): number => pointInPolygon(
    project(sub(p, f.points[0]), f.dropAxis), f.projected, eps);
  const checkSegments = (from: FaceGeometry, to: FaceGeometry): boolean => {
    for (let i = 0; i < from.points.length; i++) {
      const p = from.points[i], q = from.points[(i + 1) % from.points.length];
      const dp = dot(sub(p, to.points[0]), to.normal), dq = dot(sub(q, to.points[0]), to.normal);
      if (Math.abs(dp) <= eps && Math.abs(dq) <= eps) {
        for (const sample of [p, q, mul(add(p, q), 0.5)]) {
          const location = inside(sample, to);
          if (location >= 0 && !allowed(sample)) return true;
          // Coplanar interiors must not overlap, even at a shared edge/vertex.
          if (location === 1) return true;
        }
        const pp = project(sub(p, to.points[0]), to.dropAxis), qq = project(sub(q, to.points[0]), to.dropAxis);
        for (let j = 0; j < to.points.length; j++) {
          const r = to.points[j], s = to.points[(j + 1) % to.points.length];
          const rr = to.projected[j], ss = to.projected[(j + 1) % to.points.length];
          if (!segmentsMeet(pp, qq, rr, ss, eps)) continue;
          const dx = qq[0] - pp[0], dy = qq[1] - pp[1], ex = ss[0] - rr[0], ey = ss[1] - rr[1];
          const denominator = dx * ey - dy * ex;
          if (Math.abs(denominator) > eps * Math.max(distance2(pp, qq), distance2(rr, ss))) {
            const t = ((rr[0] - pp[0]) * ey - (rr[1] - pp[1]) * ex) / denominator;
            if (!allowed(add(p, mul(sub(q, p), Math.max(0, Math.min(1, t)))))) return true;
          } else {
            for (const sample of [p, q, r, s]) {
              if (onSegment3(sample, p, q, eps) && onSegment3(sample, r, s, eps) && !allowed(sample)) return true;
            }
          }
        }
      } else {
        if ((dp > eps && dq > eps) || (dp < -eps && dq < -eps)) continue;
        let t = dp / (dp - dq);
        if (t < 0 || t > 1) {
          if (Math.abs(dp) <= eps) t = 0;
          else if (Math.abs(dq) <= eps) t = 1;
          else continue;
        }
        const hit = add(p, mul(sub(q, p), t));
        if (inside(hit, to) >= 0 && !allowed(hit)) return true;
      }
    }
    return false;
  };
  return checkSegments(a, b) || checkSegments(b, a);
}

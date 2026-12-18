import { Box3, Line3, Ray, Triangle, Vector3 } from 'three';
import { ExtendedTriangle } from 'three-mesh-bvh';
import type { Vec3 } from '../model/types';

export interface MeasurementGeometry {
  points: Vec3[];
  elements: number[][];
  solid: boolean;
  approximate: boolean;
}
export interface DistanceWitness {
  distance: number;
  a: Vec3;
  b: Vec3;
}
export interface GeometryDistance {
  minimum: DistanceWitness;
  maximum: DistanceWitness;
  minimumMethod: 'native' | 'polyhedral' | 'tessellated';
  maximumMethod: 'polyhedral' | 'tessellated';
}
interface Primitive { triangle: Triangle; vertices: Vector3[]; box: Box3 }
interface Node { box: Box3; children?: [Node, Node]; items?: Primitive[] }
const segmentTriangle = new ExtendedTriangle();

function closestSegments(a: Line3, b: Line3, p: Vector3, q: Vector3) {
  const u = a.delta(new Vector3()), v = b.delta(new Vector3()), w = a.start.clone().sub(b.start);
  const uu = u.lengthSq(), vv = v.lengthSq(), uv = u.dot(v), uw = u.dot(w), vw = v.dot(w);
  let s = 0, t = 0;
  if (!uu) t = vv ? Math.max(0, Math.min(1, vw / vv)) : 0;
  else if (!vv) s = Math.max(0, Math.min(1, -uw / uu));
  else {
    const denominator = uu * vv - uv * uv;
    s = denominator > Number.EPSILON * uu * vv ? Math.max(0, Math.min(1, (uv * vw - uw * vv) / denominator)) : 0;
    t = (uv * s + vw) / vv;
    if (t < 0) { t = 0; s = Math.max(0, Math.min(1, -uw / uu)); }
    else if (t > 1) { t = 1; s = Math.max(0, Math.min(1, (uv - uw) / uu)); }
  }
  a.at(s, p); b.at(t, q);
}
function segmentFace(segment: Line3, face: Triangle, p: Vector3, q: Vector3) {
  const direction = segment.delta(new Vector3()), length = direction.length();
  if (!length) { p.copy(segment.start); face.closestPointToPoint(p, q); return; }
  const hit = new Ray(segment.start, direction.divideScalar(length)).intersectTriangle(face.a, face.b, face.c, false, new Vector3());
  if (hit && hit.distanceToSquared(segment.start) <= length * length) { p.copy(hit); q.copy(hit); return; }
  segmentTriangle.copy(face).closestPointToSegment(segment, q, p);
}
function closest(a: Primitive, b: Primitive, p: Vector3, q: Vector3) {
  const x = a.vertices, y = b.vertices;
  if (x.length > y.length) { closest(b, a, q, p); return; }
  if (x.length === 1) {
    p.copy(x[0]);
    if (y.length === 1) q.copy(y[0]);
    else if (y.length === 2) {
      if (y[0].equals(y[1])) q.copy(y[0]);
      else new Line3(y[0], y[1]).closestPointToPoint(p, true, q);
    } else b.triangle.closestPointToPoint(p, q);
  } else if (x.length === 2) {
    if (y.length === 2) closestSegments(new Line3(x[0], x[1]), new Line3(y[0], y[1]), p, q);
    else segmentFace(new Line3(x[0], x[1]), b.triangle, p, q);
  } else {
    let best = Infinity;
    const u = new Vector3(), v = new Vector3();
    for (let i = 0; i < 3; i++) {
      segmentFace(new Line3(x[i], x[(i + 1) % 3]), b.triangle, u, v);
      if (u.distanceToSquared(v) < best) { best = u.distanceToSquared(v); p.copy(u); q.copy(v); }
      segmentFace(new Line3(y[i], y[(i + 1) % 3]), a.triangle, v, u);
      if (u.distanceToSquared(v) < best) { best = u.distanceToSquared(v); p.copy(u); q.copy(v); }
    }
  }
}

export function geometryDistances(a: MeasurementGeometry, b: MeasurementGeometry): GeometryDistance {
  let work = 0;
  const budget = () => { if (++work > 4000000) throw new Error('Measurement exceeds the geometry budget. Hide unneeded geometry or select a smaller entity.'); };
  const build = (geometry: MeasurementGeometry): Node => {
    if (!geometry.points.length || geometry.points.length > 360000 || !geometry.elements.length || geometry.elements.length > 120000 ||
        geometry.points.some(point => point.length !== 3 || !point.every(Number.isFinite)))
      throw new Error('Measurement requires finite geometry within the inspection budget.');
    const points = geometry.points.map(point => new Vector3(...point));
    const items = geometry.elements.map(element => {
      if (!element.length || element.length > 3 || element.some(index => !Number.isInteger(index) || !points[index]))
        throw new Error('Measurement contains an invalid geometric element.');
      const vertices = element.map(index => points[index]);
      const triangle = new Triangle(vertices[0], vertices[1] ?? vertices[0], vertices[2] ?? vertices[0]);
      return { triangle, vertices, box: new Box3().setFromPoints(vertices) };
    });
    const split = (items: Primitive[]): Node => {
      const box = items.reduce((box, item) => box.union(item.box), new Box3());
      if (items.length <= 6) return { box, items };
      const size = box.getSize(new Vector3()), axis = size.x >= size.y && size.x >= size.z ? 'x' : size.y >= size.z ? 'y' : 'z';
      items.sort((a, b) => a.box.min[axis] + a.box.max[axis] - b.box.min[axis] - b.box.max[axis]);
      const half = Math.floor(items.length / 2);
      return { box, children: [split(items.slice(0, half)), split(items.slice(half))] };
    };
    return split(items);
  };
  const first = build(a), second = build(b);
  const bound = (a: Box3, b: Box3, maximum: boolean) => (['x', 'y', 'z'] as const).reduce((sum, axis) => {
    const delta = maximum ? Math.max(Math.abs(a.min[axis] - b.max[axis]), Math.abs(a.max[axis] - b.min[axis])) :
      Math.max(0, a.min[axis] - b.max[axis], b.min[axis] - a.max[axis]);
    return sum + delta * delta;
  }, 0);
  const solve = (maximum: boolean): DistanceWitness => {
    let best = maximum ? -1 : Infinity, witness: DistanceWitness | undefined;
    const stack: [Node, Node][] = [[first, second]], p = new Vector3(), q = new Vector3();
    while (stack.length) {
      budget();
      const [left, right] = stack.pop()!, limit = bound(left.box, right.box, maximum);
      if (maximum ? limit <= best : limit >= best) continue;
      if (left.items && right.items) {
        for (const x of left.items) for (const y of right.items) {
          budget();
          if (maximum) {
            for (const u of [x.triangle.a, x.triangle.b, x.triangle.c]) for (const v of [y.triangle.a, y.triangle.b, y.triangle.c]) {
              const squared = u.distanceToSquared(v);
              if (squared > best) { best = squared; witness = { distance: Math.sqrt(best), a: u.toArray(), b: v.toArray() }; }
            }
          } else {
            closest(x, y, p, q);
            const squared = p.distanceToSquared(q), distance = Math.sqrt(squared);
            if (squared < best) { best = squared; witness = { distance, a: p.toArray(), b: q.toArray() }; }
          }
        }
      } else {
        const pairs: [Node, Node][] = left.children && (!right.children || left.box.getSize(p).lengthSq() >= right.box.getSize(q).lengthSq())
          ? left.children.map(child => [child, right]) : right.children!.map(child => [left, child]);
        pairs.sort((x, y) => (maximum ? 1 : -1) * (bound(x[0].box, x[1].box, maximum) - bound(y[0].box, y[1].box, maximum)));
        stack.push(...pairs);
      }
    }
    if (!witness || !Number.isFinite(witness.distance)) throw new Error('No finite measurement was found.');
    return witness;
  };
  const minimum = solve(false), maximum = solve(true);
  const contains = (solid: MeasurementGeometry, point: Vec3) => {
    const root = solid === a ? first : second, p = new Vector3(...point);
    if (!root.box.containsPoint(p)) return false;
    let angle = 0;
    for (const indices of solid.elements) {
      budget();
      if (indices.length !== 3) throw new Error('A solid measurement requires a closed triangular boundary.');
      const [u, v, w] = indices.map(index => new Vector3(...solid.points[index]).sub(p));
      const numerator = u.dot(v.clone().cross(w));
      const denominator = u.length() * v.length() * w.length() + u.dot(v) * w.length() + v.dot(w) * u.length() + w.dot(u) * v.length();
      angle += 2 * Math.atan2(numerator, denominator);
    }
    return Math.abs(angle) > 2 * Math.PI;
  };
  const seeds = (geometry: MeasurementGeometry) => {
    const parent = geometry.points.map((_, i) => i), byPosition = new Map<string, number>();
    const root = (i: number): number => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
    geometry.points.forEach((point, i) => {
      const key = point.join(','), previous = byPosition.get(key);
      if (previous !== undefined) parent[root(i)] = root(previous);
      else byPosition.set(key, i);
    });
    geometry.elements.forEach(indices => indices.slice(1).forEach(i => { parent[root(i)] = root(indices[0]); }));
    return [...new Set(parent.map((_, i) => root(i)))].map(index => geometry.points[index]);
  };
  if (minimum.distance > 0) {
    const inside = a.solid ? seeds(b).find(point => contains(a, point)) : undefined;
    const reverse = !inside && b.solid ? seeds(a).find(point => contains(b, point)) : undefined;
    const point = inside ?? reverse;
    if (point) { minimum.distance = 0; minimum.a = point; minimum.b = point; }
  }
  const approximate = a.approximate || b.approximate;
  return { minimum, maximum, minimumMethod: approximate ? 'tessellated' : 'polyhedral', maximumMethod: approximate ? 'tessellated' : 'polyhedral' };
}

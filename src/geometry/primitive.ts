import { BoxGeometry, BufferGeometry, CylinderGeometry, ExtrudeGeometry, PlaneGeometry, Shape, SphereGeometry, TorusGeometry, Vector2 } from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import type { PrimitiveSource } from '../model/types';

function segments(value: number | undefined, fallback: number, min: number, max: number): number {
  const result = value ?? fallback;
  if (!Number.isInteger(result) || result < min || result > max) {
    throw new Error(`Segment count must be an integer from ${min} to ${max}.`);
  }
  return result;
}

function profileGeometry(source: PrimitiveSource): BufferGeometry {
  const points = source.profile;
  if (!points || points.length < 3 || points.length > 256 ||
    points.some(p => !Array.isArray(p) || p.length !== 2 || p.some(v => !Number.isFinite(v)))) {
    throw new Error('Profile requires 3–256 finite XY points describing one simple polygon without holes.');
  }
  const minX = Math.min(...points.map(p => p[0])), maxX = Math.max(...points.map(p => p[0]));
  const minY = Math.min(...points.map(p => p[1])), maxY = Math.max(...points.map(p => p[1]));
  if (!(maxX > minX) || !(maxY > minY) || !Number.isFinite(maxX - minX + maxY - minY)) {
    throw new Error('Profile must have nonzero finite width and height.');
  }
  const normalized = points.map(([x, y]) => [(x - minX) / (maxX - minX), (y - minY) / (maxY - minY)]);
  const cross = (a: number[], b: number[], c: number[]) =>
    (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const epsilon = 1e-10;
  const onSegment = (a: number[], b: number[], p: number[]) =>
    Math.abs(cross(a, b, p)) <= epsilon &&
    p[0] >= Math.min(a[0], b[0]) - epsilon && p[0] <= Math.max(a[0], b[0]) + epsilon &&
    p[1] >= Math.min(a[1], b[1]) - epsilon && p[1] <= Math.max(a[1], b[1]) + epsilon;
  let area = 0;
  for (let i = 0; i < normalized.length; i++) {
    const a = normalized[i], b = normalized[(i + 1) % normalized.length];
    const c = normalized[(i + 2) % normalized.length];
    if (Math.hypot(a[0] - b[0], a[1] - b[1]) < epsilon || Math.abs(cross(a, b, c)) < epsilon) {
      throw new Error('Profile contains duplicate points, a zero-length edge, or collinear adjacent edges; simplify the outline.');
    }
    area += a[0] * b[1] - b[0] * a[1];
    for (let j = i + 1; j < normalized.length; j++) {
      if (j === i + 1 || (i === 0 && j === normalized.length - 1)) continue;
      const c = normalized[j], d = normalized[(j + 1) % normalized.length];
      if ((cross(a, b, c) * cross(a, b, d) < 0 && cross(c, d, a) * cross(c, d, b) < 0) ||
        onSegment(a, b, c) || onSegment(a, b, d) || onSegment(c, d, a) || onSegment(c, d, b)) {
        throw new Error('Profile self-intersects or touches itself; use a simple polygon without holes.');
      }
    }
  }
  if (Math.abs(area) < epsilon) throw new Error('Profile has zero area.');
  const [width, height, depth] = source.dimensions;
  const shape = new Shape();
  normalized.forEach(([x, y], i) => {
    const px = (x - 0.5) * width, py = (y - 0.5) * height;
    if (i === 0) shape.moveTo(px, py); else shape.lineTo(px, py);
  });
  shape.closePath();
  // Normalize cap UVs to the bounding rectangle and side UVs to each edge/depth.
  const geometry = new ExtrudeGeometry(shape, {
    depth, bevelEnabled: false, steps: 1, curveSegments: 1,
    UVGenerator: {
      generateTopUV: (_g, v, a, b, c) => [a, b, c].map(i =>
        new Vector2(v[i * 3] / width + 0.5, v[i * 3 + 1] / height + 0.5)),
      generateSideWallUV: (_g, _v, _a, _b, _c, _d) =>
        [new Vector2(0, 0), new Vector2(1, 0), new Vector2(1, 1), new Vector2(0, 1)],
    },
  });
  geometry.translate(0, 0, -depth / 2);
  return geometry;
}

export function buildPrimitiveGeometry(source: PrimitiveSource): BufferGeometry {
  if (!Array.isArray(source.dimensions) || source.dimensions.length !== 3 ||
    source.dimensions.some(v => !Number.isFinite(v) || v < 1e-6 || v > 1e6)) {
    throw new Error('Primitive dimensions must be finite positive meters between 0.000001 and 1,000,000.');
  }
  const [x, y, z] = source.dimensions;
  switch (source.primitive) {
    case 'box': return new BoxGeometry(x, y, z);
    case 'plane': return new PlaneGeometry(x, y);
    case 'sphere': {
      const sides = segments(source.segments, 16, 3, 64);
      const geometry = new SphereGeometry(1, sides, Math.max(3, Math.floor(sides / 2)));
      geometry.scale(x / 2, y / 2, z / 2);
      return geometry;
    }
    case 'torus': {
      if (x <= 2 * z) throw new Error('Torus outer diameter must exceed twice its tube diameter.');
      const sides = segments(source.segments, 24, 3, 64);
      const geometry = new TorusGeometry((x - z) / 2, z / 2, Math.max(3, Math.floor(sides / 2)), sides);
      geometry.scale(1, y / x, 1);
      return geometry;
    }
    case 'roundedBox': {
      const radius = source.radius ?? Math.min(x, y, z) * 0.08;
      if (!Number.isFinite(radius) || radius < 0 || radius > Math.min(x, y, z) / 2) {
        throw new Error('Rounded-box radius must be between zero and half its shortest dimension.');
      }
      const corners = segments(source.cornerSegments, 1, 1, 4);
      return radius === 0 ? new BoxGeometry(x, y, z) : new RoundedBoxGeometry(x, y, z, corners, radius);
    }
    case 'cylinder': {
      const geometry = new CylinderGeometry(x / 2, x / 2, y, segments(source.segments, 12, 3, 64), 1, false);
      geometry.scale(1, 1, z / x);
      return geometry;
    }
    case 'cone': {
      // [bottom diameter, height, top diameter]: a frustum along +Y, or a cylinder when equal.
      return new CylinderGeometry(z / 2, x / 2, y, segments(source.segments, 24, 3, 64), 1, false);
    }
    case 'profile': return profileGeometry(source);
    default: throw new Error(`Unsupported primitive "${String(source.primitive)}".`);
  }
}

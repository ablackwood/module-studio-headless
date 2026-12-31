import { Euler, Quaternion, Vector3 } from 'three';
import type { Node } from '../agent/procedural';
import type { Entry } from './registry';
export type V = [number, number, number];
export const steel = '#657282',
  dark = '#273242',
  amber = '#f2a91f',
  rubber = '#23272e';
export function part(
  id: string,
  size: V,
  at: V = [0, 0, 0],
  color = steel,
  rot?: V,
  shape: 'box' | 'cylinder' | 'torus' | 'wedge' | 'sphere' | 'cone' | 'roundedBox' = 'box',
  parent?: string,
): Node {
  return { id, size, at, color, rot, shape, parent };
}
export const cyl = (
  id: string,
  d: number,
  h: number,
  at: V = [0, 0, 0],
  color = steel,
  rot?: V,
  parent?: string,
) => part(id, [d, h, d], at, color, rot, 'cylinder', parent);
export function requireFit(ok: boolean, message: string) {
  if (!ok) throw Error(message);
}
export function count(n: number, max = 32, min = 1) {
  requireFit(Number.isInteger(n) && n >= min && n <= max, 'Count outside ' + min + '..' + max);
  return n;
}
export function entry(family: string) {
  return (id: string, description: string, defaults: Entry['defaults'], build: Entry['build']): Entry => ({
    family,
    id,
    description,
    defaults,
    build,
  });
}
export function link(id: string, a: V, b: V, width: number, color = steel, round = false): Node {
  const v = new Vector3(...b).sub(new Vector3(...a)),
    len = v.length();
  const e = new Euler().setFromQuaternion(
    new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), v.normalize()),
  );
  return part(
    id,
    [width, len, width],
    a.map((x, i) => (x + b[i]) / 2) as V,
    color,
    [e.x, e.y, e.z].map((x) => (x * 180) / Math.PI) as V,
    round ? 'cylinder' : 'box',
  );
}
export function ring(id: string, outer: number, bore: number, h: number, n = 16, color = steel) {
  requireFit(outer > bore, 'Bore must fit inside ring');
  const r = (outer + bore) / 4;
  return Array.from({ length: n }, (_, i) => {
    const a = (2 * Math.PI * i) / n;
    return part(
      id + i,
      [(outer - bore) / 2, h, outer * Math.tan(Math.PI / n)],
      [r * Math.cos(a), 0, r * Math.sin(a)],
      color,
      [0, (-360 * i) / n, 0],
    );
  });
}
export function helix(d: number, h: number, wire: number, turns: number) {
  requireFit(d > wire * 2 && h > wire * turns, 'Insufficient spring clearance');
  const n = count(turns, 6) * 12;
  const point = (i: number): V => [
    ((d - wire) / 2) * Math.cos((i * Math.PI) / 6),
    (i * h) / n - h / 2,
    ((d - wire) / 2) * Math.sin((i * Math.PI) / 6),
  ];
  return Array.from({ length: n }, (_, i) => link('wire' + i, point(i), point(i + 1), wire, steel, true));
}
export function teeth(d: number, h: number, n: number) {
  return Array.from({ length: count(n, 64, 6) }, (_, i) => {
    const a = (2 * Math.PI * i) / n;
    return part(
      'tooth' + i,
      [d * 0.14, h, (d * 1.4) / n],
      [0.5 * d * Math.cos(a), 0, 0.5 * d * Math.sin(a)],
      steel,
      [0, (-360 * i) / n, 0],
    );
  });
}

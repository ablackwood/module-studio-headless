import { z } from 'zod';
import { Vector3 } from 'three';
import { frames } from '../assembly/clearance';
import type { Model } from '../assembly/layout';
import type { Drivers } from './graph';
import { id, vec, keys } from './motion';
export const ram = z.strictObject({
  base: id,
  slide: id,
  target: id,
  pin: vec,
  stroke: z.number().positive(),
  minimum: z.number().nonpositive().default(0),
  samples: z.number().int().min(2).max(32).default(25),
});
export function linkage(model: Model, s: z.infer<typeof ram>) {
  const base = model.joints.find((j) => j.id === s.base),
    slide = model.joints.find((j) => j.id === s.slide);
  if (!base || !slide || slide.parent !== base.id || slide.motion !== 'translate' || base.motion !== 'rotate')
    throw Error('Expected swivel and child slider');
  const axis = new Vector3(...base.axis).normalize();
  function vector(t: number, values?: Record<string, number>) {
    const m = frames(model, t, values),
      target = m.get(s.target);
    if (!target) throw Error('Missing ram target');
    const v = new Vector3(...s.pin).applyMatrix4(target);
    if (base!.parent) v.applyMatrix4(m.get(base!.parent)!.clone().invert());
    v.sub(new Vector3(...base!.pivot));
    if (v.length() < 1e-9 || Math.abs(v.dot(axis)) > 1e-6) throw Error('Invalid ram plane or length');
    return v;
  }
  const rest = vector(0);
  if (new Vector3(...slide.axis).normalize().distanceTo(rest.clone().normalize()) > 1e-5)
    throw Error('Misaligned ram axis');
  return (t: number, values?: Record<string, number>) => {
    const v = vector(t, values),
      delta = v.length() - rest.length();
    if (delta < s.minimum - 1e-8 || delta > s.minimum + s.stroke + 1e-8)
      throw Error('Ram stroke exceeded: ' + s.base);
    return [(Math.atan2(axis.dot(rest.clone().cross(v)), rest.dot(v)) * 180) / Math.PI, delta].map(
      (x) => Number(x.toFixed(6)) || 0,
    );
  };
}
export function installRam(g: Drivers, model: Model, s: z.infer<typeof ram>) {
  const deps: string[] = [];
  for (let name of [s.target, g.joint(s.base).parent]) {
    while (name) {
      const j = model.joints.find((j) => j.id === name);
      if (!j) break;
      deps.push(name);
      name = j.parent;
    }
  }
  let path: number[][] | undefined;
  [s.base, s.slide].forEach((name, i) =>
    g.add(name, deps, () => {
      if (!path) {
        const solve = linkage(model, s);
        path = Array.from({ length: s.samples }, (_, k) => solve(k / (s.samples - 1)));
        if (path.some((p, k) => k && Math.abs(p[0] - path![k - 1][0]) > 180)) throw Error('Discontinuous swivel');
      }
      return keys(path.map((p) => p[i]));
    }),
  );
}

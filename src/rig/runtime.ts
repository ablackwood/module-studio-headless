import { z } from 'zod';
import { rigSchema } from './compile';
import type { Model } from '../assembly/layout';
import { id, type Joint } from './motion';
import { linkage } from './ram';
import { driveRatio } from './graph';
import { reach } from './ik';

type Values = Record<string, number>;
export const controls = z.record(id, z.number());
export const instant = z.number().min(0).max(1);
type Bindings = {
  shoulder: string;
  elbow: string;
  tip: [number, number];
  branch?: 1 | -1;
  slew?: string;
  curl?: string;
  curlRange?: [number, number];
};
type Operation = { deps: string[]; apply: (v: Values) => void };
export class RigController {
  private manual: Values = Object.create(null);
  private byId = new Map<string, Joint>();
  private driven = new Map<string, Operation>();
  private ordered: Operation[] = [];
  constructor(
    private model: Model,
    spec: z.input<typeof rigSchema> = {},
    private bindings?: Bindings,
  ) {
    const rig = rigSchema.parse(spec);
    for (const j of model.joints) this.byId.set(j.id, j);
    const connect = (name: string, from: string, ratio: number) =>
      this.driven.set(name, {
        deps: [from],
        apply: (v) => {
          v[name] = v[from] * ratio;
        },
      });
    for (const [name, d] of Object.entries(rig.links ?? {})) connect(name, d.from, d.ratio);
    for (const [name, d] of Object.entries(rig.drives ?? {})) connect(name, d.from, driveRatio(d));
    for (const r of rig.rams ?? []) {
      const solve = linkage(model, r),
        deps: string[] = [];
      for (let name of [r.target, this.get(r.base).parent]) {
        while (name && this.byId.has(name)) {
          deps.push(name);
          name = this.get(name).parent;
        }
      }
      const op: Operation = {
        deps,
        apply: (v) => {
          [v[r.base], v[r.slide]] = solve(0, v);
        },
      };
      this.driven.set(r.base, op);
      this.driven.set(r.slide, op);
    }
    const active = new Set<Operation>();
    const schedule = (name: string) => {
      this.get(name);
      const op = this.driven.get(name);
      if (!op || this.ordered.includes(op)) return;
      if (active.has(op)) throw Error('Joint dependency cycle');
      active.add(op);
      op.deps.forEach(schedule);
      active.delete(op);
      this.ordered.push(op);
    };
    this.driven.forEach((_, id) => schedule(id));
  }
  private get(name: string) {
    const j = this.byId.get(name);
    if (!j) throw Error('Unknown joint: ' + name);
    return j;
  }
  private check(id: string, n: number) {
    if (!Number.isFinite(n) || Math.abs(n) > (this.get(id).motion === 'rotate' ? 360 : 100))
      throw Error('Invalid travel: ' + id);
  }
  setJoint(id: string, n: number) {
    if (this.driven.has(id)) throw Error('Dependent joint: ' + id);
    this.check(id, n);
    this.manual[id] = n;
    return this;
  }
  reset() {
    this.manual = Object.create(null);
    return this;
  }
  setSlewAngle(degrees: number) {
    const name = this.bindings?.slew ?? 'slew';
    if (this.get(name).motion !== 'rotate') throw Error('Expected rotary slew');
    return this.setJoint(name, degrees);
  }
  setBucketCurl(fraction: number) {
    const [lo, hi] = this.bindings?.curlRange ?? [0, -90];
    const name = this.bindings?.curl ?? 'curl';
    if (this.get(name).motion !== 'rotate') throw Error('Expected rotary curl');
    return this.setJoint(name, lo + instant.parse(fraction) * (hi - lo));
  }
  setBucketTarget(x: number, y: number, z: number) {
    const b = this.bindings;
    if (!b) throw Error('Missing arm bindings');
    const a = this.get(b.shoulder),
      e = this.get(b.elbow);
    if (!b.slew && z !== 0) throw Error('Out of plane target');
    const [shoulder, elbow] = reach(a, e, b.tip, b.slew ? Math.hypot(x, z) : x, y, b.branch);
    if (this.driven.has(a.id) || this.driven.has(e.id)) throw Error('Dependent arm joint');
    if (b.slew) {
      const j = this.get(b.slew);
      if (a.parent !== j.id || j.axis[1] !== 1) throw Error('Expected parent +Y slew');
      this.setSlewAngle((Math.atan2(-z, x) * 180) / Math.PI);
    }
    return this.setJoint(a.id, shoulder).setJoint(e.id, elbow);
  }
  sample(t: number) {
    instant.parse(t);
    const v: Values = Object.create(null);
    for (const j of this.model.joints) {
      const k = Math.max(
          1,
          j.keys.findIndex((p) => p.at >= t),
        ),
        a = j.keys[k - 1],
        b = j.keys[k];
      v[j.id] = this.manual[j.id] ?? a.value + (b.value - a.value) * ((t - a.at) / (b.at - a.at));
    }
    for (const op of this.ordered) op.apply(v);
    for (const j of this.model.joints) this.check(j.id, v[j.id]);
    return v;
  }
}

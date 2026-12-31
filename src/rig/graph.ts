import { z } from 'zod';
import { id, type Joint } from './motion';
export const link = z.strictObject({ from: id, ratio: z.number().refine((n) => n !== 0) });
export class Drivers {
  private producers = new Map<string, { deps: string[]; compute: () => Joint['keys'] }>();
  private active = new Set<string>();
  private resolved = new Set<string>();
  constructor(
    readonly joints: Joint[],
    private auto: Set<string>,
  ) {}
  joint(name: string) {
    const j = this.joints.find((j) => j.id === name);
    if (!j) throw Error('Unknown joint: ' + name);
    return j;
  }
  add(name: string, deps: string[], compute: () => Joint['keys']) {
    this.joint(name);
    if (!this.auto.has(name) || this.producers.has(name)) throw Error('Conflicting driver: ' + name);
    this.producers.set(name, { deps, compute });
  }
  solve() {
    const visit = (name: string) => {
      const j = this.joint(name);
      if (this.resolved.has(name) || !this.auto.has(name)) return;
      if (this.active.has(name)) throw Error('Joint dependency cycle: ' + name);
      const driver = this.producers.get(name);
      if (!driver) throw Error('No driver for ' + name);
      this.active.add(name);
      driver.deps.forEach(visit);
      j.keys = driver.compute();
      this.active.delete(name);
      this.resolved.add(name);
    };
    this.auto.forEach(visit);
  }
}

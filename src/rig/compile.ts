import { animate, cycle } from './motion';
import { vehicle, installVehicle } from './vehicle';
import { drive, driveRatio } from './graph';
import { ram, installRam } from './ram';
import { arm, installArm } from './ik';
import { Drivers, link } from './graph';
import { customAssembly } from '../agent/customAssembly';
import { z } from 'zod';
import { arrange, layout, type Model } from '../assembly/layout';
import { id } from './motion';
export const rigSchema = z.strictObject({
  ik: z.array(arm).max(12).optional(),
  rams: z.array(ram).max(12).optional(),
  drives: z.record(id, drive).optional(),
  vehicles: z.array(vehicle).max(24).optional(),
  cycles: z.record(id, cycle).optional(),
  links: z.record(id, link).optional(),
  pivots: z.record(id, z.string().min(1).max(81)).optional(),
});
export type Rig = z.infer<typeof rigSchema>;
export function compileRig(input: Model, rig: Rig, design?: z.infer<typeof layout>, auto = new Set<string>()) {
  const place = { ...design?.place };
  for (const [joint, point] of Object.entries(rig.pivots ?? {})) {
    if (!input.joints.some((j) => j.id === joint)) throw Error('Missing pivot joint: ' + joint);
    if (Object.hasOwn(place, joint)) throw Error('Duplicate pivot: ' + joint);
    place[joint] = point;
  }
  const model = arrange(input, { ...design, place });
  const graph = new Drivers(model.joints, auto);
  for (const [name, { from, ratio }] of Object.entries(rig.links ?? {}))
    graph.add(name, [from], () => graph.joint(from).keys.map((k) => ({ ...k, value: k.value * ratio })));
  for (const a of rig.ik ?? []) installArm(graph, a);
  for (const r of rig.rams ?? []) installRam(graph, model, r);
  for (const [name, d] of Object.entries(rig.drives ?? {})) {
    if ([name, d.from].some((id) => graph.joint(id).motion !== 'rotate'))
      throw Error('Drive requires rotating shafts');
    const ratio = driveRatio(d);
    graph.add(name, [d.from], () => graph.joint(d.from).keys.map((k) => ({ ...k, value: k.value * ratio })));
  }
  for (const v of rig.vehicles ?? []) installVehicle(graph, v);
  for (const [name, c] of Object.entries(rig.cycles ?? {})) graph.add(name, [], () => animate(c));
  graph.solve();
  return customAssembly.parse(model);
}

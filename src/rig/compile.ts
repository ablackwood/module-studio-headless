import { z } from 'zod';
import { arrange, layout, type Model } from '../assembly/layout';
import { id } from './motion';
export const rigSchema = z.strictObject({
  pivots: z.record(id, z.string().min(1).max(81)).optional(),
});
export type Rig = z.infer<typeof rigSchema>;
export function compileRig(input: Model, rig: Rig, design?: z.infer<typeof layout>) {
  const place = { ...design?.place };
  for (const [joint, point] of Object.entries(rig.pivots ?? {})) {
    if (!input.joints.some((j) => j.id === joint)) throw Error('Missing pivot joint: ' + joint);
    if (Object.hasOwn(place, joint)) throw Error('Duplicate pivot: ' + joint);
    place[joint] = point;
  }
  return arrange(input, { ...design, place });
}

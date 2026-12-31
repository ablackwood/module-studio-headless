import { AnimationClip, AnimationMixer, Box3, LoopOnce, Object3D, Vector3 } from 'three';
import { z } from 'zod';
import { bodies, finding, type Finding } from './geometry';
import { bounds, collision, conflicts, name } from './spatial';
const point = z.tuple([z.number(), z.number(), z.number()]);
export const motion = z.strictObject({
  clip: name.optional(),
  samples: z.number().int().min(2).max(129).default(17),
  envelope: z.strictObject({ min: point, max: point }).optional(),
  collision: collision.optional(),
});
export function sweep(root: Object3D, clips: AnimationClip[], s: z.infer<typeof motion>) {
  const scene = root.clone(true),
    box = new Box3(),
    issues: Finding[] = [];
  const selected = s.clip ? clips.filter((c) => c.name === s.clip) : clips;
  if (!selected.length) throw Error('Missing animation');
  const limit = s.envelope && new Box3(new Vector3(...s.envelope.min), new Vector3(...s.envelope.max));
  if (limit?.isEmpty()) throw Error('Invalid envelope');
  let samples = 0;
  for (const clip of selected) {
    if (!clip.validate() || !(clip.duration > 0) || !clip.tracks.length) throw Error('Invalid clip');
    for (const t of clip.tracks) {
      const target = t.name.slice(0, t.name.lastIndexOf('.'));
      if (target && !scene.getObjectByName(target)) throw Error('Unbound track ' + t.name);
    }
    const times = new Set(Array.from({ length: s.samples }, (_, i) => (clip.duration * i) / (s.samples - 1)));
    for (const t of clip.tracks) for (const k of t.times) times.add(k);
    samples += times.size;
    if (samples > 1024) throw Error('Too many sampling times');
    const mixer = new AnimationMixer(scene),
      action = mixer.clipAction(clip).setLoop(LoopOnce, 1);
    action.clampWhenFinished = true;
    action.play();
    const seen = new Set<string>();
    for (const t of [...times].sort((a, b) => a - b)) {
      mixer.setTime(t);
      const parts = bodies(scene),
        frame = bounds(parts);
      box.union(frame);
      if (limit && !limit.containsBox(frame) && !seen.has('outside')) {
        issues.push(finding('outside', clip.name, t));
        seen.add('outside');
      }
      if (s.collision)
        for (const f of conflicts(parts, s.collision)) {
          if (!seen.has(f.subject)) {
            seen.add(f.subject);
            issues.push({ ...f, subject: clip.name + '@' + t.toFixed(4) + ':' + f.subject });
          }
        }
    }
    mixer.stopAllAction();
  }
  return { samples, min: box.min.toArray(), max: box.max.toArray(), issues };
}

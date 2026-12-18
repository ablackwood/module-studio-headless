import { AnimationClip, Object3D, Quaternion, QuaternionKeyframeTrack, VectorKeyframeTrack } from 'three';
import { effectiveObjectTransform, jointDuration, jointMotionKeys } from '../model/joints';
import type { Project } from '../model/types';
import { outputs } from '../mechanism/validate';

export const jointNodeName = (id: string): string => `joint_${id}`;
/** Forty linear intervals bound smoothstep pose error to less than 0.05% of each segment's travel. */
export const EASED_SEGMENT_STEPS = 40;
export const MAX_EASED_SAMPLES = 100_000;

export function findJointNode(root: Object3D, id: string): Object3D | undefined {
  let found: Object3D | undefined;
  root.traverse(node => {
    if (node.name !== jointNodeName(id) || node.userData.moduleEditor) return;
    if (found) throw new Error(`Duplicate GLB joint node ${jointNodeName(id)}.`);
    found = node;
  });
  return found;
}

/** Keyframes target ordinary glTF nodes by UUID; the exported clip has no app-specific rig extension. */
export function buildJointAnimation(project: Project, root: Object3D): AnimationClip[] {
  // An implicit min-to-max sweep would pull linked pins apart. Keep explicit
  // legacy channels, but leave unkeyed followers to the mechanism baker.
  const owned = new Set(Object.values(project.mechanismsById ?? {}).flatMap(m => m.constraints.flatMap(outputs)));
  const joints = Object.values(project.objectsById).flatMap(object => {
    if (object.kind !== 'joint' || !object.joint) return [];
    if (owned.has(object.id) && !object.joint.keyframes && !object.joint.animations?.length) return [];
    const node = findJointNode(root, object.id);
    return node ? [{ object, joint: object.joint, node }] : [];
  });
  const names = [...new Set(joints.flatMap(({ joint }) => joint.animations?.map(animation => animation.name) ?? []))];
  return (names.length ? names : [undefined]).flatMap(name => {
    const tracks: (QuaternionKeyframeTrack | VectorKeyframeTrack)[] = [];
    let easedSamples = 0;
    const clipDuration = Math.max(0, ...joints.map(({ joint }) => name === undefined
      ? jointDuration(joint) : joint.animations?.find(entry => entry.name === name)?.duration ?? 0));
    for (const { object, joint, node } of joints) {
      const animation = joint.animations?.find(entry => entry.name === name);
      if (name !== undefined && !animation) continue;
      const keys = animation ? animation.keyframes : jointMotionKeys(joint);
      const times: number[] = [], values: number[] = [];
      let previous: Quaternion | undefined;
      for (let segment = 0; segment < keys.length - 1; segment++) {
        const start = keys[segment], end = keys[segment + 1];
        const delta = end.value - start.value, eased = start.easing === 'easeInOut';
        const steps = Math.max(eased ? EASED_SEGMENT_STEPS : 1,
          joint.motion === 'rotate' ? Math.ceil(Math.abs(delta) * (eased ? 1.5 : 1) / (Math.PI / 2)) : 1);
        if (eased && (easedSamples += steps) > MAX_EASED_SAMPLES) {
          throw new Error(`Eased joint animation exceeds ${MAX_EASED_SAMPLES} samples. Reduce eased segments or included joints.`);
        }
        for (let i = segment === 0 ? 0 : 1; i <= steps; i++) {
          const fraction = i / steps;
          const progress = eased ? fraction * fraction * (3 - 2 * fraction) : fraction;
          const transform = effectiveObjectTransform(object, start.value + delta * progress);
          times.push(start.time + (end.time - start.time) * fraction);
          if (joint.motion === 'rotate') {
            const quaternion = new Quaternion(...transform.rotation);
            if (previous && quaternion.dot(previous) < 0) {
              quaternion.set(-quaternion.x, -quaternion.y, -quaternion.z, -quaternion.w);
            }
            values.push(...quaternion.toArray());
            previous = quaternion;
          } else {
            values.push(...transform.position);
          }
        }
      }
      tracks.push(joint.motion === 'rotate'
        ? new QuaternionKeyframeTrack(`${node.uuid}.quaternion`, times, values)
        : new VectorKeyframeTrack(`${node.uuid}.position`, times, values));
    }
    return tracks.length && clipDuration > 0 ? [new AnimationClip(name ?? 'Articulation', clipDuration, tracks)] : [];
  });
}

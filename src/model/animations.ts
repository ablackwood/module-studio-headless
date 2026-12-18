import { unlockedObjectById, subtreeIds } from './helpers';
import { jointDuration, jointMotionKeys, MAX_JOINT_KEYFRAMES, updateJoint } from './joints';
import type { JointAnimation, JointKeyframe, Project } from './types';

export function sampleJointKeys(keys: readonly JointKeyframe[], time: number): number {
  if (time <= keys[0].time) return keys[0].value;
  const end = keys.findIndex(key => key.time >= time);
  if (end < 0) return keys[keys.length - 1].value;
  const a = keys[end - 1], b = keys[end];
  const t = (time - a.time) / (b.time - a.time);
  const blend = a.easing === 'easeInOut' ? t * t * (3 - 2 * t) : t;
  return a.value + (b.value - a.value) * blend;
}

export function animationNames(project: Project): string[] {
  return [...new Set(Object.values(project.objectsById).flatMap(object =>
    object.joint?.animations?.map(animation => animation.name) ?? []))];
}

export function setJointAnimation(project: Project, id: string, animation: JointAnimation): void {
  const object = unlockedObjectById(project, id);
  if (!object.joint || object.kind !== 'joint') throw new Error('Select a joint to author an animation.');
  const animations = [...(object.joint.animations ?? [])];
  const index = animations.findIndex(entry => entry.name === animation.name);
  if (index < 0) animations.push(animation); else animations[index] = animation;
  updateJoint(project, id, { ...object.joint, animations });
}

export interface CaptureAnimationOptions {
  name: string;
  source?: string;
  rootId?: string;
  jointIds?: readonly string[];
  start?: number;
  end?: number;
  duration?: number;
}

/** Exact whole-curve copies; cut eased segments are sampled rather than incorrectly re-eased. */
export function captureAnimationClip(project: Project, options: CaptureAnimationOptions): void {
  const ids = options.rootId ? subtreeIds(project, options.rootId) : Object.keys(project.objectsById);
  const included = options.jointIds && new Set(options.jointIds);
  const joints = ids.filter(id => !included || included.has(id)).map(id => project.objectsById[id])
    .filter(object => object.kind === 'joint' && object.joint);
  if (!joints.length) throw new Error('No joints found for this animation.');
  if (options.source && !joints.some(object => object.joint!.animations?.some(animation => animation.name === options.source))) {
    throw new Error('Source animation does not exist in the selected subtree.');
  }
  const sources = joints.map(object => {
    const joint = object.joint!;
    const source = options.source ? joint.animations?.find(entry => entry.name === options.source) : undefined;
    return { object, duration: source?.duration ?? jointDuration(joint),
      keys: source?.keyframes ?? (options.source
        ? [{ time: 0, value: joint.restValue }, { time: jointDuration(joint), value: joint.restValue }]
        : jointMotionKeys(joint)) };
  });
  const start = options.start ?? 0, end = options.end ?? Math.max(...sources.map(source => source.duration));
  const duration = options.duration ?? end - start;
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end < start ||
    end > 120 || !(duration >= 0.1 && duration <= 120)) throw new Error('Use source times within 0-120 seconds and an output duration of 0.1-120 seconds.');
  for (const { object, keys } of sources) {
    let frames: JointKeyframe[];
    if (start === end) {
      frames = [{ time: 0, value: sampleJointKeys(keys, start) }, { time: duration, value: sampleJointKeys(keys, start) }];
    } else {
      const cutsEase = keys.some((key, index) => {
        const next = keys[index + 1];
        return next && key.easing && ((start > key.time && start < next.time) || (end > key.time && end < next.time));
      });
      const times = cutsEase
        ? Array.from({ length: MAX_JOINT_KEYFRAMES }, (_, i) => start + (end - start) * i / (MAX_JOINT_KEYFRAMES - 1))
        : [start, ...keys.filter(key => key.time > start && key.time < end).map(key => key.time), end];
      frames = times.map((time, index) => ({
        time: index === 0 ? 0 : index === times.length - 1 ? duration : (time - start) * duration / (end - start),
        value: sampleJointKeys(keys, time),
        ...(!cutsEase && index < times.length - 1 && keys.find(key => key.time === time)?.easing
          ? { easing: 'easeInOut' as const } : {}),
      }));
    }
    setJointAnimation(project, object.id, { name: options.name, duration, keyframes: frames });
  }
}

export function deleteAnimationClip(project: Project, name: string): void {
  if (!animationNames(project).includes(name)) throw new Error('Animation does not exist.');
  for (const object of Object.values(project.objectsById)) {
    if (!object.joint?.animations?.some(animation => animation.name === name)) continue;
    unlockedObjectById(project, object.id);
    object.joint.animations = object.joint.animations.filter(animation => animation.name !== name);
    if (!object.joint.animations.length) delete object.joint.animations;
  }
}

export function renameAnimationClip(project: Project, previous: string, name: string): void {
  const next = name.trim();
  if (!next || next.length > 100) throw new Error('Animation names must be nonempty and at most 100 characters.');
  if (next === previous) return;
  const names = animationNames(project);
  if (!names.includes(previous)) throw new Error('Animation does not exist.');
  if (names.includes(next)) throw new Error(`Animation "${next}" already exists.`);
  const channels = Object.values(project.objectsById).flatMap(({ id, joint }) =>
    joint?.animations?.some(clip => clip.name === previous) ? [{ id, joint, clips: joint.animations }] : []);
  channels.forEach(({ id }) => unlockedObjectById(project, id));
  for (const { joint, clips } of channels) {
    joint.animations = clips.map(clip => clip.name === previous ? { ...clip, name: next } : clip);
  }
}

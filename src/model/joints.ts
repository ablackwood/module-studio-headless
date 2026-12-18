import { Matrix4, Quaternion, Vector3 } from 'three';
import { createObject, insertObject, unlockedObjectById } from './helpers';
import { protectMechanismJoint } from './mechanisms';
import type { JointDefinition, JointKeyframe, Project, SceneObject, Transform } from './types';

export const DEFAULT_JOINT: JointDefinition = {
  axis: [0, 1, 0], motion: 'rotate', limits: { min: 0, max: Math.PI / 2 }, restValue: 0,
};
export const MAX_JOINT_KEYFRAMES = 64;
export const MIN_JOINT_KEYFRAME_INTERVAL = 0.001;
export const MIN_JOINT_DURATION = 0.1;
export const MAX_JOINT_DURATION = 120;

export function jointDuration(joint: { duration?: number }): number {
  return joint.duration ?? 1;
}

export function jointMotionKeys(joint: JointDefinition): readonly JointKeyframe[] {
  return joint.keyframes ?? [{ time: 0, value: joint.limits.min }, { time: jointDuration(joint), value: joint.limits.max }];
}

export function jointIssues(value: unknown): string[] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return ['Joint settings are required.'];
  const joint = value as Partial<JointDefinition>;
  const issues: string[] = [];
  if (!Array.isArray(joint.axis) || joint.axis.length !== 3 ||
    !joint.axis.every(n => typeof n === 'number' && Number.isFinite(n)) ||
    Math.abs(Math.hypot(...joint.axis) - 1) > 1e-6) issues.push('Joint axis must be a finite unit vector.');
  if (joint.motion !== 'rotate' && joint.motion !== 'translate') issues.push('Joint motion must be rotate or translate.');
  const limits = joint.limits;
  if (!limits || typeof limits !== 'object' ||
    !Number.isFinite(limits.min) || !Number.isFinite(limits.max) ||
    limits.min >= limits.max || Math.max(Math.abs(limits.min), Math.abs(limits.max)) > (joint.motion === 'rotate' ? 2 * Math.PI : 1e6)) {
    issues.push(`Joint limits must be finite and increasing (${joint.motion === 'rotate' ? 'within ±2π radians' : 'within ±1,000,000 meters'}).`);
  }
  if (typeof joint.restValue !== 'number' || !Number.isFinite(joint.restValue) ||
    !limits || joint.restValue < limits.min || joint.restValue > limits.max) issues.push('Joint rest value must be within its limits.');
  if (joint.duration !== undefined && (typeof joint.duration !== 'number' ||
    !Number.isFinite(joint.duration) || joint.duration < MIN_JOINT_DURATION || joint.duration > MAX_JOINT_DURATION)) {
    issues.push(`Joint duration must be between ${MIN_JOINT_DURATION} and ${MAX_JOINT_DURATION} seconds.`);
  }
  if (joint.keyframes !== undefined) {
    const keys = joint.keyframes;
    const duration = jointDuration(joint);
    if (!Array.isArray(keys) || keys.length < 2 || keys.length > MAX_JOINT_KEYFRAMES) {
      issues.push(`Joint motion requires 2–${MAX_JOINT_KEYFRAMES} keyframes.`);
    } else {
      if (keys[0]?.time !== 0 || keys.at(-1)?.time !== duration) {
        issues.push('Joint keyframes must start at 0 and end at the joint duration in seconds.');
      }
      let previous = -Infinity;
      for (const key of keys) {
        if (!key || typeof key !== 'object' || typeof key.time !== 'number' || !Number.isFinite(key.time) ||
          key.time < 0 || key.time > duration || key.time - previous < MIN_JOINT_KEYFRAME_INTERVAL - 1e-10) {
          issues.push('Joint keyframe times must increase by at least 0.001 seconds and stay within the joint duration.');
          break;
        }
        previous = key.time;
      }
      if (keys.some(key => !key || typeof key !== 'object' || typeof key.value !== 'number' ||
        !Number.isFinite(key.value) || !limits || key.value < limits.min || key.value > limits.max)) {
        issues.push('Joint keyframe values must be finite and within the joint limits.');
      }
      if (keys.some((key, index) => key && typeof key === 'object' && 'easing' in key &&
        (key.easing !== 'easeInOut' || index === keys.length - 1))) {
        issues.push('Joint easing must be easeInOut on a segment start; the final keyframe cannot have easing.');
      }
    }
  }
  if (joint.animations !== undefined) {
    if (!Array.isArray(joint.animations) || joint.animations.length > 32) {
      issues.push('A joint supports at most 32 named animations.');
    } else {
      const names = new Set<string>();
      for (const animation of joint.animations) {
        if (!animation || typeof animation !== 'object' || typeof animation.name !== 'string' ||
          !animation.name.trim() || animation.name.length > 100 || names.has(animation.name)) {
          issues.push('Animation names must be nonempty, unique and at most 100 characters.');
          continue;
        }
        names.add(animation.name);
        const { animations: _animations, ...settings } = joint;
        if (!Array.isArray(animation.keyframes) || typeof animation.duration !== 'number') {
          issues.push(`Animation "${animation.name}" needs a duration and keyframes.`);
          continue;
        }
        issues.push(...jointIssues({ ...settings, duration: animation.duration, keyframes: animation.keyframes })
          .map(message => `Animation "${animation.name}": ${message}`));
      }
    }
  }
  return issues;
}

export function jointMotionMatrix(joint: JointDefinition): Matrix4 {
  const axis = new Vector3(...joint.axis);
  return joint.motion === 'rotate'
    ? new Matrix4().makeRotationAxis(axis, joint.restValue)
    : new Matrix4().makeTranslation(...axis.multiplyScalar(joint.restValue).toArray());
}

/** The object transform is the pivot frame at zero motion; the joint value acts inside it. */
export function effectiveObjectTransform(object: SceneObject, value = object.joint?.restValue): Transform {
  if (object.kind === 'bone') return object.bone?.pose ?? object.transform;
  if (object.kind !== 'joint') return object.transform;
  if (!object.joint || value === undefined) throw new Error(`Joint "${object.name}" has no joint settings.`);
  const base = object.transform, axis = new Vector3(...object.joint.axis);
  const rotation = new Quaternion(...base.rotation);
  if (object.joint.motion === 'rotate') {
    return { ...base, rotation: rotation.multiply(new Quaternion().setFromAxisAngle(axis, value)).normalize().toArray() };
  }
  const position = new Vector3(...base.position).add(axis.multiplyScalar(value * base.scale[0]).applyQuaternion(rotation));
  return { ...base, position: position.toArray() };
}

export function createJoint(project: Project, parentId: string, settings: JointDefinition): string {
  const parent = unlockedObjectById(project, parentId);
  if (parent.kind === 'mesh') throw new Error('A mesh cannot parent a joint. Choose a module, assembly or connector.');
  const issues = jointIssues(settings);
  if (issues.length) throw new Error(issues.join(' '));
  const joint = createObject('joint', 'Joint', parentId);
  joint.joint = structuredClone(settings);
  insertObject(project, joint);
  return joint.id;
}

export function updateJoint(project: Project, id: string, settings: JointDefinition): void {
  protectMechanismJoint(project, id);
  const object = unlockedObjectById(project, id);
  if (object.kind !== 'joint' || !object.joint) throw new Error('Select a joint to change its settings.');
  if (object.joint.animations?.length && object.joint.motion !== settings.motion) {
    throw new Error('Remove named animations before changing joint motion units.');
  }
  const issues = jointIssues(settings);
  if (issues.length) throw new Error(issues.join(' '));
  object.joint = structuredClone(settings);
}

export function setJointLimits(project: Project, id: string, limits: JointDefinition['limits']): void {
  const object = unlockedObjectById(project, id);
  if (!object.joint || object.kind !== 'joint') throw new Error('Select a joint to change its limits.');
  updateJoint(project, id, { ...object.joint, limits });
}

export function setJointPose(project: Project, id: string, value: number): void {
  const object = unlockedObjectById(project, id);
  if (!object.joint || object.kind !== 'joint') throw new Error('Select a joint to change its rest pose.');
  updateJoint(project, id, { ...object.joint, restValue: value });
}

export function setJointDuration(project: Project, id: string, duration: number): void {
  const object = unlockedObjectById(project, id);
  if (!object.joint || object.kind !== 'joint') throw new Error('Select a joint to change its duration.');
  const previous = jointDuration(object.joint);
  const keyframes = object.joint.keyframes?.map((key, index, keys) => ({
    ...key, time: index === 0 ? 0 : index === keys.length - 1 ? duration : key.time * duration / previous,
  }));
  updateJoint(project, id, { ...object.joint, duration, ...(keyframes ? { keyframes } : {}) });
}

export function setJointKeyframes(project: Project, id: string, keyframes: JointKeyframe[]): void {
  const object = unlockedObjectById(project, id);
  if (!object.joint || object.kind !== 'joint') throw new Error('Select a joint to author motion keyframes.');
  updateJoint(project, id, { ...object.joint, keyframes });
}

export function clearJointKeyframes(project: Project, id: string): void {
  const object = unlockedObjectById(project, id);
  if (!object.joint || object.kind !== 'joint') throw new Error('Select a joint to reset its motion.');
  const { keyframes: _keys, ...settings } = object.joint;
  updateJoint(project, id, settings);
}

import { Matrix4 } from 'three';
import { cloneDocument, createObject, insertObject, objectById, unlockedObjectById } from './helpers';
import { localMatrix } from './transforms';
import type { Project, Quat, SceneObject, Transform, Vec3 } from './types';

export function skeletonRootBoneId(project: Project, boneId: string): string {
  const start = objectById(project, boneId);
  if (start.kind !== 'bone') throw new Error(`Object "${start.name}" is not a bone.`);
  let current: SceneObject = start;
  const seen = new Set<string>([current.id]);
  while (current.parentId !== null) {
    if (seen.has(current.parentId)) throw new Error('Bone hierarchy contains a cycle.');
    seen.add(current.parentId);
    const parent = objectById(project, current.parentId);
    if (parent.kind !== 'bone') break;
    current = parent;
  }
  return current.id;
}

export function collectSkeletonBoneIds(project: Project, skeletonRootId: string): string[] {
  const root = objectById(project, skeletonRootId);
  if (root.kind !== 'bone') throw new Error(`Skeleton root "${root.name}" must be a bone.`);
  if (root.parentId !== null && objectById(project, root.parentId).kind === 'bone') {
    throw new Error(`"${root.name}" is a child bone; pass the skeleton's root bone instead.`);
  }
  const result: string[] = [];
  const seen = new Set<string>();
  const visit = (id: string) => {
    if (seen.has(id)) throw new Error('Skeleton hierarchy contains a cycle.');
    seen.add(id);
    const node = objectById(project, id);
    if (node.kind !== 'bone') return;
    result.push(id);
    for (const childId of node.childIds) visit(childId);
  };
  visit(skeletonRootId);
  return result;
}

export function assertUniqueBoneNames(project: Project, skeletonRootId: string): void {
  const names = new Set<string>();
  for (const id of collectSkeletonBoneIds(project, skeletonRootId)) {
    const name = project.objectsById[id].name.trim();
    if (!name) throw new Error('Bone names must be non-empty.');
    if (names.has(name)) throw new Error(`Bone name "${name}" must be unique within its skeleton.`);
    names.add(name);
  }
}

/** World matrix of an object using strictly rest/bind transforms (ignoring temporary bone.pose). */
export function restWorldMatrix(project: Project, objectId: string): Matrix4 {
  const chain: SceneObject[] = [], seen = new Set<string>();
  let id: string | null = objectId;
  while (id !== null) {
    if (seen.has(id)) throw new Error('Cannot calculate rest world transform: hierarchy cycle.');
    seen.add(id);
    const object = objectById(project, id);
    chain.push(object);
    id = object.parentId;
  }
  const matrix = new Matrix4();
  for (let i = chain.length - 1; i >= 0; i--) {
    matrix.multiply(localMatrix(chain[i].transform));
  }
  return matrix;
}

export function createBone(
  project: Project,
  parentId: string,
  name: string,
  options: { position?: Vec3; rotation?: Quat; scale?: Vec3; attachment?: boolean } = {},
): string {
  const parent = unlockedObjectById(project, parentId);
  if (!['module', 'assembly', 'bone'].includes(parent.kind)) {
    throw new Error('Bones must be parented under a module, assembly, or parent bone.');
  }
  const trimmed = name.trim();
  if (!trimmed) throw new Error('Bone name must be non-empty.');
  if (parent.kind === 'bone') {
    const rootId = skeletonRootBoneId(project, parentId);
    for (const existingId of collectSkeletonBoneIds(project, rootId)) {
      if (project.objectsById[existingId].name.trim() === trimmed) {
        throw new Error(`Bone name "${trimmed}" must be unique within its skeleton.`);
      }
    }
  }
  const bone = createObject('bone', trimmed, parentId);
  if (options.position) bone.transform.position = [...options.position];
  if (options.rotation) {
    const norm = Math.hypot(...options.rotation);
    if (!Number.isFinite(norm) || norm < 1e-9) throw new Error('Bone rotation must be a non-zero finite quaternion.');
    bone.transform.rotation = options.rotation.map(v => v / norm) as Quat;
  }
  if (options.scale) {
    if (options.scale.some(v => !Number.isFinite(v) || v <= 0) ||
      Math.abs(options.scale[0] - options.scale[1]) > options.scale[0] * 1e-8 ||
      Math.abs(options.scale[0] - options.scale[2]) > options.scale[0] * 1e-8) {
      throw new Error('Bone scale must be positive, finite, and uniform.');
    }
    bone.transform.scale = [...options.scale];
  }
  bone.bone = options.attachment ? { attachment: true } : {};
  insertObject(project, bone);
  return bone.id;
}

export function setBonePose(project: Project, boneId: string, pose: Partial<Transform>): void {
  const object = unlockedObjectById(project, boneId);
  if (object.kind !== 'bone') throw new Error('Select a bone to pose.');
  const current = object.bone?.pose ?? object.transform;
  const next: Transform = {
    position: pose.position ? [...pose.position] : [...current.position],
    rotation: pose.rotation ? [...pose.rotation] : [...current.rotation],
    scale: pose.scale ? [...pose.scale] : [...current.scale],
  };
  if (next.position.some(v => !Number.isFinite(v))) throw new Error('Bone pose position must be finite.');
  const norm = Math.hypot(...next.rotation);
  if (!Number.isFinite(norm) || norm < 1e-9) throw new Error('Bone pose rotation must be a non-zero finite quaternion.');
  next.rotation = next.rotation.map(v => v / norm) as Quat;
  if (next.scale.some(v => !Number.isFinite(v) || v <= 0) ||
    Math.abs(next.scale[0] - next.scale[1]) > next.scale[0] * 1e-8 ||
    Math.abs(next.scale[0] - next.scale[2]) > next.scale[0] * 1e-8) {
    throw new Error('Bone pose scale must be positive, finite, and uniform.');
  }
  object.bone = { ...(object.bone ?? {}), pose: next };
}

export function clearBonePose(project: Project, boneId: string): void {
  const object = unlockedObjectById(project, boneId);
  if (object.kind !== 'bone') throw new Error('Select a bone to clear its pose.');
  if (!object.bone?.pose) return;
  const { pose: _pose, ...rest } = object.bone;
  object.bone = rest;
}

export function resetSkeletonPose(project: Project, skeletonRootId: string): void {
  for (const id of collectSkeletonBoneIds(project, skeletonRootId)) {
    clearBonePose(project, id);
  }
}

export function applySkeletonPoseAsRest(project: Project, skeletonRootId: string): void {
  for (const id of collectSkeletonBoneIds(project, skeletonRootId)) {
    const bone = unlockedObjectById(project, id);
    if (bone.bone?.pose) {
      bone.transform = cloneDocument(bone.bone.pose);
      const { pose: _pose, ...rest } = bone.bone;
      bone.bone = rest;
    }
  }
}

/** Standard 24-bone crowd character biped: +Y up, facing +Z, feet at Y = 0, origin between feet. */
export function createHumanoidSkeleton(
  project: Project,
  containerId: string,
): { rootBoneId: string; bonesByName: Record<string, string> } {
  const container = unlockedObjectById(project, containerId);
  if (!['module', 'assembly'].includes(container.kind)) {
    throw new Error('Humanoid skeleton requires a module or assembly container.');
  }
  const bonesByName: Record<string, string> = {};
  const add = (parentId: string, name: string, position: Vec3, attachment = false): string => {
    const id = createBone(project, parentId, name, { position, attachment });
    bonesByName[name] = id;
    return id;
  };
  const hips = add(containerId, 'hips', [0, 0.92, 0]);
  const spine = add(hips, 'spine', [0, 0.18, 0]);
  const chest = add(spine, 'chest', [0, 0.20, 0]);
  const neck = add(chest, 'neck', [0, 0.16, 0]);
  const head = add(neck, 'head', [0, 0.10, 0]);
  add(head, 'attach-head', [0, 0.16, 0], true);

  for (const [side, sign] of [['l', 1], ['r', -1]] as const) {
    const shoulder = add(chest, `shoulder-${side}`, [sign * 0.08, 0.12, 0]);
    const upperArm = add(shoulder, `upper-arm-${side}`, [sign * 0.10, 0, 0]);
    const forearm = add(upperArm, `forearm-${side}`, [sign * 0.26, 0, 0]);
    const hand = add(forearm, `hand-${side}`, [sign * 0.24, 0, 0]);
    add(hand, `attach-hand-${side}`, [sign * 0.08, 0, 0.02], true);

    const thigh = add(hips, `thigh-${side}`, [sign * 0.10, -0.04, 0]);
    const shin = add(thigh, `shin-${side}`, [0, -0.44, 0]);
    const foot = add(shin, `foot-${side}`, [0, -0.44, 0]);
    add(foot, `toe-${side}`, [0, 0, 0.14]);
  }
  return { rootBoneId: hips, bonesByName };
}

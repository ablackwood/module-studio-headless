import { Euler, Matrix4, Quaternion, Vector3 } from 'three';
import type { Project, SceneObject, Transform } from './types';
import { objectById, unlockedObjectById } from './helpers';
import { effectiveObjectTransform, jointMotionMatrix } from './joints';
import type { Vec3 } from './types';

export function numericDelta(kind: 'translate' | 'rotate' | 'scale', values: Vec3, pivot: Vector3, orientation: Quaternion): Matrix4 {
  if (kind === 'translate') return new Matrix4().makeTranslation(...new Vector3(...values).applyQuaternion(orientation).toArray());
  const rotation = kind === 'rotate' ? new Quaternion().setFromEuler(new Euler(...values)) : new Quaternion();
  const local = new Matrix4().compose(new Vector3(), rotation, kind === 'scale' ? new Vector3(...values) : new Vector3(1, 1, 1));
  const frame = new Matrix4().compose(pivot, orientation, new Vector3(1, 1, 1));
  return frame.clone().multiply(local).multiply(frame.invert());
}

export function transformObjectPlacements(project: Project, ids: string[], delta: Matrix4): { objectId: string; transform: Transform }[] {
  if (!delta.elements.every(Number.isFinite)) throw new Error('The transform must be finite.');
  return selectedRoots(project, ids).map(objectId => {
    const object = unlockedObjectById(project, objectId);
    const parent = object.parentId ? worldMatrix(project, object.parentId) : new Matrix4();
    const placement = parent.invert().multiply(delta).multiply(worldMatrix(project, objectId));
    if (object.joint) placement.multiply(jointMotionMatrix(object.joint).invert());
    return { objectId, transform: decomposePlacement(placement, object.kind) };
  });
}

export function localMatrix(transform: Transform): Matrix4 {
  return new Matrix4().compose(new Vector3(...transform.position), new Quaternion(...transform.rotation), new Vector3(...transform.scale));
}
export function selectedRoots(project: Project, ids: string[]): string[] {
  const selected = new Set(ids);
  return [...selected].filter(id => {
    let object = objectById(project, id);
    const seen = new Set([id]);
    while (object.parentId !== null) {
      if (seen.has(object.parentId)) throw new Error('Hierarchy contains a cycle.');
      seen.add(object.parentId);
      if (selected.has(object.parentId)) return false;
      object = objectById(project, object.parentId);
    }
    return true;
  });
}
export function worldMatrix(project: Project, objectId: string): Matrix4 {
  const chain: SceneObject[] = [], seen = new Set<string>();
  let id: string | null = objectId;
  while (id !== null) {
    if (seen.has(id)) throw new Error('Cannot calculate world transform: hierarchy cycle.');
    seen.add(id);
    const object = objectById(project, id);
    chain.push(object);
    id = object.parentId;
  }
  const matrix = new Matrix4();
  for (let i = chain.length - 1; i >= 0; i--) matrix.multiply(localMatrix(effectiveObjectTransform(chain[i])));
  return matrix;
}
export function decomposePlacement(matrix: Matrix4, kind: SceneObject['kind']): Transform {
  if (!matrix.elements.every(Number.isFinite) || matrix.determinant() <= 0) throw new Error('Placement requires a finite, positive, invertible transform.');
  const position = new Vector3(), rotation = new Quaternion(), scale = new Vector3();
  matrix.decompose(position, rotation, scale);
  rotation.normalize();
  const reconstructed = new Matrix4().compose(position, rotation, scale);
  const tolerance = 1e-8 * Math.max(1, ...matrix.elements.map(Math.abs));
  if (matrix.elements.some((value, i) => Math.abs(value - reconstructed.elements[i]) > tolerance)) {
    throw new Error('Reparenting would require unsupported shear. Remove non-uniform scale from the parent first.');
  }
  if (kind !== 'mesh' && (Math.abs(scale.x - scale.y) > 1e-8 * scale.x || Math.abs(scale.x - scale.z) > 1e-8 * scale.x)) {
    throw new Error('Module, assembly, connector and joint nodes cannot have non-uniform scale.');
  }
  return { position: position.toArray(), rotation: rotation.toArray(), scale: scale.toArray() };
}

import { Matrix3, Matrix4, Quaternion, Vector3 } from 'three';
import { evaluateEditingSource } from '../geometry/editing';
import { analyze } from '../topology/validation';
import { cloneDocument, objectById, subtreeIds, unlockedObjectById } from './helpers';
import { decomposePlacement, numericDelta, selectedRoots, transformObjectPlacements, worldMatrix } from './transforms';
import { duplicateObject, makeUnique } from './commands';
import { protectSkinBindings } from './skinning';
import { protectMechanismBindings } from './mechanisms';
import { validateProject } from './validation';
import type { Project, Transform, Vec3 } from './types';

export type MoveAnchor =
  | { objectId: string; kind: 'origin' | 'attachment-origin' }
  | { objectId: string; kind: 'connection-point'; elementId: string }
  | { objectId: string; sourceId: string; elementId: string;
      kind: 'mesh-vertex' | 'mesh-edge-midpoint' | 'mesh-face-center' |
        'cad-edge-start' | 'cad-edge-end' | 'cad-edge-midpoint' | 'cad-circle-center' | 'cad-face-center' };
export interface MoveCandidate {
  anchor: MoveAnchor; label: string; position: Vec3; direction?: Vec3; normal?: Vec3;
}
export type MoveDirection =
  | { kind: 'vector'; vector: Vec3; space: 'world' | 'local' }
  | { kind: 'two-points'; from: MoveAnchor; to: MoveAnchor }
  | { kind: 'edge' | 'face-normal'; anchor: MoveAnchor };
export type PrecisionMove =
  | { kind: 'offset'; offset: Vec3; space: 'world' | 'local' }
  | { kind: 'distance'; distance: number; direction: MoveDirection }
  | { kind: 'point-to-point'; source: MoveAnchor; target: MoveAnchor }
  | { kind: 'point-to-position'; source: MoveAnchor; position: Vec3 }
  | { kind: 'free'; offset: Vec3; angles: Vec3; pivot: Vec3; space: 'world' | 'local' }
  | { kind: 'rotate'; angles: Vec3; pivot: Vec3; space: 'world' | 'local' }
  | { kind: 'align'; source: MoveAnchor; target: MoveAnchor; orient: boolean }
  | { kind: 'align-edge' | 'align-face'; source: MoveAnchor; target: MoveAnchor; pivot: Vec3;
      points?: { source: MoveAnchor; target: MoveAnchor } };
export interface PrecisionMoveArgs { objectIds: string[]; move: PrecisionMove; axes?: [boolean, boolean, boolean]; copy?: 'shared' | 'independent' }
export interface MovePlacement { objectId: string; transform: Transform }
export interface PreparedMove { delta: Vec3; placements: MovePlacement[]; start: Vec3; end: Vec3; rotation?: number; createdIds?: string[] }

function finiteVector(values: Vec3): Vector3 {
  if (!Array.isArray(values) || values.length !== 3 || !values.every(Number.isFinite)) {
    throw new Error('Move values must contain three finite numbers.');
  }
  return new Vector3(...values);
}
function unit(vector: Vector3): Vector3 {
  const scale = Math.max(...vector.toArray().map(Math.abs));
  if (!Number.isFinite(scale) || scale === 0) throw new Error('Choose a non-zero direction or two distinct points.');
  return vector.divideScalar(scale).normalize();
}
export function moveObjectVisible(project: Project, objectId: string): boolean {
  let object = objectById(project, objectId);
  const seen = new Set<string>();
  while (true) {
    if (seen.has(object.id)) throw new Error('Hierarchy contains a cycle.');
    seen.add(object.id);
    if (!object.visible) return false;
    if (object.parentId === null) return true;
    object = objectById(project, object.parentId);
  }
}
export function movingObjectIds(project: Project, objectIds: string[]): Set<string> {
  return new Set(selectedRoots(project, objectIds).flatMap(id => subtreeIds(project, id)));
}
export function moveAnchorDiagnostics(project: Project, objectId: string): string[] {
  const object = objectById(project, objectId), source = project.geometrySourcesById[object.sourceId ?? ''];
  if (object.skin) return ['Bound mesh geometry snaps are unavailable; use its frame origin or clear the skin.'];
  if (source?.type === 'cad' && source.display.edges.some(edge => edge.anchors === undefined)) {
    return ['This older CAD display lacks native edge anchors. Retessellate the body or reopen the native project before picking its vertices or circle centers.'];
  }
  return [];
}
export function listMoveCandidates(project: Project, objectId: string): MoveCandidate[] {
  const object = objectById(project, objectId);
  if (!moveObjectVisible(project, objectId)) throw new Error(`"${object.name}" is hidden by itself or an ancestor.`);
  const matrix = worldMatrix(project, objectId), normalMatrix = new Matrix3().getNormalMatrix(matrix);
  const result: MoveCandidate[] = [];
  const add = (anchor: MoveAnchor, label: string, point: Vec3, direction?: Vec3, normal?: Vec3) => {
    result.push({ anchor, label: `${object.name}: ${label}`, position: finiteVector(point).applyMatrix4(matrix).toArray(),
      ...(direction ? { direction: unit(finiteVector(direction).applyMatrix3(new Matrix3().setFromMatrix4(matrix))).toArray() } : {}),
      ...(normal ? { normal: unit(finiteVector(normal).applyMatrix3(normalMatrix)).toArray() } : {}),
    });
  };
  add({ objectId, kind: 'origin' }, 'Object origin', [0, 0, 0]);
  if (object.connector) {
    add({ objectId, kind: 'attachment-origin' }, 'Attachment origin', object.connector.connectionOrigin.position);
    object.connector.connectionPoints.forEach(point => add({ objectId, kind: 'connection-point', elementId: point.pointId },
      `Connection ${point.cavityLabel}`, point.position));
  }
  if (!object.sourceId || object.skin) return result;
  const sourceId = object.sourceId, source = project.geometrySourcesById[sourceId];
  if (!source) throw new Error('The anchor geometry source no longer exists.');
  if (source.type === 'cad') {
    source.display.edges.forEach((edge, index) => {
      const base = { objectId, sourceId, elementId: edge.id };
      if (edge.anchors?.start) add({ ...base, kind: 'cad-edge-start' }, `Edge ${index + 1} start vertex`, edge.anchors.start);
      if (edge.anchors?.end) add({ ...base, kind: 'cad-edge-end' }, `Edge ${index + 1} end vertex`, edge.anchors.end);
      if (edge.anchors?.midpoint) add({ ...base, kind: 'cad-edge-midpoint' }, `Edge ${index + 1} midpoint`, edge.anchors.midpoint,
        edge.curve === 'LINE' && edge.anchors.start && edge.anchors.end
          ? new Vector3(...edge.anchors.end).sub(new Vector3(...edge.anchors.start)).toArray() : undefined);
      if (edge.anchors?.center) add({ ...base, kind: 'cad-circle-center' }, `Circle ${index + 1} center`, edge.anchors.center);
    });
    source.display.faces.forEach((face, index) => {
      if (face.frame) add({ objectId, sourceId, kind: 'cad-face-center', elementId: face.id },
        `Face ${index + 1} center / normal`, face.frame.center, undefined, face.frame.normal);
    });
  } else {
    const mesh = evaluateEditingSource(sourceId, project.geometrySourcesById), analysis = analyze(mesh);
    const vertices = new Map(mesh.vertices.map(vertex => [vertex.id, vertex.position]));
    mesh.vertices.forEach((vertex, index) => add({ objectId, sourceId, kind: 'mesh-vertex', elementId: vertex.id },
      `Vertex ${index + 1}`, vertex.position));
    mesh.edges.forEach((edge, index) => {
      const a = new Vector3(...vertices.get(edge.vertexIds[0])!), b = new Vector3(...vertices.get(edge.vertexIds[1])!);
      add({ objectId, sourceId, kind: 'mesh-edge-midpoint', elementId: edge.id }, `Edge ${index + 1} midpoint`,
        a.clone().add(b).multiplyScalar(.5).toArray(), b.clone().sub(a).toArray());
    });
    mesh.faces.forEach((face, index) => {
      const center = face.vertexIds.reduce((sum, id) => sum.add(new Vector3(...vertices.get(id)!)), new Vector3()).divideScalar(face.vertexIds.length);
      add({ objectId, sourceId, kind: 'mesh-face-center', elementId: face.id }, `Face ${index + 1} center / normal`,
        center.toArray(), undefined, analysis.faces[index].normal);
    });
  }
  return result;
}
export function resolveMoveAnchor(project: Project, anchor: MoveAnchor): MoveCandidate {
  const object = objectById(project, anchor.objectId);
  if ('sourceId' in anchor && anchor.sourceId !== object.sourceId) throw new Error('The staged anchor geometry source is stale. Pick it again.');
  const match = listMoveCandidates(project, anchor.objectId).find(candidate =>
    candidate.anchor.kind === anchor.kind &&
    (!('elementId' in anchor) || ('elementId' in candidate.anchor && candidate.anchor.elementId === anchor.elementId)));
  if (!match) throw new Error('The logical anchor is stale, unsupported, or lacks native geometry. Pick a supported point again.');
  return match;
}
export function moveLocalOrientation(project: Project, id: string): Quaternion {
  const object = objectById(project, id);
  return new Quaternion(...decomposePlacement(worldMatrix(project, id), object.kind).rotation);
}
export function precisionMoveSelectionReason(project: Project, objectIds: string[]): string | undefined {
  if (!Array.isArray(objectIds) || !objectIds.length || objectIds.length > 128 || new Set(objectIds).size !== objectIds.length) {
    return 'Select 1-128 distinct objects to move.';
  }
  try {
    for (const id of objectIds) {
      unlockedObjectById(project, id);
      if (!moveObjectVisible(project, id)) return 'Hidden objects cannot be moved by Precision Move.';
    }
  } catch (error) { return error instanceof Error ? error.message : String(error); }
}
export function preparePrecisionMove(project: Project, args: PrecisionMoveArgs): PreparedMove {
  const { objectIds, move } = args;
  const reason = precisionMoveSelectionReason(project, objectIds);
  if (reason) throw new Error(reason);
  const roots = selectedRoots(project, objectIds), affected = movingObjectIds(project, objectIds), active = objectIds.at(-1)!;
  if (args.copy && [...affected].some(id => project.objectsById[id].skin)) throw new Error('Move/Copy does not preview skinned copies. Duplicate the complete rig explicitly before moving it.');
  let delta: Vector3, matrix: Matrix4 | undefined, rotationAngle: number | undefined, start = new Vector3().setFromMatrixPosition(worldMatrix(project, active));
  if (args.copy !== undefined && !['shared', 'independent'].includes(args.copy)) throw new Error('Choose shared or independent copy resources.');
  if (args.axes && (args.axes.length !== 3 || args.axes.some(value => typeof value !== 'boolean') || !args.axes.some(Boolean))) {
    throw new Error('Enable at least one world translation axis.');
  }
  const vectorInSpace = (values: Vec3, space: 'world' | 'local') => {
    if (space !== 'world' && space !== 'local') throw new Error('Move space must be world or local.');
    return finiteVector(values).applyQuaternion(space === 'local' ? moveLocalOrientation(project, active) : new Quaternion());
  };
  if (move.kind === 'align-edge' || move.kind === 'align-face') {
    if (args.axes?.some(enabled => !enabled)) throw new Error('Edge and face alignment require all world axes.');
    const resolvePair = (source: MoveAnchor, target: MoveAnchor) => {
      if (!affected.has(source.objectId)) throw new Error('The source must belong to the moving selection.');
      if (affected.has(target.objectId)) throw new Error('The destination must be stationary, outside the moving selection and its descendants.');
      return { source: resolveMoveAnchor(project, source), target: resolveMoveAnchor(project, target) };
    };
    const pair = resolvePair(move.source, move.target), field = move.kind === 'align-edge' ? 'direction' : 'normal';
    const from = pair.source[field], to = pair.target[field];
    if (!from || !to) throw new Error(move.kind === 'align-edge' ? 'Pick two straight edges.' : 'Pick two planar faces with verified normals.');
    const sourceDirection = unit(finiteVector(from)), targetDirection = unit(finiteVector(to));
    // Edges and planes are unoriented: use the nearest parallel direction, without adding twist.
    if (sourceDirection.dot(targetDirection) < 0) targetDirection.negate();
    const rotation = new Quaternion().setFromUnitVectors(sourceDirection, targetDirection).normalize();
    rotationAngle = rotation.angleTo(new Quaternion());
    const pivot = finiteVector(move.pivot);
    matrix = new Matrix4().makeTranslation(...pivot.toArray()).multiply(new Matrix4().makeRotationFromQuaternion(rotation))
      .multiply(new Matrix4().makeTranslation(...pivot.clone().negate().toArray()));
    start = pivot; delta = new Vector3();
    if (move.points) {
      const points = resolvePair(move.points.source, move.points.target);
      start = new Vector3(...points.source.position);
      const end = new Vector3(...points.target.position), translation = end.clone().sub(start.clone().applyMatrix4(matrix));
      matrix.premultiply(new Matrix4().makeTranslation(...translation.toArray()));
      delta = end.sub(start);
    }
  } else if (move.kind === 'offset') delta = vectorInSpace(move.offset, move.space);
  else if (move.kind === 'point-to-point' || move.kind === 'align' || move.kind === 'point-to-position') {
    if (!affected.has(move.source.objectId)) throw new Error('The source point must belong to the moving selection.');
    if (move.kind !== 'point-to-position' && affected.has(move.target.objectId)) throw new Error('The destination must be stationary, outside the moving selection and its descendants.');
    start = new Vector3(...resolveMoveAnchor(project, move.source).position);
    const end = move.kind === 'point-to-position' ? finiteVector(move.position) : new Vector3(...resolveMoveAnchor(project, move.target).position);
    delta = end.clone().sub(start);
    if (move.kind === 'align' && move.orient) {
      if (args.axes?.some(enabled => !enabled)) throw new Error('Frame orientation requires all translation axes enabled.');
      const frame = (anchor: MoveAnchor) => {
        if (anchor.kind !== 'origin' && anchor.kind !== 'attachment-origin') throw new Error('Full frame alignment requires object or connector attachment origins; points, edges and faces do not define a complete orientation.');
        const rotation = moveLocalOrientation(project, anchor.objectId);
        if (anchor.kind === 'attachment-origin') {
          const connector = objectById(project, anchor.objectId).connector;
          if (!connector) throw new Error('Choose an existing connector attachment frame.');
          rotation.multiply(new Quaternion(...connector.connectionOrigin.rotation));
        }
        return rotation;
      };
      const rotation = frame(move.target).multiply(frame(move.source).invert()).normalize();
      matrix = new Matrix4().makeTranslation(...end.toArray()).multiply(new Matrix4().makeRotationFromQuaternion(rotation))
        .multiply(new Matrix4().makeTranslation(...start.clone().negate().toArray()));
    }
  } else if (move.kind === 'rotate' || move.kind === 'free') {
    finiteVector(move.angles);
    start = finiteVector(move.pivot);
    const orientation = move.space === 'local' ? moveLocalOrientation(project, active) : move.space === 'world' ? new Quaternion() : undefined;
    if (!orientation) throw new Error('Move space must be world or local.');
    matrix = numericDelta('rotate', move.angles, start, orientation);
    delta = move.kind === 'free' ? vectorInSpace(move.offset, move.space) : new Vector3();
    matrix.premultiply(new Matrix4().makeTranslation(...delta.toArray()));
  } else if (move.kind === 'distance') {
    if (!Number.isFinite(move.distance)) throw new Error('Distance must be finite.');
    const direction = move.direction;
    let vector: Vector3;
    if (direction.kind === 'vector') vector = vectorInSpace(direction.vector, direction.space);
    else if (direction.kind === 'two-points') {
      start = new Vector3(...resolveMoveAnchor(project, direction.from).position);
      vector = new Vector3(...resolveMoveAnchor(project, direction.to).position).sub(start);
    } else if (direction.kind === 'edge' || direction.kind === 'face-normal') {
      const anchor = resolveMoveAnchor(project, direction.anchor);
      const values = direction.kind === 'edge' ? anchor.direction : anchor.normal;
      if (!values) throw new Error('Choose a straight edge midpoint or a planar face center for this direction.');
      start = new Vector3(...anchor.position); vector = new Vector3(...values);
    } else throw new Error('Unsupported move direction.');
    delta = unit(vector).multiplyScalar(move.distance);
  } else throw new Error('Unsupported precision move mode.');
  if (args.axes && !matrix) args.axes.forEach((enabled, index) => { if (!enabled) delta.setComponent(index, 0); });
  const identity = new Matrix4().elements;
  if (!delta.toArray().every(Number.isFinite) || !args.copy && ((!matrix && delta.length() < 1e-12) ||
      matrix?.elements.every((value, i) => Math.abs(value - identity[i]) < 1e-12))) {
    throw new Error(rotationAngle !== undefined ? 'Already parallel; no move is needed. Pick points to add positioning.' :
      'Enter a non-zero move (at least 1e-12 m or a non-zero rotation).');
  }
  const placements = matrix ? transformObjectPlacements(project, objectIds, matrix) : roots.map(objectId => {
    const object = objectById(project, objectId);
    const parent = object.parentId ? worldMatrix(project, object.parentId) : null;
    if (parent && (!parent.elements.every(Number.isFinite) || !(parent.determinant() > 0))) {
      throw new Error('The parent frame is not finite and invertible. Correct its scale before moving.');
    }
    const localDelta = parent ? delta.clone().applyMatrix3(new Matrix3().setFromMatrix4(parent.clone().invert())) : delta;
    const transform = { ...cloneDocument(object.transform), position: new Vector3(...object.transform.position).add(localDelta).toArray() };
    const observed = new Vector3(...transform.position).sub(new Vector3(...object.transform.position));
    if (parent) observed.applyMatrix3(new Matrix3().setFromMatrix4(parent));
    if (!observed.toArray().every(Number.isFinite) || !args.copy && observed.length() === 0 ||
      observed.distanceTo(delta) > Math.max(1e-11, delta.length() * 1e-10)) {
      throw new Error('The requested displacement cannot be represented accurately in this parent frame.');
    }
    return { objectId, transform };
  });
  const candidate = args.copy ? cloneDocument(project) : { ...project, objectsById: { ...project.objectsById } };
  placements.forEach(({ objectId, transform }) => {
    if (args.copy) {
      const id = duplicateObject(candidate, objectId); candidate.objectsById[id].transform = transform;
      if (args.copy === 'independent') makeUnique(candidate, id);
    } else candidate.objectsById[objectId] = { ...project.objectsById[objectId], transform };
  });
  protectSkinBindings(project, candidate);
  protectMechanismBindings(project, candidate);
  const issues = validateProject(candidate);
  if (issues.length) throw new Error(`Move would create an invalid project: ${issues.map(issue => issue.message).join('; ')}`);
  return { delta: delta.toArray(), placements, start: start.toArray(), end: start.clone().add(delta).toArray(),
    ...(rotationAngle !== undefined ? { rotation: rotationAngle } : {}) };
}
export function applyPrecisionMove(project: Project, args: PrecisionMoveArgs): PreparedMove {
  const prepared = preparePrecisionMove(project, args);
  const createdIds: string[] = [];
  prepared.placements.forEach(({ objectId, transform }) => {
    const id = args.copy ? duplicateObject(project, objectId) : objectId;
    if (args.copy === 'independent') makeUnique(project, id);
    project.objectsById[id].transform = transform;
    if (args.copy) createdIds.push(id);
  });
  if (createdIds.length) prepared.createdIds = createdIds;
  return prepared;
}

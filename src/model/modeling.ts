import { extrudeFace, moveVertices, validateEditableMesh } from '../topology';
import { evaluateEditingSource } from '../geometry/editing';
import type { MeshChangeMap } from '../topology/types';
import { cloneDocument, newId, owns, unlockedObjectById } from './helpers';
import type { EditableMeshSource, GeometrySource, Project, SceneObject, Vec3 } from './types';
import { sourceDependencies, sourceObjectIds } from './source-usage';
import { SKIN_TOPOLOGY_BLOCKED } from './skinning';
import { carryMorphTargets, scaleMorphTargets, validateMorphTargets } from './morphTargetData';

function meshSource(project: Project, objectId: string): { object: SceneObject; source: GeometrySource } {
  const object = unlockedObjectById(project, objectId);
  if (object.kind !== 'mesh' || object.childIds.length !== 0) throw new Error('Select a leaf mesh to model; module, assembly and connector nodes are not editable geometry.');
  if (!object.sourceId || !owns(project.geometrySourcesById, object.sourceId)) throw new Error('The mesh has no geometry source.');
  const scale = object.transform.scale;
  if (!Array.isArray(scale) || scale.length !== 3 || !scale.every(value => Number.isFinite(value) && value > 0)) throw new Error('Mesh scale must contain three positive finite values.');
  return { object, source: project.geometrySourcesById[object.sourceId] };
}

function scaledSource(source: EditableMeshSource, scale: Vec3): EditableMeshSource {
  if (scale.every(value => value === 1)) return source;
  const baked: EditableMeshSource = {
    ...source,
    ...(source.morphTargets ? { morphTargets: scaleMorphTargets(source.morphTargets, scale) } : {}),
    vertices: source.vertices.map(vertex => ({
      ...vertex, position: vertex.position.map((value, axis) => value * scale[axis]) as Vec3,
    })),
    faces: source.faces.some(face => face.normals) ? source.faces.map(face => !face.normals ? face : {
      ...face,
      normals: face.normals.map(normal => {
        const transformed = normal.map((value, axis) => value / scale[axis]) as Vec3;
        const length = Math.hypot(...transformed);
        return transformed.map(value => value / length) as Vec3;
      }),
    }) : source.faces,
  };
  validateSource(baked);
  return baked;
}

/** Selection and previews never change sources, transforms, or history. */
export function getEditableSource(project: Project, objectId: string, bakeScale = false): { object: SceneObject; source: EditableMeshSource } {
  const { object } = meshSource(project, objectId);
  const source = evaluateEditingSource(object.sourceId!, project.geometrySourcesById);
  return { object, source: bakeScale ? scaledSource(source, object.transform.scale) : source };
}

/** Internal draft gate. Call only after validating that an edit is nontrivial. */
export function requireEditableSource(project: Project, objectId: string, bakeScale = true): { object: SceneObject; source: EditableMeshSource } {
  const { object, source } = meshSource(project, objectId);
  if (object.skin && bakeScale) throw new Error(SKIN_TOPOLOGY_BLOCKED);
  const shared = sourceObjectIds(project, source.id).some(id => id !== objectId) ||
    Object.values(project.geometrySourcesById).some(other => sourceDependencies(other).includes(source.id));
  let editable = getEditableSource(project, objectId, bakeScale).source;
  if (source.type !== 'editableMesh' || shared) {
    editable = { ...cloneDocument(editable), id: newId() };
  }
  validateSource(editable);
  delete object.connectorHousing;
  if (editable !== source) project.geometrySourcesById[editable.id] = editable;
  object.sourceId = editable.id;
  if (bakeScale && object.transform.scale.some(value => value !== 1)) object.transform.scale = [1, 1, 1];
  return { object, source: editable };
}

/** Publish an already validated operation without sharing cache/draft subtrees. */
export function commitEditableSource(project: Project, objectId: string, result: EditableMeshSource, bakeScale = true): void {
  result = carryMorphTargets(getEditableSource(project, objectId, bakeScale).source.morphTargets, result);
  validateSource(result);
  const materialized = requireEditableSource(project, objectId, bakeScale).source;
  project.geometrySourcesById[materialized.id] = { ...cloneDocument(result), id: materialized.id };
}

function validateSource(source: EditableMeshSource): void {
  const issues = [...validateEditableMesh(source), ...validateMorphTargets(source)];
  if (issues.length) throw new Error(issues.join('\n'));
}

/** Draft mutators: call through EditorStore.execute for atomic validation and undo. */
export function convertToEditable(project: Project, objectId: string): string {
  const { source } = meshSource(project, objectId);
  if (source.type !== 'primitive') throw new Error(source.type === 'editableMesh' ? 'This mesh is already editable.' : 'Use Convert result to editable for boolean construction.');
  return requireEditableSource(project, objectId).source.id;
}

export function moveMeshVertices(project: Project, objectId: string, vertexIds: string[], delta: Vec3): MeshChangeMap {
  const { source } = getEditableSource(project, objectId, true);
  const result = moveVertices(source, vertexIds, delta);
  if (delta.every(value => value === 0)) return result.changes;
  commitEditableSource(project, objectId, result.source);
  return result.changes;
}

export function extrudeMeshFace(project: Project, objectId: string, faceId: string, distance: number): MeshChangeMap {
  const { source } = getEditableSource(project, objectId, true);
  const result = extrudeFace(source, faceId, distance);
  commitEditableSource(project, objectId, result.source);
  return result.changes;
}

export function bakeMeshScale(project: Project, objectId: string): void {
  const { object } = meshSource(project, objectId);
  if (object.transform.scale.every(value => value === 1)) return;
  requireEditableSource(project, objectId);
}

export function setMeshFaceMaterial(project: Project, objectId: string, faceId: string, materialId?: string): void {
  setMeshFacesMaterial(project, objectId, [faceId], materialId);
}

export function setMeshFacesMaterial(project: Project, objectId: string, faceIds: readonly string[], materialId?: string): void {
  const { source } = getEditableSource(project, objectId);
  const selected = new Set(faceIds);
  const faces = source.faces.filter(face => selected.has(face.id));
  if (!selected.size || faces.length !== selected.size) throw new Error('The selected face no longer exists.');
  if (materialId !== undefined && !owns(project.materialsById, materialId)) throw new Error(`Material "${materialId}" does not exist.`);
  if (faces.every(face => face.materialId === materialId)) return;
  const updated = { ...source, faces: source.faces.map(face => {
    if (!selected.has(face.id)) return face;
    const next = { ...face };
    if (materialId === undefined) delete next.materialId;
    else next.materialId = materialId;
    return next;
  }) };
  commitEditableSource(project, objectId, updated, false);
}

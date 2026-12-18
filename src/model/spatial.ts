import { Matrix3, Matrix4, Quaternion, Vector3 } from 'three';
import { evaluateEditingSource } from '../geometry/editing';
import { createEditablePrimitive, validateEditableMesh } from '../topology';
import { edgeKey } from '../topology/geometry';
import { duplicateObject, makeUnique } from './commands';
import { cloneDocument, newId, objectById, owns, subtreeIds, unlockedObjectById } from './helpers';
import { sourceGraphIds } from './source-usage';
import { worldMatrix } from './transforms';
import type { ConnectionOrigin, EditableMeshSource, PrimitiveSource, Project, Quat, Vec3 } from './types';
import { validateProject } from './validation';
import { housingIsManaged, housingSignature } from './connectorHousing';
import { closedMechanisms } from './mechanisms';
import { refreshSolidGraph } from '../solid/source';

export type MeshAnchor = { objectId: string; kind: 'vertex' | 'face'; elementId: string };
type Axis = 'x' | 'y' | 'z';
export const SKIN_MIRROR_BLOCKED = 'Mirroring a bound mesh requires reflected skin bind frames. Clear its skin or mirror before binding.';

function checked(project: Project): void {
  const issues = validateProject(project);
  if (issues.length) throw new Error(issues.slice(0, 12).map(issue => `${issue.code}: ${issue.message}`).join('\n'));
}

function checkedMatrix(matrix: Matrix4): Matrix4 {
  const determinant = matrix.determinant();
  if (!matrix.elements.every(Number.isFinite) || !Number.isFinite(determinant) || determinant <= 0) {
    throw new Error('Spatial operations require a finite, positive, invertible world transform.');
  }
  return matrix;
}

/** Face centers are the arithmetic mean of the polygon's stable corner vertices. */
export function resolveMeshAnchor(project: Project, anchor: MeshAnchor): Vec3 {
  if (!anchor || typeof anchor.objectId !== 'string' || typeof anchor.elementId !== 'string' ||
      !['vertex', 'face'].includes(anchor.kind)) throw new Error('Select a stable mesh vertex or face anchor.');
  const object = objectById(project, anchor.objectId);
  if (object.kind !== 'mesh' || object.childIds.length || !object.sourceId || !owns(project.geometrySourcesById, object.sourceId)) {
    throw new Error('An anchor must belong to a leaf mesh with evaluated geometry.');
  }
  const seen = new Set<string>();
  let cursor: typeof object | undefined = object;
  while (cursor) {
    if (seen.has(cursor.id)) throw new Error('Hierarchy contains a cycle.');
    seen.add(cursor.id);
    if (!cursor.visible) throw new Error('Hidden meshes or ancestors cannot supply spatial anchors.');
    const { position, rotation, scale } = cursor.transform;
    const tuple = (values: number[], size: number) => Array.isArray(values) && values.length === size && values.every(Number.isFinite);
    if (!tuple(position, 3) || !tuple(rotation, 4) || Math.abs(Math.hypot(...rotation) - 1) > 1e-6 ||
        !tuple(scale, 3) || scale.some(value => value <= 0) ||
        (cursor.kind !== 'mesh' && scale.some(value => Math.abs(value - scale[0]) > scale[0] * 1e-8))) {
      throw new Error('Spatial anchors require finite normalized transforms and positive supported scales.');
    }
    cursor = cursor.parentId === null ? undefined : objectById(project, cursor.parentId);
  }
  const source = evaluateEditingSource(object.sourceId, project.geometrySourcesById);
  const issues = validateEditableMesh(source);
  if (issues.length) throw new Error(issues.join('\n'));
  const vertices = new Map(source.vertices.map(vertex => [vertex.id, vertex.position]));
  const ids = anchor.kind === 'vertex' ? [anchor.elementId] : source.faces.find(face => face.id === anchor.elementId)?.vertexIds;
  if (!ids?.length || ids.some(id => !vertices.has(id))) throw new Error('The selected anchor is stale; its vertex or face no longer exists.');
  const position = new Vector3();
  for (const id of ids) position.add(new Vector3(...vertices.get(id)!));
  position.divideScalar(ids.length).applyMatrix4(checkedMatrix(worldMatrix(project, object.id)));
  if (!position.toArray().every(Number.isFinite)) throw new Error('Anchor world position is outside the finite range.');
  return position.toArray();
}

/** Translation only, constrained in WORLD axes; source/material/topology maps are untouched. */
export function snapObjectToAnchor(
  project: Project, source: MeshAnchor, target: MeshAnchor, axes: [boolean, boolean, boolean] = [true, true, true],
): void {
  if (!Array.isArray(axes) || axes.length !== 3 || [0, 1, 2].some(i => typeof axes[i] !== 'boolean') || !axes.some(Boolean)) {
    throw new Error('Snap axes must contain three booleans with at least one enabled world axis.');
  }
  if (!source || !target || source.objectId === target.objectId) throw new Error('Source and target anchors must belong to different meshes.');
  const object = unlockedObjectById(project, source.objectId);
  const from = new Vector3(...resolveMeshAnchor(project, source)), to = new Vector3(...resolveMeshAnchor(project, target));
  const delta = to.sub(from);
  axes.forEach((enabled, axis) => { if (!enabled) delta.setComponent(axis, 0); });
  const parent = object.parentId === null ? new Matrix4() : checkedMatrix(worldMatrix(project, object.parentId));
  const inverse = parent.clone().invert();
  if (!inverse.elements.every(Number.isFinite)) throw new Error('Source parent inverse is outside the finite range.');
  delta.applyMatrix3(new Matrix3().setFromMatrix4(inverse));
  const position = new Vector3(...object.transform.position).add(delta).toArray();
  const candidate: Project = {
    ...project,
    objectsById: { ...project.objectsById, [object.id]: { ...object, transform: { ...object.transform, position } } },
  };
  checked(candidate);
  resolveMeshAnchor(candidate, source);
  object.transform.position = position;
}

function reflected(position: Vec3, axis: number): Vec3 {
  return position.map((value, i) => i === axis ? -value : value) as Vec3;
}

function reflectedRotation(rotation: Quat, left: Matrix4, right: Matrix4): Quat {
  const matrix = left.clone().multiply(new Matrix4().makeRotationFromQuaternion(new Quaternion(...rotation))).multiply(right);
  return new Quaternion().setFromRotationMatrix(matrix).normalize().toArray();
}

function reflectMesh(source: EditableMeshSource, axis: number): void {
  source.vertices.forEach(vertex => { vertex.position = reflected(vertex.position, axis); });
  source.faces.forEach(face => {
    face.vertexIds.reverse();
    face.uvs?.reverse();
    if (face.normals) face.normals = face.normals.reverse().map(normal => reflected(normal, axis));
  });
  const issues = validateEditableMesh(source);
  if (issues.length) throw new Error(issues.join('\n'));
}

/** Odd-sided cylinders lack Z reflection symmetry. Preserve their exact polygon, not a round approximation. */
function editableCylinder(source: PrimitiveSource): EditableMeshSource {
  const count = source.segments ?? 12, [width, height, depth] = source.dimensions;
  const vertices = [0, 1].flatMap(layer => Array.from({ length: count }, (_, i) => ({
    id: newId(),
    position: [Math.sin(i * 2 * Math.PI / count) * width / 2, (layer - 0.5) * height,
      Math.cos(i * 2 * Math.PI / count) * depth / 2] as Vec3,
  })));
  const cap = (layer: number) => {
    const loop = Array.from({ length: count }, (_, i) => i + layer * count);
    if (layer === 0) loop.reverse();
    return {
      id: newId(), vertexIds: loop.map(i => vertices[i].id),
      uvs: loop.map(i => [vertices[i].position[0] / width + 0.5, vertices[i].position[2] / depth + 0.5] as [number, number]),
    };
  };
  const faces = [cap(0), cap(1), ...Array.from({ length: count }, (_, i) => ({
    id: newId(), vertexIds: [i, (i + 1) % count, (i + 1) % count + count, i + count].map(j => vertices[j].id),
    uvs: [[i / count, 0], [(i + 1) / count, 0], [(i + 1) / count, 1], [i / count, 1]] as [number, number][],
  }))];
  const edges = new Map<string, EditableMeshSource['edges'][number]>();
  for (const face of faces) face.vertexIds.forEach((a, i) => {
    const b = face.vertexIds[(i + 1) % face.vertexIds.length], key = edgeKey(a, b);
    // Cap rims stay hard; vertical edges share the cylindrical side normals.
    if (!edges.has(key)) edges.set(key, { id: newId(), vertexIds: [a, b], hard: face === faces[0] || face === faces[1] });
  });
  return { id: source.id, type: 'editableMesh', vertices, faces, edges: [...edges.values()] };
}

/**
 * Mirror in the selected root's PARENT frame, retaining positive scales.
 * Symmetric primitives keep their native UV parameterization (textures are not
 * guaranteed to mirror). Profiles regenerate native UVs on the reflected outline.
 * Z-facing planes and odd-sided Z-mirrored cylinders become bounded editable
 * polygons with generated local UVs. Editable UVs follow their original corners.
 * Box boolean graphs remain parametric and reevaluate source-local metre UVs.
 * Immutable image assets remain shared; sources/materials and semantic IDs do not.
 */
export function mirrorObjectCopy(project: Project, objectId: string, axis: Axis, offset = 0): string {
  if (!['x', 'y', 'z'].includes(axis) || !Number.isFinite(offset)) throw new Error('Mirror requires an x/y/z axis and a finite plane offset.');
  checked(project);
  const originals = subtreeIds(project, objectId), originalSet = new Set(originals);
  if (originals.some(id => project.objectsById[id].joint)) {
    throw new Error('Mirroring a jointed subtree requires reflected joint axes and motion. Mirror unrigged parts before adding joints.');
  }
  if (originals.some(id => project.objectsById[id].skin)) throw new Error(SKIN_MIRROR_BLOCKED);
  if (closedMechanisms(project, originalSet).length) throw new Error('Mirroring a mechanism requires reflected constraint and anchor calibration. Explicitly detach the mechanism before mirroring.');
  for (const id of originals) {
    const object = unlockedObjectById(project, id);
    checkedMatrix(worldMatrix(project, id));
    for (const point of object.connector?.connectionPoints ?? []) {
      if (point.physicalObjectId && !originalSet.has(point.physicalObjectId)) {
        throw new Error('Mirror the complete component containing every referenced physical point mesh.');
      }
    }
  }
  const candidate = cloneDocument(project), rootId = duplicateObject(candidate, objectId);
  makeUnique(candidate, rootId);
  const managed = new Set(subtreeIds(candidate, rootId).filter(id => housingIsManaged(candidate, candidate.objectsById[id])));
  const index = ['x', 'y', 'z'].indexOf(axis), signs: Vec3 = [1, 1, 1];
  signs[index] = -1;
  const reflection = new Matrix4().makeScale(...signs), frameHandedness = new Matrix4().makeScale(-1, 1, 1);
  const sources = new Set<string>();
  for (const id of subtreeIds(candidate, rootId)) {
    const object = candidate.objectsById[id], transform = object.transform;
    transform.position = reflected(transform.position, index);
    if (id === rootId) transform.position[index] += 2 * offset;
    transform.rotation = reflectedRotation(transform.rotation, reflection, reflection);
    if (object.connector) {
      const reflectOrigin = (origin: ConnectionOrigin) => {
        origin.position = reflected(origin.position, index);
        // Hierarchy products telescope to S*T*S. Origins must instead use S*R*H:
        // H flips only local X, retaining reflected local +Y/up and +Z/outward.
        origin.rotation = reflectedRotation(origin.rotation, reflection, frameHandedness);
      };
      reflectOrigin(object.connector.connectionOrigin);
      object.connector.connectionPoints.forEach(reflectOrigin);
      if (object.pointGrid) {
        if (index === 2) object.pointGrid.positionZ *= -1;
        else {
          const signs = object.pointGrid.axisSigns ?? [1, 1];
          signs[index] *= -1;
          object.pointGrid.axisSigns = signs;
        }
      }
    }
    if (object.sourceId) sourceGraphIds(candidate, object.sourceId).forEach(sourceId => sources.add(sourceId));
  }
  for (const id of sources) {
    let source = candidate.geometrySourcesById[id];
    if (source.type === 'boolean') {
      // The supported solid engine requires identity cutter rotations; conjugation
      // leaves those and positive diagonal scales unchanged.
      source.cutterTransform.position = reflected(source.cutterTransform.position, index);
    } else if (source.type === 'solidBoolean') {
      source.tools.forEach(tool => { tool.matrix = reflection.clone().multiply(new Matrix4().fromArray(tool.matrix)).multiply(reflection).elements; });
      reflectMesh(source.evaluated, index);
    } else {
      if (source.type === 'primitive') {
        if (source.primitive === 'plane' && axis === 'z' ||
          (source.primitive === 'sphere' || source.primitive === 'torus') && axis === 'x' &&
          (source.segments ?? (source.primitive === 'sphere' ? 16 : 24)) % 2 !== 0) {
          source = { ...createEditablePrimitive(source), id };
        } else if (source.primitive === 'cylinder' && axis === 'z' && (source.segments ?? 12) % 2 !== 0) {
          source = editableCylinder(source);
        } else if (source.primitive === 'cone' && axis === 'z' && (source.segments ?? 24) % 2 !== 0) {
          source = { ...createEditablePrimitive(source), id };
        } else if (source.primitive === 'cone' && axis === 'y') {
          // Upside down: the bottom and top diameters trade places.
          const [bottom, height, top] = source.dimensions;
          source = { ...source, dimensions: [top, height, bottom] };
        } else if (source.primitive === 'profile' && axis !== 'z') {
          source.profile = source.profile!.map(point => point.map((value, i) => i === index ? -value : value) as [number, number]).reverse();
        }
      }
      if (source.type === 'editableMesh') reflectMesh(source, index);
      candidate.geometrySourcesById[id] = source;
    }
  }
  refreshSolidGraph(candidate.geometrySourcesById);
  for (const id of managed) {
    const object = candidate.objectsById[id];
    if (index === 2) object.connectorHousing!.frontSign = object.connectorHousing!.frontSign === 1 ? -1 : 1;
    object.connectorHousing!.shapeSignature = housingSignature(candidate.geometrySourcesById[object.sourceId!]);
  }
  candidate.objectsById[rootId].name = `${project.objectsById[objectId].name} mirrored ${axis.toUpperCase()}`;
  checked(candidate);
  for (const id of subtreeIds(candidate, rootId)) checkedMatrix(worldMatrix(candidate, id));
  // Publish only after all geometry, references, limits and transforms succeeded.
  project.rootObjectIds = candidate.rootObjectIds;
  project.objectsById = candidate.objectsById;
  project.geometrySourcesById = candidate.geometrySourcesById;
  project.materialsById = candidate.materialsById;
  return rootId;
}

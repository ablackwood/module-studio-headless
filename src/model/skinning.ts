import { Matrix4, Vector3 } from 'three';
import { analyze } from '../topology/validation';
import { collectSkeletonBoneIds, restWorldMatrix } from './bones';
import { objectById, unlockedObjectById } from './helpers';
import { computeMultiBoneAutoWeights, normalizeSkinInfluences } from './skinWeights';
import { worldMatrix } from './transforms';
import type { EditableMeshSource, Project, SceneObject, SkinBinding, SkinVertex } from './types';

export const MAX_SKIN_JOINTS = 32;
export const MAX_SKIN_INFLUENCES = 4;
export const SKIN_TOPOLOGY_BLOCKED = 'Bound mesh vertices and topology are read-only. Clear its skin before modeling.';
export const SKIN_FRAME_BLOCKED = 'A bound mesh or its nested joint frames cannot move independently. Clear the skin, edit the rig, then bind again.';

function boundFrames(project: Project, mesh: SceneObject): SceneObject[] {
  if (mesh.skin?.skeletonRootId) return [mesh];
  const frames: SceneObject[] = [];
  const first = mesh.skin!.jointIds[0];
  let current = mesh;
  while (current.id !== first) {
    frames.push(current);
    if (!current.parentId) throw new Error(`Skin joint "${first}" is not an ancestor of "${mesh.name}".`);
    current = objectById(project, current.parentId);
  }
  return frames;
}

export function skinFrameBlocker(project: Project, objectId: string): string | null {
  return Object.values(project.objectsById).some(mesh => mesh.skin &&
    boundFrames(project, mesh).some(frame => frame.id === objectId)) ? SKIN_FRAME_BLOCKED : null;
}

function validInverseBindMatrix(matrix: unknown): boolean {
  if (!Array.isArray(matrix) || matrix.length !== 16 ||
    !matrix.every(value => typeof value === 'number' && Number.isFinite(value))) return false;
  const packed = Float32Array.from(matrix);
  const determinant = new Matrix4().fromArray(packed).determinant();
  return packed.every(Number.isFinite) && Number.isFinite(determinant) && determinant > 1e-20;
}

export function editableSkinMesh(project: Project, id: string): { object: SceneObject; source: EditableMeshSource } {
  const object = unlockedObjectById(project, id);
  const source = object.sourceId ? project.geometrySourcesById[object.sourceId] : undefined;
  if (object.kind !== 'mesh' || object.childIds.length || source?.type !== 'editableMesh') {
    throw new Error('Skin binding requires a leaf editable mesh. Convert the source to editable before binding.');
  }
  analyze(source);
  return { object, source };
}

export function ancestorJoints(project: Project, meshId: string): string[] {
  const joints: string[] = [], seen = new Set<string>();
  let id = objectById(project, meshId).parentId;
  while (id !== null) {
    if (seen.has(id)) throw new Error('Skin binding requires an acyclic hierarchy.');
    seen.add(id);
    const object = objectById(project, id);
    if (object.kind === 'joint') joints.unshift(id);
    id = object.parentId;
  }
  return joints;
}

function captureBindMatrices(project: Project, meshId: string, jointIds: string[], useRestOnly = false): number[][] {
  const evalMatrix = useRestOnly ? restWorldMatrix : worldMatrix;
  const meshWorld = evalMatrix(project, meshId);
  return jointIds.map(id => {
    const matrix = evalMatrix(project, id).invert().multiply(meshWorld).toArray();
    if (!validInverseBindMatrix(matrix)) throw new Error(`Skin inverse bind matrix for joint "${id}" is not finite and invertible as glTF Float32 data.`);
    return matrix;
  });
}

/** Assign the two joints of the closest pivot-to-pivot segment; no weights are guessed for coincident pivots. */
function automaticWeights(project: Project, meshId: string, source: EditableMeshSource, jointIds: string[]): SkinVertex[] {
  const origins = jointIds.map(id => new Vector3().setFromMatrixPosition(worldMatrix(project, id)));
  const segments = origins.slice(1).map((end, index) => {
    const delta = end.clone().sub(origins[index]), lengthSq = delta.lengthSq();
    if (lengthSq < 1e-12) throw new Error('Automatic skin weights need distinct joint pivots. Move the pivots apart before binding.');
    return { start: origins[index], delta, lengthSq };
  });
  const meshWorld = worldMatrix(project, meshId);
  return source.vertices.map(vertex => {
    const point = new Vector3(...vertex.position).applyMatrix4(meshWorld);
    let segment = 0, fraction = 0, distance = Infinity;
    for (const [index, candidate] of segments.entries()) {
      const t = Math.max(0, Math.min(1, point.clone().sub(candidate.start).dot(candidate.delta) / candidate.lengthSq));
      const squared = point.distanceToSquared(candidate.start.clone().addScaledVector(candidate.delta, t));
      if (squared < distance) { distance = squared; segment = index; fraction = t; }
    }
    return { vertexId: vertex.id,
      joints: [segment, segments.length ? segment + 1 : 0, 0, 0],
      weights: [segments.length ? 1 - fraction : 1, segments.length ? fraction : 0, 0, 0] };
  });
}

/** Draft commands: a bind captures the current pose, rather than following later rest-pose edits. */
export function bindSkin(project: Project, meshId: string, jointIds: string[]): void {
  const { object, source } = editableSkinMesh(project, meshId);
  if (object.skin) throw new Error('This mesh is already bound. Use Rebind to capture another pose, or Clear skin first.');
  const available = ancestorJoints(project, meshId);
  if (!Array.isArray(jointIds) || !jointIds.length || jointIds.length > MAX_SKIN_JOINTS ||
    new Set(jointIds).size !== jointIds.length ||
    jointIds.some((id, index) => available.indexOf(id) < 0 ||
      (index > 0 && available.indexOf(id) <= available.indexOf(jointIds[index - 1])))) {
    throw new Error(`Select 1–${MAX_SKIN_JOINTS} distinct ancestor joints in root-to-leaf order.`);
  }
  object.skin = {
    jointIds: [...jointIds],
    inverseBindMatrices: captureBindMatrices(project, meshId, jointIds),
    vertices: automaticWeights(project, meshId, source, jointIds),
  };
}

/** Bind a sibling character mesh to a branching bone hierarchy rooted at skeletonRootId. */
export function bindCharacterSkin(project: Project, meshId: string, skeletonRootId: string): void {
  const { object, source } = editableSkinMesh(project, meshId);
  if (object.skin) throw new Error('This mesh is already bound. Use Rebind to capture another pose, or Clear skin first.');
  const rootBone = objectById(project, skeletonRootId);
  if (rootBone.kind !== 'bone' || (rootBone.parentId !== null && objectById(project, rootBone.parentId).kind === 'bone')) {
    throw new Error('Select the root bone of a character skeleton to bind.');
  }
  const meshAncestors = new Set<string>();
  let cursor = object.parentId;
  while (cursor !== null) {
    const ancestor = objectById(project, cursor);
    if (ancestor.kind === 'bone') {
      throw new Error('Skinned character mesh must not be a child of any bone; place it alongside the skeleton under the character container.');
    }
    meshAncestors.add(cursor);
    cursor = ancestor.parentId;
  }
  if (!rootBone.parentId || !meshAncestors.has(rootBone.parentId)) {
    throw new Error('Mesh and skeleton root bone must belong to the same character module or assembly.');
  }
  const boneIds = collectSkeletonBoneIds(project, skeletonRootId);
  object.skin = {
    skeletonRootId,
    jointIds: boneIds,
    inverseBindMatrices: captureBindMatrices(project, meshId, boneIds, true),
    vertices: computeMultiBoneAutoWeights(project, meshId, source, boneIds),
  };
}

export function rebindSkin(project: Project, meshId: string): void {
  const { object } = editableSkinMesh(project, meshId);
  if (!object.skin) throw new Error('Bind this mesh before rebinding it.');
  if (object.skin.skeletonRootId) {
    const oldIds = object.skin.jointIds;
    const nextIds = collectSkeletonBoneIds(project, object.skin.skeletonRootId);
    const oldIdToNextIndex = new Map<string, number>();
    oldIds.forEach((id, oldIdx) => {
      const nextIdx = nextIds.indexOf(id);
      if (nextIdx >= 0) oldIdToNextIndex.set(String(oldIdx), nextIdx);
    });
    object.skin.jointIds = nextIds;
    object.skin.inverseBindMatrices = captureBindMatrices(project, meshId, nextIds, true);
    object.skin.vertices = object.skin.vertices.map(v => {
      const remapped: { jointIndex: number; weight: number }[] = [];
      for (let slot = 0; slot < 4; slot++) {
        if (v.weights[slot] <= 0) continue;
        const mapped = oldIdToNextIndex.get(String(v.joints[slot]));
        if (mapped !== undefined) remapped.push({ jointIndex: mapped, weight: v.weights[slot] });
      }
      if (!remapped.length) remapped.push({ jointIndex: 0, weight: 1 });
      return { vertexId: v.vertexId, ...normalizeSkinInfluences(remapped, 4) };
    });
    return;
  }
  object.skin.inverseBindMatrices = captureBindMatrices(project, meshId, object.skin.jointIds);
}

export function setSkinVertexWeights(project: Project, meshId: string, vertexId: string,
  influences: { jointId: string; weight: number }[]): void {
  const { object } = editableSkinMesh(project, meshId), skin = object.skin;
  if (!skin) throw new Error('Bind this mesh before assigning weights.');
  const vertex = skin.vertices.find(item => item.vertexId === vertexId);
  if (!vertex) throw new Error(`The skin has no canonical vertex "${vertexId}".`);
  if (!Array.isArray(influences) || influences.length < 1 || influences.length > MAX_SKIN_INFLUENCES ||
    new Set(influences.map(item => item?.jointId)).size !== influences.length ||
    influences.some(item => !item || !skin.jointIds.includes(item.jointId) ||
      typeof item.weight !== 'number' || !Number.isFinite(item.weight) || item.weight <= 0 || item.weight > 1) ||
    Math.abs(influences.reduce((sum, item) => sum + item.weight, 0) - 1) > 1e-6) {
    throw new Error('Supply 1–4 distinct bound joints with positive finite weights totaling one.');
  }
  vertex.joints = [0, 0, 0, 0];
  vertex.weights = [0, 0, 0, 0];
  influences.forEach(({ jointId, weight }, index) => {
    vertex.joints[index] = skin.jointIds.indexOf(jointId);
    vertex.weights[index] = weight;
  });
}

export function clearSkin(project: Project, meshId: string): void {
  const { object } = editableSkinMesh(project, meshId);
  if (!object.skin) throw new Error('The selected mesh has no skin binding.');
  delete object.skin;
}

/** Shape and local bind frames are immutable while bound; UVs, normals, materials, tint regions and poses may change. */
export function protectSkinBindings(previous: Project, next: Project): void {
  for (const object of Object.values(previous.objectsById)) {
    if (!object.skin || !next.objectsById[object.id]?.skin) continue;
    const nextObject = next.objectsById[object.id];
    if (object.skin.skeletonRootId) {
      if (object.skin.skeletonRootId !== nextObject.skin!.skeletonRootId) {
        throw new Error('Changing a bound skeleton root requires clearing its skin and binding to the new skeleton.');
      }
    } else if (JSON.stringify(object.skin.jointIds) !== JSON.stringify(nextObject.skin!.jointIds)) {
      throw new Error('Changing a bound skeleton requires clearing its skin and binding to the new joints.');
    }
    const before = previous.geometrySourcesById[object.sourceId!], after = next.geometrySourcesById[nextObject.sourceId!];
    const geometry = (source: typeof before, remapped: boolean) => {
      if (source?.type !== 'editableMesh') return null;
      if (!remapped) return JSON.stringify([source.vertices, source.faces.map(face => [face.id, face.vertexIds]),
        source.edges.map(edge => [edge.id, edge.vertexIds])]);
      const ids = new Map(source.vertices.map((vertex, i) => [vertex.id, i]));
      return JSON.stringify([source.vertices.map(vertex => vertex.position),
        source.faces.map(face => face.vertexIds.map(id => ids.get(id))),
        source.edges.map(edge => edge.vertexIds.map(id => ids.get(id)))]);
    };
    const remapped = object.sourceId !== nextObject.sourceId;
    if (geometry(before, remapped) !== geometry(after, remapped)) {
      throw new Error(SKIN_TOPOLOGY_BLOCKED);
    }
    for (const current of boundFrames(previous, object)) {
      const updated: SceneObject | undefined = next.objectsById[current.id];
      if (!updated || current.parentId !== updated.parentId ||
        JSON.stringify(current.transform) !== JSON.stringify(updated.transform) ||
        (current.joint && updated.joint &&
          (current.joint.motion !== updated.joint.motion || JSON.stringify(current.joint.axis) !== JSON.stringify(updated.joint.axis)))) {
        throw new Error(SKIN_FRAME_BLOCKED);
      }
    }
  }
}

/** Runtime validation for untrusted native files and direct document edits. */
export function skinIssues(
  value: unknown,
  mesh: SceneObject,
  source: unknown,
  ancestorIds: string[],
  objectsById?: Record<string, unknown>,
): string[] {
  const issues: string[] = [];
  if (!value || typeof value !== 'object' || Array.isArray(value)) return ['Skin binding must be an object.'];
  const skin = value as Partial<SkinBinding>;
  if (mesh.kind !== 'mesh' || !source || typeof source !== 'object' || (source as EditableMeshSource).type !== 'editableMesh') {
    return ['Skin binding requires a leaf editable mesh.'];
  }
  const vertices = (source as EditableMeshSource).vertices;
  if (skin.skeletonRootId !== undefined) {
    if (typeof skin.skeletonRootId !== 'string' || !skin.skeletonRootId.trim()) {
      issues.push('Skin skeletonRootId must be a non-empty string.');
    } else if (objectsById) {
      const rootBone = objectsById[skin.skeletonRootId] as SceneObject | undefined;
      if (!rootBone || rootBone.kind !== 'bone') {
        issues.push(`Skin skeletonRootId "${skin.skeletonRootId}" must reference a bone.`);
      } else {
        let cursor = mesh.parentId;
        const visited = new Set<string>();
        while (typeof cursor === 'string' && objectsById[cursor] && !visited.has(cursor)) {
          visited.add(cursor);
          const anc = objectsById[cursor] as SceneObject;
          if (anc.kind === 'bone') {
            issues.push('Skinned character mesh must not be a child of any bone.');
            break;
          }
          cursor = anc.parentId;
        }
        const expectedBones: string[] = [];
        const seen = new Set<string>();
        const walk = (id: string) => {
          if (seen.has(id)) return;
          seen.add(id);
          const node = objectsById[id] as SceneObject | undefined;
          if (!node || node.kind !== 'bone') return;
          expectedBones.push(id);
          if (Array.isArray(node.childIds)) for (const c of node.childIds) walk(c);
        };
        walk(skin.skeletonRootId);
        if (!Array.isArray(skin.jointIds) || skin.jointIds.length !== expectedBones.length ||
          skin.jointIds.some((id, idx) => id !== expectedBones[idx])) {
          issues.push('Character skin jointIds must match the skeleton bone hierarchy in pre-order.');
        }
      }
    }
  } else if (!Array.isArray(skin.jointIds) || skin.jointIds.length < 1 || skin.jointIds.length > MAX_SKIN_JOINTS ||
    skin.jointIds.some((id, i) => typeof id !== 'string' || !ancestorIds.includes(id) ||
      (i > 0 && ancestorIds.indexOf(id) <= ancestorIds.indexOf(skin.jointIds![i - 1])))) {
    issues.push(`Skin requires 1–${MAX_SKIN_JOINTS} ancestor joints in root-to-leaf order.`);
  }
  const count = Array.isArray(skin.jointIds) ? skin.jointIds.length : 0;
  if (!Array.isArray(skin.inverseBindMatrices) || skin.inverseBindMatrices.length !== count ||
    skin.inverseBindMatrices.some(matrix => !validInverseBindMatrix(matrix))) {
    issues.push('Skin inverse bind matrices must be finite, invertible glTF Float32 4x4 matrices for every joint.');
  }
  if (!Array.isArray(vertices) || !Array.isArray(skin.vertices) || skin.vertices.length !== vertices.length) {
    issues.push('Skin must specify exactly one weight record per canonical vertex.');
  } else for (const [index, item] of skin.vertices.entries()) {
    const sum = Array.isArray(item?.weights) ? item.weights.reduce((acc: number, w: number) => acc + w, 0) : NaN;
    const hasNonZeroUnusedJoint = !!skin.skeletonRootId && Array.isArray(item?.weights) && Array.isArray(item?.joints) &&
      item.weights.some((w: number, slot: number) => w === 0 && item.joints[slot] !== 0);
    if (!item || typeof item !== 'object' || item.vertexId !== vertices[index]?.id ||
      !Array.isArray(item.joints) || item.joints.length !== 4 ||
      !Array.isArray(item.weights) || item.weights.length !== 4 ||
      item.joints.some(j => !Number.isInteger(j) || j < 0 || j >= count) ||
      item.weights.some(w => typeof w !== 'number' || !Number.isFinite(w) || w < 0 || w > 1) ||
      Math.abs(sum - 1) > (skin.skeletonRootId ? 1e-4 : 1e-6) ||
      hasNonZeroUnusedJoint ||
      item.joints.some((j: number, i: number) => item.weights[i] > 0 && item.joints.some((other: number, k: number) => k < i && other === j && item.weights[k] > 0))) {
      issues.push(`Skin weights for canonical vertex ${vertices[index]?.id ?? index} must have 1–4 distinct valid influences totaling one (unused slots 0).`);
      break;
    }
  }
  return issues;
}

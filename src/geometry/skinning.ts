import {
  Bone,
  BufferGeometry,
  Float32BufferAttribute,
  Matrix4,
  Skeleton,
  Uint8BufferAttribute,
  Uint16BufferAttribute,
  Vector3,
} from 'three';
import type { SkinBinding, SkinVertex, Vec3 } from '../model/types';

/** Transfer canonical weights to every duplicated render corner before export reindexes the buffer. */
export function attachSkinAttributes(geometry: BufferGeometry, skin: SkinBinding): void {
  const ids: unknown = geometry.userData.topology?.renderVertexIds;
  const position = geometry.getAttribute('position');
  if (!Array.isArray(ids) || ids.length !== position?.count || !ids.every(id => typeof id === 'string')) {
    throw new Error('Skinned geometry needs a canonical vertex map. Convert to an editable mesh before binding.');
  }
  const weightsById = new Map(skin.vertices.map(vertex => [vertex.vertexId, vertex]));
  const joints: number[] = [], weights: number[] = [];
  for (const id of ids as string[]) {
    const vertex = weightsById.get(id);
    if (!vertex) throw new Error(`Missing skin weights for render vertex "${id}".`);
    joints.push(...vertex.joints);
    weights.push(...vertex.weights);
  }
  geometry.setAttribute(
    'skinIndex',
    skin.jointIds.length <= 256 ? new Uint8BufferAttribute(joints, 4) : new Uint16BufferAttribute(joints, 4),
  );
  geometry.setAttribute('skinWeight', new Float32BufferAttribute(weights, 4));
}

export function createSkinSkeleton(skin: SkinBinding, bones: ReadonlyMap<string, Bone>): Skeleton {
  const joints = skin.jointIds.map(id => {
    const bone = bones.get(id);
    if (!bone) throw new Error(`Skin joint "${id}" is missing from this scene.`);
    return bone;
  });
  return new Skeleton(joints, skin.inverseBindMatrices.map(matrix => new Matrix4().fromArray(matrix)));
}

/** Exact linear blend skinning for position and upper-3x3 normal transformation. */
export function evaluateSkinnedVertex(
  restPosition: Vec3,
  restNormal: Vec3,
  skinVertex: SkinVertex,
  boneWorlds: readonly Matrix4[],
  inverseBinds: readonly Matrix4[],
): { position: Vec3; normal: Vec3 } {
  const pos = new Vector3(), norm = new Vector3();
  const skinMat = new Matrix4(), tmpPos = new Vector3(), tmpNorm = new Vector3();
  for (let i = 0; i < 4; i++) {
    const w = skinVertex.weights[i];
    if (w <= 0) continue;
    const b = skinVertex.joints[i];
    skinMat.multiplyMatrices(boneWorlds[b], inverseBinds[b]);
    pos.addScaledVector(tmpPos.set(...restPosition).applyMatrix4(skinMat), w);
    const e = skinMat.elements;
    tmpNorm.set(
      e[0] * restNormal[0] + e[4] * restNormal[1] + e[8] * restNormal[2],
      e[1] * restNormal[0] + e[5] * restNormal[1] + e[9] * restNormal[2],
      e[2] * restNormal[0] + e[6] * restNormal[1] + e[10] * restNormal[2],
    );
    norm.addScaledVector(tmpNorm, w);
  }
  if (norm.lengthSq() > 1e-20) norm.normalize();
  return { position: pos.toArray(), normal: norm.toArray() };
}

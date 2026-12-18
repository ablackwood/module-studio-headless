import { Matrix4, Vector3 } from 'three';
import { restWorldMatrix } from './bones';
import { objectById, unlockedObjectById } from './helpers';
import { worldMatrix } from './transforms';
import type { EditableMeshSource, Project, SkinVertex, Vec3 } from './types';

export function normalizeSkinInfluences(
  influences: readonly { jointIndex: number; weight: number }[],
  maxInfluences: 1 | 2 | 3 | 4 = 4,
): { joints: [number, number, number, number]; weights: [number, number, number, number] } {
  if (!Number.isInteger(maxInfluences) || maxInfluences < 1 || maxInfluences > 4) {
    throw new Error('Influence limit must be an integer from 1 to 4.');
  }
  const merged = new Map<number, number>();
  for (const { jointIndex, weight } of influences) {
    if (!Number.isInteger(jointIndex) || jointIndex < 0) throw new Error('Joint index must be a non-negative integer.');
    if (typeof weight !== 'number' || !Number.isFinite(weight) || weight < 0) {
      throw new Error('Skin weights must be finite and non-negative.');
    }
    if (weight > 0) merged.set(jointIndex, (merged.get(jointIndex) ?? 0) + weight);
  }
  const top = [...merged.entries()]
    .sort((a, b) => b[1] - a[1] || a[0] - b[0])
    .slice(0, maxInfluences);
  const sum = top.reduce((acc, [, w]) => acc + w, 0);
  if (!(sum > 0) || !Number.isFinite(sum)) {
    throw new Error('Every bound vertex requires at least one positive influence.');
  }
  const joints: [number, number, number, number] = [0, 0, 0, 0];
  const weights: [number, number, number, number] = [0, 0, 0, 0];
  let running = 0;
  top.forEach(([jointIndex, raw], slot) => {
    joints[slot] = jointIndex;
    const w = slot === top.length - 1 ? Math.max(0, 1 - running) : raw / sum;
    weights[slot] = w;
    running += w;
  });
  return { joints, weights };
}

/** Distance-to-bone-segment inverse-power falloff across non-attachment bones, capped to nearest 4 and normalized. */
export function computeMultiBoneAutoWeights(
  project: Project,
  meshId: string,
  source: EditableMeshSource,
  boneIds: readonly string[],
  falloff = 4,
): SkinVertex[] {
  if (!Number.isFinite(falloff) || falloff <= 0 || falloff > 16) {
    throw new Error('Auto-weight falloff must be finite and between 0 and 16.');
  }
  const origins = boneIds.map(id => new Vector3().setFromMatrixPosition(restWorldMatrix(project, id)));
  const indexById = new Map(boneIds.map((id, i) => [id, i]));
  const candidates: { jointIndex: number; start: Vector3; end: Vector3 }[] = [];

  for (const [jointIndex, id] of boneIds.entries()) {
    const obj = project.objectsById[id];
    if (obj.bone?.attachment) continue;
    const boneChildren = obj.childIds.filter(c => indexById.has(c) && !project.objectsById[c].bone?.attachment);
    if (boneChildren.length > 0) {
      for (const childId of boneChildren) {
        candidates.push({ jointIndex, start: origins[jointIndex], end: origins[indexById.get(childId)!] });
      }
    } else {
      candidates.push({ jointIndex, start: origins[jointIndex], end: origins[jointIndex] });
    }
  }
  if (!candidates.length) {
    candidates.push({ jointIndex: 0, start: origins[0], end: origins[0] });
  }

  const meshWorld = restWorldMatrix(project, meshId);
  const point = new Vector3(), delta = new Vector3(), closest = new Vector3();
  return source.vertices.map(vertex => {
    point.set(...vertex.position).applyMatrix4(meshWorld);
    const bestByJoint = new Map<number, number>();
    for (const seg of candidates) {
      delta.subVectors(seg.end, seg.start);
      const lenSq = delta.lengthSq();
      const t = lenSq > 1e-12 ? Math.max(0, Math.min(1, closest.subVectors(point, seg.start).dot(delta) / lenSq)) : 0;
      const dist = point.distanceTo(closest.copy(seg.start).addScaledVector(delta, t));
      const prev = bestByJoint.get(seg.jointIndex);
      if (prev === undefined || dist < prev) bestByJoint.set(seg.jointIndex, dist);
    }
    const nearest = [...bestByJoint.entries()]
      .sort((a, b) => a[1] - b[1] || a[0] - b[0])
      .slice(0, 4);
    if (nearest[0][1] < 1e-6) {
      return { vertexId: vertex.id, joints: [nearest[0][0], 0, 0, 0], weights: [1, 0, 0, 0] };
    }
    const influences = nearest.map(([jointIndex, dist]) => ({
      jointIndex,
      weight: 1 / Math.pow(dist + 1e-4, falloff),
    }));
    return { vertexId: vertex.id, ...normalizeSkinInfluences(influences, 4) };
  });
}

function requireBoundEditable(project: Project, meshId: string) {
  const object = unlockedObjectById(project, meshId);
  const source = object.sourceId ? project.geometrySourcesById[object.sourceId] : undefined;
  if (object.kind !== 'mesh' || !object.skin || source?.type !== 'editableMesh') {
    throw new Error('Select a bound editable mesh to edit skin weights.');
  }
  return { object, skin: object.skin, source };
}

export function autoWeightSkin(project: Project, meshId: string, options: { falloff?: number } = {}): void {
  const { skin, source } = requireBoundEditable(project, meshId);
  skin.vertices = computeMultiBoneAutoWeights(project, meshId, source, skin.jointIds, options.falloff ?? 4);
}

export interface PaintSkinWeightsOptions {
  boneId: string;
  mode: 'add' | 'subtract' | 'smooth';
  centerWorld: Vec3;
  radiusMeters: number;
  strength: number;
}

export function paintSkinWeights(project: Project, meshId: string, options: PaintSkinWeightsOptions): number {
  const { skin, source } = requireBoundEditable(project, meshId);
  const targetJoint = skin.jointIds.indexOf(options.boneId);
  if (targetJoint < 0) throw new Error('Selected paint bone is not part of this skin.');
  if (!['add', 'subtract', 'smooth'].includes(options.mode)) throw new Error('Brush mode must be add, subtract, or smooth.');
  if (!Number.isFinite(options.radiusMeters) || options.radiusMeters <= 0) throw new Error('Brush radius must be positive.');
  if (!Number.isFinite(options.strength) || options.strength <= 0 || options.strength > 1) {
    throw new Error('Brush strength must be in (0, 1].');
  }
  if (!Array.isArray(options.centerWorld) || options.centerWorld.length !== 3 || !options.centerWorld.every(Number.isFinite)) {
    throw new Error('Brush centerWorld must be a finite 3D point.');
  }

  const skinMatrices = skin.jointIds.map((id, i) =>
    worldMatrix(project, id).multiply(new Matrix4().fromArray(skin.inverseBindMatrices[i])),
  );
  const center = new Vector3(...options.centerWorld);
  const posedPositions = source.vertices.map((v, idx) => {
    const sv = skin.vertices[idx];
    const p = new Vector3();
    const tmp = new Vector3();
    for (let slot = 0; slot < 4; slot++) {
      const w = sv.weights[slot];
      if (w > 0) p.addScaledVector(tmp.set(...v.position).applyMatrix4(skinMatrices[sv.joints[slot]]), w);
    }
    return p;
  });

  const snapshot = skin.vertices.map(sv => ({ joints: [...sv.joints], weights: [...sv.weights] }));
  let neighbors: number[][] | undefined;
  if (options.mode === 'smooth') {
    const indexById = new Map(source.vertices.map((v, i) => [v.id, i]));
    neighbors = Array.from({ length: source.vertices.length }, () => []);
    for (const edge of source.edges) {
      const a = indexById.get(edge.vertexIds[0]), b = indexById.get(edge.vertexIds[1]);
      if (a !== undefined && b !== undefined) {
        neighbors[a].push(b);
        neighbors[b].push(a);
      }
    }
  }

  let affected = 0;
  for (let i = 0; i < source.vertices.length; i++) {
    const dist = posedPositions[i].distanceTo(center);
    if (dist > options.radiusMeters) continue;
    const falloff = (1 - dist / options.radiusMeters) * options.strength;
    if (falloff <= 1e-7) continue;
    affected++;

    const current = snapshot[i];
    if (options.mode === 'add') {
      let existingTarget = 0;
      const others: { jointIndex: number; weight: number }[] = [];
      for (let s = 0; s < 4; s++) {
        if (current.weights[s] <= 0) continue;
        if (current.joints[s] === targetJoint) existingTarget += current.weights[s];
        else others.push({ jointIndex: current.joints[s], weight: current.weights[s] });
      }
      const nextTarget = Math.min(1, existingTarget + falloff);
      if (nextTarget >= 1 - 1e-6 || !others.length) {
        skin.vertices[i] = { vertexId: skin.vertices[i].vertexId, joints: [targetJoint, 0, 0, 0], weights: [1, 0, 0, 0] };
      } else {
        const topOthers = others.sort((a, b) => b.weight - a.weight).slice(0, 3);
        const otherSum = topOthers.reduce((acc, item) => acc + item.weight, 0);
        const combined = [
          { jointIndex: targetJoint, weight: nextTarget },
          ...topOthers.map(item => ({ jointIndex: item.jointIndex, weight: (item.weight / otherSum) * (1 - nextTarget) })),
        ];
        skin.vertices[i] = { vertexId: skin.vertices[i].vertexId, ...normalizeSkinInfluences(combined, 4) };
      }
    } else if (options.mode === 'subtract') {
      let existingTarget = 0;
      const others: { jointIndex: number; weight: number }[] = [];
      for (let s = 0; s < 4; s++) {
        if (current.weights[s] <= 0) continue;
        if (current.joints[s] === targetJoint) existingTarget += current.weights[s];
        else others.push({ jointIndex: current.joints[s], weight: current.weights[s] });
      }
      if (!others.length || existingTarget <= 0) continue;
      const nextTarget = Math.max(0, existingTarget - falloff);
      const otherSum = others.reduce((acc, item) => acc + item.weight, 0);
      const combined = [
        ...(nextTarget > 1e-6 ? [{ jointIndex: targetJoint, weight: nextTarget }] : []),
        ...others.map(item => ({ jointIndex: item.jointIndex, weight: (item.weight / otherSum) * (1 - nextTarget) })),
      ];
      skin.vertices[i] = { vertexId: skin.vertices[i].vertexId, ...normalizeSkinInfluences(combined, 4) };
    } else {
      const adj = neighbors![i];
      if (!adj.length) continue;
      const avg = new Map<number, number>();
      for (const nIdx of adj) {
        const nv = snapshot[nIdx];
        for (let s = 0; s < 4; s++) {
          if (nv.weights[s] > 0) avg.set(nv.joints[s], (avg.get(nv.joints[s]) ?? 0) + nv.weights[s] / adj.length);
        }
      }
      const blended = new Map<number, number>();
      for (let s = 0; s < 4; s++) {
        if (current.weights[s] > 0) blended.set(current.joints[s], current.weights[s] * (1 - falloff));
      }
      for (const [j, w] of avg) {
        blended.set(j, (blended.get(j) ?? 0) + w * falloff);
      }
      const entries = [...blended.entries()].map(([jointIndex, weight]) => ({ jointIndex, weight }));
      skin.vertices[i] = { vertexId: skin.vertices[i].vertexId, ...normalizeSkinInfluences(entries, 4) };
    }
  }
  return affected;
}

export function limitSkinInfluences(project: Project, meshId: string, maxInfluences: 1 | 2 | 3 | 4): void {
  const { skin } = requireBoundEditable(project, meshId);
  skin.vertices = skin.vertices.map(v => {
    const entries = v.weights
      .map((weight, slot) => ({ jointIndex: v.joints[slot], weight }))
      .filter(item => item.weight > 0);
    return { vertexId: v.vertexId, ...normalizeSkinInfluences(entries, maxInfluences) };
  });
}

export function pruneSkinWeights(project: Project, meshId: string, threshold: number): void {
  if (!Number.isFinite(threshold) || threshold <= 0 || threshold >= 1) {
    throw new Error('Prune threshold must be between 0 and 1.');
  }
  const { skin } = requireBoundEditable(project, meshId);
  skin.vertices = skin.vertices.map(v => {
    const all = v.weights
      .map((weight, slot) => ({ jointIndex: v.joints[slot], weight }))
      .filter(item => item.weight > 0)
      .sort((a, b) => b.weight - a.weight);
    const kept = all.filter(item => item.weight >= threshold);
    return { vertexId: v.vertexId, ...normalizeSkinInfluences(kept.length ? kept : [all[0]], 4) };
  });
}

function mirrorBoneName(name: string): { mirrored: string; side: 'l' | 'r' | 'center' } {
  const rules: [RegExp, string, 'l' | 'r'][] = [
    [/\.L$/, '.R', 'l'], [/\.R$/, '.L', 'r'],
    [/\.l$/, '.r', 'l'], [/\.r$/, '.l', 'r'],
    [/-l$/, '-r', 'l'], [/-r$/, '-l', 'r'],
    [/-L$/, '-R', 'l'], [/-R$/, '-L', 'r'],
    [/_L$/, '_R', 'l'], [/_R$/, '_L', 'r'],
    [/_l$/, '_r', 'l'], [/_r$/, '_l', 'r'],
    [/^left([A-Z_-])/, 'right$1', 'l'], [/^right([A-Z_-])/, 'left$1', 'r'],
    [/^Left([A-Z_-])/, 'Right$1', 'l'], [/^Right([A-Z_-])/, 'Left$1', 'r'],
  ];
  for (const [pattern, replacement, side] of rules) {
    if (pattern.test(name)) return { mirrored: name.replace(pattern, replacement), side };
  }
  return { mirrored: name, side: 'center' };
}

export function mirrorSkinWeights(
  project: Project,
  meshId: string,
  direction: 'l-to-r' | 'r-to-l' = 'l-to-r',
): number {
  const { object, skin, source } = requireBoundEditable(project, meshId);
  const nameToIndex = new Map<string, number>();
  skin.jointIds.forEach((id, idx) => nameToIndex.set(objectById(project, id).name, idx));

  let leftSign = 1;
  const jointMirror = skin.jointIds.map((id, idx) => {
    const bone = objectById(project, id);
    const info = mirrorBoneName(bone.name);
    if (info.side === 'l') {
      const worldX = restWorldMatrix(project, id).elements[12];
      if (Math.abs(worldX) > 1e-4) leftSign = Math.sign(worldX);
    }
    return nameToIndex.get(info.mirrored) ?? idx;
  });

  const sourceSign = direction === 'l-to-r' ? leftSign : -leftSign;
  const targetSign = -sourceSign;
  const containerWorld = object.parentId ? restWorldMatrix(project, object.parentId) : new Matrix4();
  const toContainer = containerWorld.clone().invert().multiply(restWorldMatrix(project, meshId));
  const localCoords = source.vertices.map(v => new Vector3(...v.position).applyMatrix4(toContainer));

  const snapshot = skin.vertices.map(v => ({ joints: [...v.joints], weights: [...v.weights] }));
  let updatedCount = 0;
  for (let i = 0; i < localCoords.length; i++) {
    const p = localCoords[i];
    if (Math.abs(p.x) <= 1e-5 || Math.sign(p.x) !== targetSign) continue;
    const reflectedX = -p.x;
    let bestIdx = -1, bestDistSq = Infinity;
    for (let j = 0; j < localCoords.length; j++) {
      const q = localCoords[j];
      const dx = q.x - reflectedX, dy = q.y - p.y, dz = q.z - p.z;
      const dSq = dx * dx + dy * dy + dz * dz;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        bestIdx = j;
      }
    }
    if (bestIdx < 0) continue;
    const srcVertex = snapshot[bestIdx];
    const mirroredEntries: { jointIndex: number; weight: number }[] = [];
    for (let slot = 0; slot < 4; slot++) {
      if (srcVertex.weights[slot] > 0) {
        mirroredEntries.push({
          jointIndex: jointMirror[srcVertex.joints[slot]],
          weight: srcVertex.weights[slot],
        });
      }
    }
    skin.vertices[i] = { vertexId: skin.vertices[i].vertexId, ...normalizeSkinInfluences(mirroredEntries, 4) };
    updatedCount++;
  }
  return updatedCount;
}

/** 5-stop blue -> cyan -> green -> yellow -> red colour ramp for bone weight display. */
export function weightHeatmapColor(weight: number): [number, number, number] {
  const w = Math.max(0, Math.min(1, weight));
  if (w <= 0.25) {
    const t = w / 0.25;
    return [0, t, 1];
  }
  if (w <= 0.5) {
    const t = (w - 0.25) / 0.25;
    return [0, 1, 1 - t];
  }
  if (w <= 0.75) {
    const t = (w - 0.5) / 0.25;
    return [t, 1, 0];
  }
  const t = (w - 0.75) / 0.25;
  return [1, 1 - t, 0];
}

import type { EditableMeshSource, MorphTarget, Vec3 } from './types';

export const MAX_MORPH_TARGETS = 8;
export const MAX_MORPH_TARGET_NAME = 64;
export const MORPH_TOPOLOGY_BLOCKED = 'This edit removes vertices used by a blend shape. Remove or update the blend shape first.';

export function validateMorphTargets(source: EditableMeshSource): string[] {
  const targets: unknown = source.morphTargets;
  if (targets === undefined) return [];
  if (!Array.isArray(targets)) return ['Blend shapes must be an array.'];
  const issues: string[] = [];
  if (targets.length > MAX_MORPH_TARGETS) issues.push(`A mesh supports at most ${MAX_MORPH_TARGETS} blend shapes.`);
  const vertexIds = new Set(Array.isArray(source.vertices) ? source.vertices.map(vertex => vertex?.id) : []), names = new Set<string>();
  for (const target of targets as MorphTarget[]) {
    if (!target || typeof target.name !== 'string' || !target.name.trim() || target.name.length > MAX_MORPH_TARGET_NAME) {
      issues.push(`Blend shape name must be 1–${MAX_MORPH_TARGET_NAME} characters.`);
      continue;
    }
    if (names.has(target.name)) issues.push(`Blend shape names must be unique; "${target.name}" repeats.`);
    names.add(target.name);
    if (!Array.isArray(target.offsets)) { issues.push(`Blend shape "${target.name}" needs an offsets array.`); continue; }
    const seen = new Set<string>();
    for (const offset of target.offsets) {
      if (!offset || !vertexIds.has(offset.vertexId)) { issues.push(`Blend shape "${target.name}" references missing vertex "${offset?.vertexId}".`); continue; }
      if (seen.has(offset.vertexId)) issues.push(`Blend shape "${target.name}" may list vertex "${offset.vertexId}" only once.`);
      seen.add(offset.vertexId);
      if (!Array.isArray(offset.delta) || offset.delta.length !== 3 || !offset.delta.every(Number.isFinite)) {
        issues.push(`Blend shape "${target.name}" has a non-finite delta for vertex "${offset.vertexId}".`);
      }
    }
  }
  return issues;
}

export function remapMorphTargetVertices(source: EditableMeshSource, vertexIds: ReadonlyMap<string, string>): void {
  for (const target of source.morphTargets ?? []) {
    for (const offset of target.offsets) offset.vertexId = vertexIds.get(offset.vertexId) ?? offset.vertexId;
  }
}

export function scaleMorphTargets(targets: MorphTarget[] | undefined, scale: Vec3): MorphTarget[] | undefined {
  return targets?.map(target => ({
    name: target.name,
    offsets: target.offsets.map(offset => ({ vertexId: offset.vertexId, delta: offset.delta.map((value, axis) => value * scale[axis]) as Vec3 })),
  }));
}

/**
 * Kernels rebuild sources without blend shapes; reattach them when every referenced vertex survives.
 * An own `morphTargets` property (even undefined) is authoritative, so explicit removal is not undone.
 */
export function carryMorphTargets(previous: MorphTarget[] | undefined, result: EditableMeshSource): EditableMeshSource {
  const targets = Object.hasOwn(result, 'morphTargets') ? result.morphTargets : previous;
  const { morphTargets: _, ...rest } = result;
  if (!targets?.length) return rest;
  const vertexIds = new Set(result.vertices.map(vertex => vertex.id));
  if (targets.some(target => target.offsets.some(offset => !vertexIds.has(offset.vertexId)))) throw new Error(MORPH_TOPOLOGY_BLOCKED);
  return { ...rest, morphTargets: structuredClone(targets) };
}

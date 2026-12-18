import { commitEditableSource, getEditableSource } from './modeling';
import { validateMorphTargets } from './morphTargetData';
import type { EditableMeshSource, MorphTarget, Project, Vec3 } from './types';

export { MAX_MORPH_TARGETS, MAX_MORPH_TARGET_NAME, MORPH_TOPOLOGY_BLOCKED, validateMorphTargets } from './morphTargetData';

function publish(project: Project, objectId: string, source: EditableMeshSource, morphTargets: MorphTarget[]): void {
  const updated: EditableMeshSource = { ...source, morphTargets: morphTargets.length ? morphTargets : undefined };
  const issues = validateMorphTargets(updated);
  if (issues.length) throw new Error(issues.join('\n'));
  commitEditableSource(project, objectId, updated, false);
}

/** Draft mutator: creates or replaces one named target; zero deltas are dropped. */
export function setMorphTarget(project: Project, objectId: string, name: string, offsets: { vertexId: string; delta: Vec3 }[]): void {
  if (!Array.isArray(offsets)) throw new Error('Blend shape offsets must be an array.');
  const { source } = getEditableSource(project, objectId, false);
  const target: MorphTarget = {
    name,
    offsets: offsets.filter(offset => offset?.delta?.some(value => value !== 0))
      .map(offset => ({ vertexId: offset.vertexId, delta: [...offset.delta] as Vec3 })),
  };
  const existing = source.morphTargets ?? [];
  const index = existing.findIndex(item => item.name === name);
  publish(project, objectId, source, index < 0 ? [...existing, target] : existing.map((item, i) => i === index ? target : item));
}

export function removeMorphTarget(project: Project, objectId: string, name: string): void {
  const { source } = getEditableSource(project, objectId, false);
  const existing = source.morphTargets ?? [];
  if (!existing.some(item => item.name === name)) throw new Error(`The mesh has no blend shape "${name}".`);
  publish(project, objectId, source, existing.filter(item => item.name !== name));
}

import { BufferGeometry, Float32BufferAttribute } from 'three';
import type { GeometrySource, MorphTarget } from '../model/types';

export function sourceMorphTargets(source: GeometrySource | undefined): MorphTarget[] | undefined {
  return source?.type === 'editableMesh' ? source.morphTargets : undefined;
}

/** Expand sparse canonical deltas onto every duplicated render corner before export reindexes the buffer. */
export function attachMorphTargets(geometry: BufferGeometry, targets: readonly MorphTarget[] | undefined): void {
  if (!targets?.length) return;
  const ids: unknown = geometry.userData.topology?.renderVertexIds;
  const position = geometry.getAttribute('position');
  if (!Array.isArray(ids) || ids.length !== position?.count || !ids.every(id => typeof id === 'string')) {
    throw new Error('Blend shapes need a canonical vertex map. Convert to an editable mesh before adding blend shapes.');
  }
  geometry.morphAttributes.position = targets.map(target => {
    const deltas = new Map(target.offsets.map(offset => [offset.vertexId, offset.delta]));
    const array = new Float32Array(position.count * 3);
    (ids as string[]).forEach((id, i) => { const delta = deltas.get(id); if (delta) array.set(delta, i * 3); });
    const attribute = new Float32BufferAttribute(array, 3);
    attribute.name = target.name;
    return attribute;
  });
  geometry.morphTargetsRelative = true;
}

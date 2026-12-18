import { commitEditableSource, getEditableSource } from './modeling';
import { TINT_REGIONS, TINT_REGION_COLORS, validateEditableMesh } from '../topology';
import type { Project, TintRegion } from './types';

export { TINT_REGIONS, TINT_REGION_COLORS };

export function setMeshFaceTintRegion(
  project: Project,
  objectId: string,
  faceIds: readonly string[],
  region?: TintRegion,
): void {
  if (region !== undefined && !TINT_REGIONS.includes(region)) {
    throw new Error(`Unsupported tint region "${String(region)}".`);
  }
  if (!Array.isArray(faceIds) || !faceIds.length) {
    throw new Error('Select at least one face to assign a tint region.');
  }
  const { source } = getEditableSource(project, objectId, false);
  const targetSet = new Set(faceIds);
  for (const id of targetSet) {
    if (!source.faces.some(f => f.id === id)) throw new Error(`Face "${id}" no longer exists.`);
  }
  let changed = false;
  const faces = source.faces.map(face => {
    if (!targetSet.has(face.id) || face.tintRegion === region) return face;
    changed = true;
    const next = { ...face };
    if (region === undefined) delete next.tintRegion;
    else next.tintRegion = region;
    return next;
  });
  if (!changed) return;
  const updated = { ...source, faces };
  const issues = validateEditableMesh(updated);
  if (issues.length) throw new Error(issues.join('\n'));
  commitEditableSource(project, objectId, updated, false);
}

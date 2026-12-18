import type { CadSource } from './types';

/** Never infer appearance from face order or nearest geometry after a topology change. */
export function inheritCadAppearance(previous: CadSource, next: CadSource, profileOrderChanged = false, exactFaceMap?: Record<string, string | string[]>): void {
  next.angularTolerance = previous.angularTolerance;
  next.exportDetail = structuredClone(previous.exportDetail);
  next.appearanceDiagnostics = structuredClone(previous.appearanceDiagnostics ?? []);
  next.faceAppearance = [];
  for (const assignment of previous.faceAppearance ?? []) {
    const mapped = exactFaceMap?.[assignment.faceId];
    const mappedIds = typeof mapped === 'string' ? [mapped] : mapped;
    const mappedFaces = mappedIds?.map(id => next.topology?.faces.find(f => f.id === id));
    if (mappedFaces?.length && mappedFaces.every(face => face && face.surface === assignment.surface)) {
      for (const face of mappedFaces) next.faceAppearance.push({ ...structuredClone(assignment), faceId: face!.id, origins: structuredClone(face!.origins), surface: face!.surface });
      continue;
    }
    const matches = next.topology?.faces.filter(face => face.surface === assignment.surface &&
      JSON.stringify(face.origins) === JSON.stringify(assignment.origins)) ?? [];
    const reliable = assignment.origins.length === 1 && !assignment.origins[0].includes('/unresolved') &&
      previous.topology?.faces.filter(f => f.origins.includes(assignment.origins[0])).length === 1 &&
      next.topology?.faces.filter(f => f.origins.includes(assignment.origins[0])).length === 1 &&
      !(profileOrderChanged && assignment.origins.some(origin => /\/(revolve|extrude)\/segment\//.test(origin)));
    if (reliable && matches.length === 1) next.faceAppearance.push({ ...structuredClone(assignment), faceId: matches[0].id });
    else next.appearanceDiagnostics.push({ faceId: assignment.faceId, materialId: assignment.materialId,
      reason: profileOrderChanged ? 'Profile order changed; select the intended surface and assign again.' :
        matches.length ? 'Surface split, merged, or cannot be followed uniquely; assign again.' : 'Assigned surface was removed or changed; assign again.' });
  }
}

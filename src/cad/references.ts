import type { CadDisplay, CadEdgeReference, CadFaceReference, CadTopology } from './types';

export interface CadReferenceDiagnostic {
  featureId: string;
  referenceId: string;
  reason: 'missing' | 'ambiguous' | 'split-or-merged' | 'unsupported';
  candidateEdgeIds: string[];
  candidateFaceIds?: string[];
}
export function resolveCadFaceReferences(references: CadFaceReference[], topology: CadTopology, featureId: string, display: CadDisplay) {
  const diagnostics: CadReferenceDiagnostic[] = [], faceIds: string[] = [];
  for (const reference of references) {
    const candidates = topology.faces.filter(face => face.surface === reference.surface && equal(face.origins, reference.origins));
    const supported = reference.origins.length === 1 && !reference.origins[0].includes('/unresolved');
    const supporting = topology.faces.filter(face => face.origins.some(origin => reference.origins.includes(origin)));
    const normal = display.faces.find(face => face.id === candidates[0]?.id)?.frame?.normal;
    const expectedNormal = reference.outwardNormal;
    const oriented = expectedNormal ? normal && normal.reduce((sum, n, i) => sum + n * expectedNormal[i], 0) > 1 - 1e-8 : true;
    if (!supported || !oriented || supporting.length !== 1 || candidates.length !== 1 || faceIds.includes(candidates[0]?.id)) {
      diagnostics.push({ featureId, referenceId: reference.faceId, candidateEdgeIds: [], candidateFaceIds: candidates.map(face => face.id),
        reason: !supported ? 'unsupported' : !supporting.length ? 'missing' : supporting.length !== 1 ? 'split-or-merged' : !oriented ? 'unsupported' : 'ambiguous' });
    } else faceIds.push(candidates[0].id);
  }
  return { faceIds, diagnostics };
}
const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
export function resolveCadReferences(references: CadEdgeReference[], topology: CadTopology, featureId: string) {
  const diagnostics: CadReferenceDiagnostic[] = [];
  const edgeIds: string[] = [];
  for (const reference of references) {
    const candidates = topology.edges.filter(e => e.curve === reference.curve && e.closed === reference.closed &&
      equal(e.faces, reference.faces) && equal(e.vertices, reference.vertices));
    const uniqueFaces = reference.faces.length === 2 && reference.faces.every(origin =>
      topology.faces.filter(f => f.origins.length === 1 && f.origins[0] === origin).length === 1);
    const supported = ![...reference.faces, ...reference.vertices.flat()].some(origin => origin.includes('/unresolved'));
    const missingSupport = reference.faces.some(origin => !topology.faces.some(f => f.origins.includes(origin)));
    if (!supported || !reference.reliable || !uniqueFaces || candidates.length !== 1 || edgeIds.includes(candidates[0]?.edgeId)) {
      diagnostics.push({ featureId, referenceId: reference.edgeId,
        reason: !supported ? 'unsupported' : !reference.reliable ? 'ambiguous' : missingSupport ? 'missing' :
          !uniqueFaces ? 'split-or-merged' : candidates.length === 0 ? 'missing' : 'ambiguous',
        candidateEdgeIds: candidates.map(e => e.edgeId) });
    } else edgeIds.push(candidates[0].edgeId);
  }
  return { edgeIds, diagnostics };
}

import { runCadJob } from './jobs';
import type { CadDisplay, CadSource, CadTopology } from './types';
import { validateCadSource } from './validation';

/** Legacy records are upgraded only by exact native-surface replay, excluding derived mesh caches. */
export async function verifiedCadHistory(source: CadSource, signal?: AbortSignal, options?: { waitForIdle: boolean }): Promise<CadSource['history']> {
  validateCadSource(source);
  let brep: string | undefined, inputId: string | undefined, inputTopology: CadTopology | undefined;
  let inputDisplay: CadDisplay | undefined;
  const history: CadSource['history'] = [];
  for (const h of source.history) {
    const id = h.topology?.faces[0]?.id.split(':face:')[0] ?? h.id;
    const result = await runCadJob({ id, operationId: h.id, feature: h.feature, brep, inputId, inputTopology, tolerance: source.tolerance, expectedBrep: h.brep }, signal, options);
    const references = 'edgeIds' in h.feature ? h.feature.edgeIds.map(edgeId => {
      const ref = inputTopology?.edges.find(r => r.edgeId === edgeId);
      if (!ref) throw new Error(`CAD_HISTORY_UNVERIFIED: feature ${h.id}, reference ${edgeId}.`);
      return ref;
    }) : undefined;
    const faceReferences = 'selectedFaceIds' in h.feature ? h.feature.selectedFaceIds.map(faceId => {
      const face = inputTopology?.faces.find(value => value.id === faceId);
      if (!face) throw new Error(`CAD_HISTORY_UNVERIFIED: feature ${h.id}, face ${faceId}.`);
      const normal = inputDisplay!.faces.find(f => f.id === faceId)?.frame?.normal;
      return { version: 1 as const, faceId, surface: face.surface, origins: face.origins, ...(normal ? { outwardNormal: normal } : {}) };
    }) : undefined;
    if (h.topology && JSON.stringify(h.topology) !== JSON.stringify(result.topology) ||
      h.references && JSON.stringify(h.references) !== JSON.stringify(references) ||
      h.faceReferences && JSON.stringify(h.faceReferences) !== JSON.stringify(faceReferences)) throw new Error(`CAD_HISTORY_UNVERIFIED: forged provenance/reference in feature ${h.id}.`);
    history.push({ ...h, topology: result.topology, ...(references ? { references } : {}), ...(faceReferences ? { faceReferences } : {}) });
    brep = result.brep; inputId = id; inputTopology = result.topology; inputDisplay = result.display;
  }
  return history;
}

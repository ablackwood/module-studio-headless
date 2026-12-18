import type { OpenCascadeInstance } from 'replicad-opencascadejs';
import type { CadJob, CadResult } from './types';
import { evaluateCad } from './kernel';
import { resolveCadFaceReferences, resolveCadReferences } from './references';

export function evaluateExportVariant(oc: OpenCascadeInstance, job: CadJob): CadResult {
  const { history, preset } = job.exportVariant!;
  if (!history.length || !job.inputTopology) throw new Error('Native BREP lacks a verified current topology/feature history; blend removal is unsupported for unstructured imports or legacy references. Use Native or a preserve-features preset.');
  // Prove original snapshots and descriptors before constructing any altered solid.
  evaluateCad(oc, { ...job, exportVariant: undefined, exportSampling: undefined, exportOnly: undefined,
    id: job.inputId!, verifyHistory: history, tolerance: .0001, angularTolerance: .2 });
  let previous: CadResult | undefined, inputId: string | undefined;
  let changed = false;
  const features: NonNullable<NonNullable<CadResult['exportInfo']>['features']> = [];
  for (const h of history) {
    const label = `Feature ${h.id} (step ${history.indexOf(h) + 1}, ${h.feature.kind})`;
    const describe = (diagnostics: { referenceId: string; reason: string }[]) =>
      diagnostics.map(d => `${d.referenceId}: ${d.reason}`).join('; ');
    const blend = h.feature.kind === 'chamfer' || h.feature.kind === 'fillet';
    if (preset === 'ultraLow' && blend) { features.push({ featureId: h.id, action: 'suppressed' }); changed = true; continue; }
    const convert = preset === 'low' && h.feature.kind === 'fillet';
    // Before the first changed step, selectors still refer to the exact verified
    // original input. Keep that namespace; do not "remap" an unchanged boundary.
    // Only altered upstream geometry requires persistent provenance resolution.
    const id = changed || convert ? `${job.id}:step:${h.id}` : h.topology?.faces[0]?.id.split(':face:')[0] ?? h.id;
    let feature = structuredClone(h.feature);
    if ('edgeIds' in feature && changed) {
      if (!h.references || !previous?.topology) throw new Error(`${label}: no verified persistent edge references. Use Native; legacy blend removal cannot be inferred from edge indices.`);
      const resolved = resolveCadReferences(h.references, previous.topology, h.id);
      if (resolved.diagnostics.length) throw new Error(`${label}: ${describe(resolved.diagnostics)}. The changed upstream blend cannot be followed uniquely; choose Native or a preserve-features preset.`);
      feature = { ...feature, edgeIds: resolved.edgeIds };
    }
    if ('selectedFaceIds' in feature && changed) {
      if (!h.faceReferences || !previous?.topology) throw new Error(`${label}: no verified persistent face reference. Use Native.`);
      const resolved = resolveCadFaceReferences(h.faceReferences, previous.topology, h.id, previous.display);
      if (resolved.diagnostics.length) throw new Error(`${label}: ${describe(resolved.diagnostics)}. Use Native or a preserve-features preset; authoring is unchanged.`);
      feature = { ...feature, selectedFaceIds: resolved.faceIds };
    }
    try {
      previous = evaluateCad(oc, { id, operationId: h.id, feature, brep: previous?.brep,
        inputId, inputTopology: previous?.topology, tolerance: .0001,
        replaceFilletWithChamfer: convert, ...(!changed && !convert ? { expectedBrep: h.brep } : {}) });
      features.push(...(previous.exportInfo?.features ?? []));
      inputId = id;
      changed ||= convert;
    } catch (error) {
      throw new Error(`Export variant ${label}: ${error instanceof Error ? error.message : String(error)}. No native geometry was changed.`, { cause: error });
    }
  }
  if (!previous) throw new Error('Export variant contains no primitive solid.');
  const result = evaluateCad(oc, { ...job, exportVariant: undefined, brep: previous.brep, inputTopology: previous.topology });
  return { ...result, exportInfo: { ...result.exportInfo!, features } };
}

import type { Project } from '../model/types';
import { runCadJob } from './jobs';
import { validateCadSource } from './validation';

/** Never trust a native file's derived mesh instead of its actual BREP. */
let validationTail: Promise<void> = Promise.resolve();
export function validateNativeCadSources(sources: Project['geometrySourcesById']): Promise<void> {
  const validation = validationTail.then(() => validateSources(sources));
  validationTail = validation.catch(() => {});
  return validation;
}
async function validateSources(sources: Project['geometrySourcesById']): Promise<void> {
  const checkedSnapshots = new Set<string>();
  for (const s of Object.values(sources)) if (s.type === 'cad') {
    validateCadSource(s);
    if (s.topology) {
      // One worker/kernel initialization for the bounded history, not one per feature.
      const result = await runCadJob({ id: s.topologyId, brep: s.brep, inputTopology: s.topology, verifyHistory: s.history, tolerance: s.tolerance, angularTolerance: s.angularTolerance }, undefined, { waitForIdle: true });
      if (Math.abs(result.display.volume - s.display.volume) > Math.max(1e-15, s.display.volume * 1e-7) ||
        result.display.faces.length !== s.display.faces.length || result.display.edges.length !== s.display.edges.length) throw new Error('Native CAD snapshot and derived topology disagree.');
      s.display = result.display;
      s.history.forEach(h => checkedSnapshots.add(h.brep));
      continue;
    }
    for (const history of s.history) if (!checkedSnapshots.has(history.brep) && history.brep !== s.brep) {
      await runCadJob({ id: history.id, brep: history.brep, tolerance: .001 }, undefined, { waitForIdle: true });
      checkedSnapshots.add(history.brep);
    }
    const result = await runCadJob({ id: s.topologyId, brep: s.brep, inputTopology: s.topology, tolerance: s.tolerance, angularTolerance: s.angularTolerance }, undefined, { waitForIdle: true });
    checkedSnapshots.add(s.brep);
    const expected = s.display;
    if (Math.abs(result.display.volume - expected.volume) > Math.max(1e-15, expected.volume * 1e-7) ||
        result.display.faces.length !== expected.faces.length || result.display.edges.length !== expected.edges.length) {
      throw new Error('Native CAD snapshot and derived topology disagree.');
    }
    // Native BREP is authoritative; refresh derived display rather than accepting altered buffers.
    s.display = result.display;
  }
}

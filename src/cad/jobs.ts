import type { CadJob, CadResult } from './types';
import { CAD_LIMITS, validateCadAngle, validateCadFeature, validateCadTolerance, validateCadTopology } from './validation';
import { readCadExportQuality, validateExportDetail } from './exportQuality';
import { measurementPlacement } from './analysis';

let busy = false;
let headlessCadEvaluator: ((job: CadJob, signal?: AbortSignal) => Promise<CadResult>) | null = null;
export function setHeadlessCadEvaluator(evaluator: typeof headlessCadEvaluator): void {
  headlessCadEvaluator = evaluator;
}
const listeners = new Set<() => void>();
const notify = () => listeners.forEach(listener => listener());
export async function runCadJob(job: CadJob, signal?: AbortSignal, options?: { waitForIdle: boolean }): Promise<CadResult> {
  if (signal?.aborted) throw new Error('CANCELLED: CAD preparation cancelled.');
  if (job.analysisMatrix) measurementPlacement(job.analysisMatrix);
  if (job.exportOnly) validateExportDetail({ tolerance: job.tolerance, angularTolerance: job.angularTolerance ?? .2 });
  else { validateCadTolerance(job.tolerance); if (job.angularTolerance !== undefined) validateCadAngle(job.angularTolerance); }
  if (job.exportSampling) readCadExportQuality(job.exportSampling);
  if (job.feature) validateCadFeature(job.feature);
  if (job.inputTopology) validateCadTopology(job.inputTopology);
  if (new TextEncoder().encode(JSON.stringify(job)).byteLength > CAD_LIMITS.packetBytes) throw new Error('CAD job exceeds 16 MB packet budget.');
  while (busy && options?.waitForIdle) {
    await new Promise<void>((resolve, reject) => {
      const cleanup = () => { listeners.delete(idle); signal?.removeEventListener('abort', cancelled); };
      const cancelled = () => { cleanup(); reject(new Error('CANCELLED: queued CAD export/validation cancelled.')); };
      const idle = () => {
        if (busy) return;
        cleanup();
        // Read-only recovery must not steal the slot between a scale bake and its feature.
        setTimeout(resolve, 0);
      };
      listeners.add(idle);
      signal?.addEventListener('abort', cancelled, { once: true });
      if (signal?.aborted) cancelled();
    });
    if (signal?.aborted) throw new Error('CANCELLED: CAD validation cancelled.');
  }
  if (busy) throw new Error('A body action is already running. Wait for it to finish or cancel it, then retry.');
  busy = true;
  notify();
  try {
    if (!headlessCadEvaluator) throw new Error('Register the Node CAD kernel before modeling.');
    return await headlessCadEvaluator(job, signal);
  } finally {
    busy = false;
    notify();
  }
}

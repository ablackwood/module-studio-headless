import { evaluateSolidPacket, GENERAL_SOLID_LIMITS, SolidCoplanarError, type SolidEvaluation, type SolidPacket } from './kernel';
import { adoptWorkerMeshValidation, validateSolidSource } from './source';
import type { Project } from '../model/types';

const running = new Map<string, () => void>();
export function cancelSolidBoolean(requestId: string): boolean {
  const cancel = running.get(requestId);
  if (!cancel) return false;
  cancel(); return true;
}
export async function evaluateSolidJob(requestId: string, packet: SolidPacket, signal?: AbortSignal, onStage?: (stage: string) => void): Promise<SolidEvaluation> {
  if (signal?.aborted) throw new Error('CANCELLED: solid evaluation cancelled.');
  if (running.has(requestId)) throw new Error('REQUEST: duplicate running request ID.');
  if (new TextEncoder().encode(JSON.stringify(packet)).byteLength > GENERAL_SOLID_LIMITS.packetBytes) throw new Error('BUDGET: solid packet exceeds 16 MiB.');
  if (running.size >= 2) throw new Error('BUSY: two geometry jobs are already running.');
  if (typeof Worker === 'undefined') {
    // Headless tests/CLI use the same adapter. Browser jobs always use a
    // terminable worker; no synchronous WASM is invoked by the renderer/store.
    return evaluateSolidPacket(packet, undefined, onStage);
  }
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    let settled = false;
    const finish = (result?: SolidEvaluation, error?: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout); running.delete(requestId); signal?.removeEventListener('abort', abort); worker.terminate();
      if (error) reject(error); else resolve(result!);
    };
    const abort = () => finish(undefined, new Error('CANCELLED: geometry worker terminated.'));
    const timeout = setTimeout(() => finish(undefined, new Error('TIMEOUT: geometry worker exceeded 15 seconds and was terminated.')), GENERAL_SOLID_LIMITS.durationMs);
    running.set(requestId, abort); signal?.addEventListener('abort', abort, { once: true });
    worker.onmessage = event => {
      if (event.data.kind === 'stage') { onStage?.(event.data.stage); return; }
      if (!event.data.ok) {
        const c = event.data.coplanar;
        finish(undefined, c ? new SolidCoplanarError(c.operands, c.labels, c.separation, c.resolution) : new Error(event.data.error)); return;
      }
      const result: SolidEvaluation = event.data.result;
      try { if (result.mesh) adoptWorkerMeshValidation(result.mesh, JSON.stringify(result.mesh)); finish(result); }
      catch (error) { finish(undefined, error); }
    };
    worker.onerror = event => finish(undefined, new Error(`WORKER: ${event.message || 'kernel load/evaluation failed'}.`));
    try { worker.postMessage(packet); }
    catch (error) { finish(undefined, error); }
  });
}
/** Files never supply validation flags. Only our local worker can establish this cache. */
export async function validateNativeSolidSources(sources: Project['geometrySourcesById']): Promise<void> {
  const solids = Object.values(sources).filter(source => source.type === 'solidBoolean');
  if (!solids.length) return;
  if (typeof Worker === 'undefined') {
    solids.forEach(source => validateSolidSource(source, sources)); return;
  }
  const signatures = await new Promise<Record<string, string>>((resolve, reject) => {
    const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    let settled = false;
    const finish = (result?: Record<string, string>, error?: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer); worker.terminate(); if (error) reject(error); else resolve(result!);
    };
    const timer = setTimeout(() => finish(undefined, new Error('TIMEOUT: native solid validation exceeded 15 seconds.')), GENERAL_SOLID_LIMITS.durationMs);
    worker.onmessage = event => event.data.ok ? finish(event.data.result) : finish(undefined, new Error(event.data.error));
    worker.onerror = event => finish(undefined, new Error(`NATIVE_WORKER: ${event.message}.`));
    try { worker.postMessage({ kind: 'validateNative', sources }); }
    catch (error) { finish(undefined, error); }
  });
  solids.forEach(source => adoptWorkerMeshValidation(source.evaluated, signatures[source.id]));
}

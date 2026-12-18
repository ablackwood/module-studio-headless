import type { CadSketch } from './types';
import type { SketchDragTarget, SketchSolveResult } from './constraintSolver';
import { constraintLimits, validateSketchConstraints } from './constraints';
import { ConstraintSolveError } from './constraintSolver';

let headlessConstraintSolver: ((sketch: CadSketch, signal?: AbortSignal, drag?: SketchDragTarget) => Promise<SketchSolveResult>) | null = null;
export function setHeadlessConstraintSolver(solver: typeof headlessConstraintSolver): void {
  headlessConstraintSolver = solver;
}

export async function runSketchSolve(sketch: CadSketch, signal?: AbortSignal, drag?: SketchDragTarget): Promise<SketchSolveResult> {
  if (signal?.aborted) throw new Error('CANCELLED: constraint solve cancelled.');
  validateSketchConstraints(sketch, false);
  if (new TextEncoder().encode(JSON.stringify(sketch)).byteLength > 256 * 1024) throw new Error('Constraint input exceeds 256 KiB worker budget.');
  if (typeof Worker === 'undefined' && headlessConstraintSolver) {
    const solved = await headlessConstraintSolver(sketch, signal, drag);
    validateSketchConstraints(solved.sketch);
    return solved;
  }
  const worker = new Worker(new URL('./constraintWorker.ts', import.meta.url), { type: 'module' });
  let timer: ReturnType<typeof setTimeout> | undefined, abort: (() => void) | undefined;
  try {
    return await new Promise<SketchSolveResult>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Constraint solver exceeded its five-second budget. Last valid sketch retained.')), constraintLimits.timeoutMs);
      abort = () => reject(new Error('CANCELLED: constraint worker terminated. Last valid sketch retained.'));
      signal?.addEventListener('abort', abort, { once: true });
      worker.onmessage = event => {
        if (event.data.error) reject(new ConstraintSolveError(event.data.error, Array.isArray(event.data.conflicts) ? event.data.conflicts : []));
        else if (!event.data.result || !Number.isSafeInteger(event.data.result.degreesOfFreedom)) reject(new Error('Constraint worker returned an invalid result.'));
        else {
          try { validateSketchConstraints(event.data.result.sketch); resolve(event.data.result); }
          catch (error) { reject(error); }
        }
      };
      worker.onerror = event => reject(new Error(event.message));
      try { worker.postMessage({ sketch, ...(drag ? { drag } : {}) }); } catch (error) { reject(error); }
      if (signal?.aborted) abort();
    });
  } finally { clearTimeout(timer); if (abort) signal?.removeEventListener('abort', abort); worker.terminate(); }
}

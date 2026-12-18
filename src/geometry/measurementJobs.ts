import type { GeometryDistance, MeasurementGeometry } from './measurementDistance';

let headlessMeasurementEvaluator: ((a: MeasurementGeometry, b: MeasurementGeometry, signal?: AbortSignal) => Promise<GeometryDistance>) | null = null;
export function setHeadlessMeasurementEvaluator(evaluator: typeof headlessMeasurementEvaluator): void {
  headlessMeasurementEvaluator = evaluator;
}

export async function runMeasurementDistance(a: MeasurementGeometry, b: MeasurementGeometry, signal?: AbortSignal): Promise<GeometryDistance> {
  if (signal?.aborted) throw new Error('Measurement cancelled.');
  if (typeof Worker === 'undefined' && headlessMeasurementEvaluator) {
    return await headlessMeasurementEvaluator(a, b, signal);
  }
  const worker = new Worker(new URL('./measurementWorker.ts', import.meta.url), { type: 'module' });
  let abort: (() => void) | undefined, timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise<GeometryDistance>((resolve, reject) => {
      abort = () => reject(new Error('Measurement cancelled.'));
      signal?.addEventListener('abort', abort, { once: true });
      timer = setTimeout(() => reject(new Error('Measurement exceeded 60 seconds. Select a smaller entity.')), 60000);
      worker.onmessage = (event: MessageEvent<{ result?: GeometryDistance; error?: string }>) => {
        if (event.data.error) reject(new Error(event.data.error));
        else if (event.data.result) resolve(event.data.result);
        else reject(new Error('Measurement worker returned no result.'));
      };
      worker.onerror = event => reject(new Error(event.message));
      worker.postMessage({ a, b });
    });
  } finally { clearTimeout(timer); if (abort) signal?.removeEventListener('abort', abort); worker.terminate(); }
}

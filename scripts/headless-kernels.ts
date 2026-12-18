import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import initOcct, { type OpenCascadeInstance } from 'replicad-opencascadejs';
import { init_planegcs_module, type ModuleStatic } from '@salusoft89/planegcs';
import { IDBFactory } from 'fake-indexeddb';
import { evaluateCad } from '../src/cad/kernel';
import { setHeadlessCadEvaluator } from '../src/cad/jobs';
import { setHeadlessConstraintSolver } from '../src/cad/constraintJobs';
import { solveSketchConstraints } from '../src/cad/constraintSolver';
import { setHeadlessMeasurementEvaluator } from '../src/geometry/measurementJobs';
import { geometryDistances } from '../src/geometry/measurementDistance';

const resolvePackage = createRequire(import.meta.url).resolve;
let registered = false;
let occtPromise: Promise<OpenCascadeInstance> | null = null;
let planegcsPromise: Promise<ModuleStatic> | null = null;

function getOcct(): Promise<OpenCascadeInstance> {
  if (!occtPromise) {
    occtPromise = (async () => {
      const wasmBinary = await readFile(resolvePackage('replicad-opencascadejs/wasm'));
      return initOcct({
        wasmBinary,
        print: (msg: string) => console.error(msg),
        printErr: (msg: string) => console.error(msg),
      } as Parameters<typeof initOcct>[0]);
    })();
  }
  return occtPromise;
}

function getPlaneGcs(): Promise<ModuleStatic> {
  if (!planegcsPromise) {
    planegcsPromise = init_planegcs_module({
      locateFile: () => pathToFileURL(resolvePackage('@salusoft89/planegcs/dist/planegcs_dist/planegcs.wasm')).href,
      print: (msg: string) => console.error(msg),
      printErr: (msg: string) => console.error(msg),
    } as Parameters<typeof init_planegcs_module>[0]) as Promise<ModuleStatic>;
  }
  return planegcsPromise!;
}

/**
 * Registers Node-native WASM kernels (OpenCascade, PlaneGCS, geometryDistances) and
 * a minimal FileReader polyfill (used by Three.js GLTFExporter) when running outside a browser.
 */
export function registerHeadlessNodeKernels(): void {
  if (typeof globalThis.localStorage === 'undefined') {
    const store = new Map<string, string>();
    (globalThis as unknown as { localStorage: unknown }).localStorage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => { store.set(key, String(value)); },
      removeItem: (key: string) => { store.delete(key); },
      clear: () => { store.clear(); },
      key: (index: number) => [...store.keys()][index] ?? null,
      get length() { return store.size; },
    };
  }
  if (typeof globalThis.indexedDB === 'undefined') {
    (globalThis as unknown as { indexedDB: unknown }).indexedDB = new IDBFactory();
  }
  if (typeof globalThis.FileReader === 'undefined') {
    class NodeFileReader {
      result: ArrayBuffer | string | null = null;
      error: unknown = null;
      onload?: () => void;
      onloadend?: () => void;
      onerror?: (err: unknown) => void;
      readAsArrayBuffer(blob: Blob): void {
        void blob
          .arrayBuffer()
          .then(buf => {
            this.result = buf;
            this.onload?.();
            this.onloadend?.();
          })
          .catch(err => {
            this.error = err;
            this.onerror?.(err);
            this.onloadend?.();
          });
      }
      readAsDataURL(blob: Blob): void {
        void blob
          .arrayBuffer()
          .then(buf => {
            const b64 = Buffer.from(buf).toString('base64');
            this.result = `data:${blob.type || 'application/octet-stream'};base64,${b64}`;
            this.onload?.();
            this.onloadend?.();
          })
          .catch(err => {
            this.error = err;
            this.onerror?.(err);
            this.onloadend?.();
          });
      }
    }
    (globalThis as unknown as { FileReader: unknown }).FileReader = NodeFileReader;
  }

  if (registered) return;
  registered = true;

  setHeadlessCadEvaluator(async (job, signal) => {
    if (signal?.aborted) throw new Error('CANCELLED: CAD preparation cancelled.');
    const oc = await getOcct();
    if (signal?.aborted) throw new Error('CANCELLED: CAD preparation cancelled.');
    return evaluateCad(oc, job);
  });

  setHeadlessConstraintSolver(async (sketch, signal, drag) => {
    if (signal?.aborted) throw new Error('CANCELLED: constraint solve cancelled.');
    const solver = await getPlaneGcs();
    if (signal?.aborted) throw new Error('CANCELLED: constraint solve cancelled.');
    return solveSketchConstraints(solver, sketch, drag);
  });

  setHeadlessMeasurementEvaluator(async (a, b, signal) => {
    if (signal?.aborted) throw new Error('Measurement cancelled.');
    return geometryDistances(a, b);
  });
}

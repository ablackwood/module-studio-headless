import { CadRepairRequired, discardCadRepair, prepareCadHistoryEdit, preparedCadProject } from './cad';
import { cloneDocument, newId, unlockedObjectById } from './helpers';
import { sourceGraphIds } from './source-usage';
import { assertSketchBindings, bindSketchGeometry, sketchPrimitives, validateSketchDefinition, validateSketchGeometry } from './sketchGeometry';
import { validateProject } from './validation';
import { packageDocument } from '../io/projectBudgets';
import type { EditorStore } from './store';
import type { CadPrimitive } from '../cad/types';
import type { Project, SketchDefinition, SketchGeometry } from './types';

export function sketchOwner(project: Project, objectId?: string): string | null {
  let object = objectId ? project.objectsById[objectId] : undefined;
  while (object) {
    if (object.kind === 'module' || object.kind === 'assembly') return object.id;
    object = object.parentId ? project.objectsById[object.parentId] : undefined;
  }
  return null;
}
export function finishSketch(project: Project, geometry: SketchGeometry, name: string, ownerId: string | null = null): string {
  if (Object.keys(project.sketchesById).length >= 256) throw new Error('Project sketch limit reached (256). Discard an unused completed sketch first.');
  const sketch: SketchDefinition = { version: 1, id: newId(), name: name.trim(), ownerId, geometry: cloneDocument(geometry) };
  validateSketchDefinition(sketch, project);
  if (ownerId) unlockedObjectById(project, ownerId);
  project.sketchesById[sketch.id] = sketch;
  return sketch.id;
}
export function sketchDependents(project: Project, sketchId: string): { objectId: string; featureId: string; retained: boolean }[] {
  const result: ReturnType<typeof sketchDependents> = [];
  for (const object of Object.values(project.objectsById)) if (object.sourceId) {
    for (const sourceId of sourceGraphIds(project, object.sourceId)) {
      const source = project.geometrySourcesById[sourceId];
      if (source.type !== 'cad') continue;
      for (const row of source.history) if (sketchPrimitives(row.feature).some(p => p.sketchId === sketchId))
        result.push({ objectId: object.id, featureId: row.id, retained: sourceId !== object.sourceId });
    }
  }
  return result;
}
export function discardSketch(project: Project, sketchId: string): void {
  const sketch = project.sketchesById[sketchId];
  if (!sketch) throw new Error('Sketch no longer exists.');
  if (sketch.ownerId) unlockedObjectById(project, sketch.ownerId);
  if (sketchDependents(project, sketchId).length) throw new Error('This sketch has explicit dependents. Detach their profiles before discarding it.');
  delete project.sketchesById[sketchId];
}
export function sketchPrimitive(project: Project, sketchId: string, kind: 'extrude' | 'revolve', dimension: number): CadPrimitive {
  const sketch = project.sketchesById[sketchId];
  if (!sketch) throw new Error('Sketch no longer exists.');
  const base = kind === 'extrude'
    ? { kind, sketchId, depth: dimension, profile: [] }
    : { kind, sketchId, angle: dimension, profile: [] };
  return bindSketchGeometry(base, sketch.geometry);
}
export interface PreparedSketchEdit { sketchId: string; dependents: number }
const edits = new WeakMap<PreparedSketchEdit, { input: Project; result: Project }>();
export async function prepareSketchEdit(project: Project, sketchId: string, geometry: SketchGeometry, name: string, signal?: AbortSignal): Promise<PreparedSketchEdit> {
  const existing = project.sketchesById[sketchId];
  if (!existing) throw new Error('Sketch no longer exists.');
  validateSketchGeometry(geometry);
  if (existing.ownerId) unlockedObjectById(project, existing.ownerId);
  const dependents = sketchDependents(project, sketchId);
  if (dependents.some(d => d.retained)) throw new Error('This sketch is captured by retained Boolean construction. Make an independent sketch copy; retained inputs cannot be rewritten.');
  let working = { ...project, sketchesById: { ...project.sketchesById, [sketchId]: { ...existing, name: name.trim(), geometry: cloneDocument(geometry) } } };
  validateSketchDefinition(working.sketchesById[sketchId], working);
  for (const { objectId, featureId } of dependents) {
    if (signal?.aborted) throw new Error('CANCELLED: sketch rebuild was not committed.');
    const source = working.geometrySourcesById[working.objectsById[objectId].sourceId!];
    if (source.type !== 'cad') throw new Error('Sketch dependent is no longer CAD.');
    const row = source.history.find(row => row.id === featureId)!;
    const primitive = sketchPrimitives(row.feature)[0], replacement = bindSketchGeometry(primitive, geometry);
    const feature = row.feature.kind === 'boolean' ? { ...row.feature, tool: replacement } : replacement;
    try {
      const prepared = await prepareCadHistoryEdit(working, objectId, featureId, feature, signal);
      working = preparedCadProject(prepared);
    } catch (error) {
      if (error instanceof CadRepairRequired) {
        discardCadRepair(error.details.repairToken);
        throw new Error(`Dependent ${objectId}, feature ${error.details.featureId} requires explicit boundary repair. No sketch or body changed. Make an independent copy instead.`, { cause: error });
      }
      throw error;
    }
  }
  if (signal?.aborted) throw new Error('CANCELLED: sketch rebuild was not committed.');
  const issues = validateProject(working);
  if (issues.length) throw new Error(issues.map(issue => issue.message).join('; '));
  packageDocument(working);
  const prepared = { sketchId, dependents: new Set(dependents.map(d => d.objectId)).size };
  edits.set(prepared, { input: project, result: working });
  return prepared;
}
export function commitSketchEdit(store: EditorStore, prepared: PreparedSketchEdit): void {
  const transaction = edits.get(prepared);
  if (!transaction) throw new Error('Not an authorized sketch preparation.');
  if (store.getSnapshot().project !== transaction.input) throw new Error('STALE: document changed during sketch rebuild.');
  store.execute('Edit saved sketch and explicit dependents', draft => {
    Object.assign(draft, cloneDocument(transaction.result));
  });
  edits.delete(prepared);
}
export { assertSketchBindings };

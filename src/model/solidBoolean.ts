import { Matrix4 } from 'three';
import { evaluateEditingSource } from '../geometry/editing';
import { packageDocument } from '../io/projectBudgets';
import { evaluateSolidJob } from '../solid/jobs';
import { GENERAL_SOLID_LIMITS, inspectSolidMesh, SOLID_KERNEL, SOLID_POLICY, SolidCoplanarError, type SolidEvaluation, type SolidOperand, type SolidOperation } from '../solid/kernel';
import { refreshSolidFingerprints } from '../solid/source';
import { deleteObject } from './commands';
import { cloneDocument, insertObject, newId, objectById, unlockedObjectById } from './helpers';
import { sourceGraphIds } from './source-usage';
import type { EditorStore } from './store';
import { worldMatrix } from './transforms';
import type { PrimitiveSource, Project, SceneObject, SolidBooleanSource } from './types';
import { validateProject } from './validation';

export interface SolidBooleanOptions {
  operation: SolidOperation; keepTools?: boolean; output?: 'modify' | 'new'; resultName?: string;
  generatedMaterialId?: string; metersPerTile?: number;
  primitiveTool?: Omit<PrimitiveSource, 'id' | 'type'> & { matrix: number[] };
}
export interface PreparedSolidBoolean {
  requestId: string; targetObjectId: string; toolObjectIds: string[]; operation: SolidOperation;
  evaluation: SolidEvaluation; package: { values: number; jsonBytes: number };
  timing: { captureMs: number; roundTripMs: number; candidateMs: number; commitMs?: number };
}
type Transaction = { input: Project; additions: Project['geometrySourcesById']; resultObject: SceneObject; consume: string[]; options: SolidBooleanOptions;
  materials: Project['materialsById']; assets: Project['assetsById'] };
const transactions = new WeakMap<PreparedSolidBoolean, Transaction>();
const identity = new Matrix4().elements;
export function coplanarError(error: unknown): SolidCoplanarError | undefined {
  for (let i = 0; i < 8 && error; i++, error = (error as { cause?: unknown }).cause) {
    if (error instanceof SolidCoplanarError || (error as { code?: unknown }).code === 'PRECISION_COPLANAR') return error as SolidCoplanarError;
  }
}

function body(project: Project, id: string, writable = false): SceneObject {
  const object = writable ? unlockedObjectById(project, id) : objectById(project, id);
  if (object.kind !== 'mesh' || object.childIds.length || !object.sourceId) throw new Error(`BODY ${object.name}: choose a leaf physical mesh, not a semantic node.`);
  if (object.skin) throw new Error(`SKIN ${object.name}: use an explicit unskinned snapshot instead.`);
  return object;
}
export function rigidFrame(project: Project, object: SceneObject): string {
  let parent = object.parentId, module: string | undefined, joint: string | undefined;
  const visited = new Set<string>();
  while (parent !== null) {
    if (visited.has(parent)) throw new Error('HIERARCHY_CYCLE: cannot resolve operating frame.');
    visited.add(parent);
    const ancestor = objectById(project, parent);
    if (!joint && ancestor.kind === 'joint') joint = parent;
    if (!module && ancestor.kind === 'module') module = parent;
    parent = ancestor.parentId;
  }
  return `${module ?? 'static'}:${joint ?? 'rigid'}`;
}
export function geometryProtected(project: Project, id: string): void {
  for (const mechanism of Object.values(project.mechanismsById)) {
    if (mechanism.anchors.some(anchor => anchor.objectId === id) ||
        mechanism.clearance.some(rule => rule.a.objectId === id || rule.b.objectId === id || rule.frame.objectId === id)) {
      throw new Error(`MECHANISM: ${id} participates in calibrated anchors/clearance; detach/recalibrate explicitly before changing geometry.`);
    }
  }
}
function canConsume(project: Project, id: string): void {
  body(project, id, true); geometryProtected(project, id);
  for (const object of Object.values(project.objectsById)) {
    if (object.connector?.connectionPoints.some(point => point.physicalObjectId === id) ||
        object.skin?.jointIds.includes(id)) throw new Error(`REFERENCE: ${id} is a protected physical binding; Keep Tools is required.`);
  }
}
function candidateProject(input: Project, additions: Project['geometrySourcesById'], resultObject: SceneObject, consume: string[],
  materials: Project['materialsById'] = {}, assets: Project['assetsById'] = {}): Project {
  const candidate = cloneDocument(input);
  Object.assign(candidate.geometrySourcesById, cloneDocument(additions));
  Object.assign(candidate.materialsById, cloneDocument(materials)); Object.assign(candidate.assetsById, cloneDocument(assets));
  if (candidate.objectsById[resultObject.id]) candidate.objectsById[resultObject.id] = cloneDocument(resultObject);
  else insertObject(candidate, cloneDocument(resultObject));
  consume.forEach(id => deleteObject(candidate, id));
  const issues = validateProject(candidate);
  if (issues.length) throw new Error(`CANDIDATE: ${issues.slice(0, 8).map(issue => issue.message).join('; ')}`);
  return candidate;
}
export function inspectSolidBody(project: Project, objectId: string) {
  const object = body(project, objectId);
  const info = inspectSolidMesh(evaluateEditingSource(object.sourceId!, project.geometrySourcesById));
  return { objectId, sourceId: object.sourceId!, name: object.name, ...info, frame: rigidFrame(project, object) };
}
function makeSource(id: string, target: SceneObject, tools: SolidBooleanSource['tools'], options: SolidBooleanOptions): SolidBooleanSource {
  return {
    id, type: 'solidBoolean', version: 1, operation: options.operation, targetSourceId: target.sourceId!,
    targetLabel: target.name, ...(target.materialId ? { targetMaterialId: target.materialId } : {}),
    tools, ...(options.generatedMaterialId ? { generatedMaterialId: options.generatedMaterialId } : {}),
    metersPerTile: options.metersPerTile ?? .01, kernel: SOLID_KERNEL, policy: SOLID_POLICY,
    materialSnapshots: {}, inputFingerprint: '', resultFingerprint: '', evaluated: null!,
  };
}
async function evaluateRecord(requestId: string, source: SolidBooleanSource, sources: Project['geometrySourcesById'], signal?: AbortSignal,
  onStage?: (stage: string) => void): Promise<SolidEvaluation> {
  const boundary = (id: string) => {
    const mesh = evaluateEditingSource(id, sources);
    return { ...mesh, faces: mesh.faces.map(face => face.materialId && source.materialSnapshots[face.materialId] ?
      { ...face, materialId: source.materialSnapshots[face.materialId] } : face) };
  };
  const operands: SolidOperand[] = [
    { mesh: boundary(source.targetSourceId), matrix: [...identity], materialId: source.targetMaterialId, label: source.targetLabel },
    ...source.tools.map(tool => ({ mesh: boundary(tool.sourceId), matrix: tool.matrix, materialId: tool.materialId, label: tool.label })),
  ];
  const result = await evaluateSolidJob(requestId, {
    id: `${source.id}:mesh`, operation: source.operation, operands,
    generatedMaterialId: source.generatedMaterialId, metersPerTile: source.metersPerTile, cleanup: source.policy >= 2,
  }, signal, onStage);
  if (result.mesh) { source.evaluated = result.mesh; refreshSolidFingerprints(source, sources); }
  return result;
}
function snapshotMaterials(project: Project, source: SolidBooleanSource, sources: Project['geometrySourcesById']) {
  const materials: Project['materialsById'] = {}, assets: Project['assetsById'] = {};
  const assetIds = new Map<string, string>();
  const snapshot = (id: string): string => {
    if (source.materialSnapshots[id]) return source.materialSnapshots[id];
    const original = project.materialsById[id];
    if (!original) throw new Error(`MATERIAL: missing ${id}.`);
    const copy = cloneDocument(original); copy.id = newId(); copy.name = `${original.name} (Boolean snapshot)`;
    for (const slot of ['baseColorAssetId', 'normalAssetId'] as const) if (copy[slot]) {
      const old = copy[slot]!;
      if (!assetIds.has(old)) {
        const asset = project.assetsById[old];
        if (!asset) throw new Error(`ASSET: missing ${old}.`);
        const id = newId(); assetIds.set(old, id); assets[id] = { ...cloneDocument(asset), id };
      }
      copy[slot] = assetIds.get(old)!;
    }
    materials[copy.id] = copy; source.materialSnapshots[id] = copy.id; return copy.id;
  };
  source.materialSnapshots = {};
  for (const id of [source.targetSourceId, ...source.tools.map(tool => tool.sourceId)]) {
    for (const face of evaluateEditingSource(id, sources).faces) if (face.materialId) snapshot(face.materialId);
  }
  if (source.targetMaterialId) source.targetMaterialId = snapshot(source.targetMaterialId);
  if (source.generatedMaterialId) source.generatedMaterialId = snapshot(source.generatedMaterialId);
  source.tools.forEach(tool => { if (tool.materialId) tool.materialId = snapshot(tool.materialId); });
  return { materials, assets };
}
export async function prepareSolidBoolean(project: Project, targetObjectId: string, toolObjectIds: string[], options: SolidBooleanOptions,
  requestId = newId(), signal?: AbortSignal, onStage?: (stage: string) => void): Promise<PreparedSolidBoolean> {
  const captureStart = performance.now(); onStage?.('Capturing immutable operands');
  if (!options || !['union', 'subtract', 'intersect'].includes(options.operation)) throw new Error('OPERATION: use union, subtract or intersect.');
  if (options.output !== undefined && !['modify', 'new'].includes(options.output)) throw new Error('OUTPUT: use modify or new.');
  if (options.keepTools !== undefined && typeof options.keepTools !== 'boolean') throw new Error('KEEP_TOOLS: must be boolean.');
  if (!Array.isArray(toolObjectIds) || new Set(toolObjectIds).size !== toolObjectIds.length ||
      toolObjectIds.includes(targetObjectId) || toolObjectIds.length + Number(!!options.primitiveTool) > GENERAL_SOLID_LIMITS.tools) {
    throw new Error('TOOLS: target-as-tool, duplicate tools or too many tools.');
  }
  if (!toolObjectIds.length && !options.primitiveTool) throw new Error('TOOLS: choose at least one tool.');
  const target = body(project, targetObjectId, true);
  if (options.output !== 'new') geometryProtected(project, targetObjectId);
  const inverse = worldMatrix(project, targetObjectId).invert();
  const tools: SolidBooleanSource['tools'] = toolObjectIds.map(id => {
    const tool = body(project, id);
    if (rigidFrame(project, tool) !== rigidFrame(project, target)) throw new Error(`FRAME ${tool.name}: independent module/joint ownership; bake an explicit static snapshot first.`);
    if (options.keepTools === false) canConsume(project, id);
    return { sourceId: tool.sourceId!, matrix: inverse.clone().multiply(worldMatrix(project, id)).elements,
      label: tool.name, ...(tool.materialId ? { materialId: tool.materialId } : {}) };
  });
  const additions: Project['geometrySourcesById'] = {};
  if (options.primitiveTool) {
    const { matrix, ...settings } = options.primitiveTool, id = newId();
    additions[id] = { id, type: 'primitive', ...cloneDocument(settings) };
    tools.push({ sourceId: id, matrix: cloneDocument(matrix), label: `Primitive ${settings.primitive}` });
  }
  const source = makeSource(newId(), target, tools, options);
  const sources = { ...project.geometrySourcesById, ...additions };
  const { materials, assets } = snapshotMaterials(project, source, sources);
  const jobStart = performance.now(), captureMs = jobStart - captureStart;
  const evaluation = await evaluateRecord(requestId, source, sources, signal, onStage);
  const roundTripMs = performance.now() - jobStart;
  const prepared: PreparedSolidBoolean = { requestId, targetObjectId, toolObjectIds: [...toolObjectIds],
    operation: options.operation, evaluation, package: { values: 0, jsonBytes: 0 },
    timing: { captureMs, roundTripMs, candidateMs: 0 } };
  if (evaluation.status !== 'valid') return prepared;
  additions[source.id] = source;
  const resultObject = cloneDocument(target);
  resultObject.sourceId = source.id; delete resultObject.connectorHousing;
  if (options.output === 'new') {
    resultObject.id = newId(); resultObject.name = options.resultName?.trim() || `${target.name} ${options.operation}`;
    delete resultObject.skin;
  }
  const consume = options.keepTools === false ? [...toolObjectIds] : [];
  onStage?.('Validating transaction and native package budgets');
  const candidateStart = performance.now(), candidate = candidateProject(project, additions, resultObject, consume, materials, assets), packed = packageDocument(candidate);
  prepared.timing.candidateMs = performance.now() - candidateStart;
  prepared.package = { values: packed.values, jsonBytes: packed.jsonBytes };
  transactions.set(prepared, { input: project, additions: cloneDocument(additions), resultObject, consume, options: cloneDocument(options), materials, assets });
  return prepared;
}
export function commitPreparedSolidBoolean(store: EditorStore, prepared: PreparedSolidBoolean): string | null {
  store.assertWritable();
  if (prepared.evaluation.status === 'empty') throw new Error('EMPTY: no solid volume; target was not removed.');
  if (prepared.evaluation.status === 'noop') return null;
  const transaction = transactions.get(prepared);
  if (!transaction) throw new Error('PREPARED: result is not an authorized prepared transaction.');
  if (store.getSnapshot().project !== transaction.input) throw new Error('STALE_REVISION: document changed; refresh Boolean evaluation.');
  const { input, additions, resultObject, consume, materials, assets } = transaction;
  body(input, prepared.targetObjectId, true);
  consume.forEach(id => canConsume(input, id));
  const commitStart = performance.now();
  store.execute('Solid Boolean', draft => {
    Object.assign(draft.geometrySourcesById, cloneDocument(additions));
    Object.assign(draft.materialsById, cloneDocument(materials)); Object.assign(draft.assetsById, cloneDocument(assets));
    if (draft.objectsById[resultObject.id]) draft.objectsById[resultObject.id] = cloneDocument(resultObject);
    else insertObject(draft, cloneDocument(resultObject));
    consume.forEach(id => deleteObject(draft, id));
  });
  prepared.timing.commitMs = performance.now() - commitStart;
  transactions.delete(prepared);
  return resultObject.id;
}
export function solidBooleanHistory(project: Project, resultObjectId: string): SolidBooleanSource[] {
  let id = body(project, resultObjectId).sourceId!;
  const history: SolidBooleanSource[] = [], seen = new Set<string>();
  while (project.geometrySourcesById[id]?.type === 'solidBoolean') {
    if (seen.has(id)) throw new Error('SOURCE_CYCLE: history is cyclic.');
    seen.add(id);
    const source = project.geometrySourcesById[id] as SolidBooleanSource;
    history.unshift(source); id = source.targetSourceId;
  }
  return history;
}
export interface SolidBooleanChanges {
  operation?: SolidOperation; toolObjectIds?: string[]; generatedMaterialId?: string; metersPerTile?: number;
  tools?: { matrix?: number[]; primitive?: Omit<PrimitiveSource, 'id' | 'type'> }[];
}
/** Copy-on-write rebuild: a failed downstream feature never rewrites the old chain. */
export async function prepareSolidBooleanEdit(project: Project, resultObjectId: string, operationId: string, changes: SolidBooleanChanges,
  requestId = newId(), signal?: AbortSignal, onStage?: (stage: string) => void): Promise<PreparedSolidBoolean> {
  const captureStart = performance.now(); onStage?.('Capturing retained history');
  const target = body(project, resultObjectId, true); geometryProtected(project, resultObjectId);
  const history = solidBooleanHistory(project, resultObjectId), index = history.findIndex(source => source.id === operationId);
  if (index < 0) throw new Error('HISTORY: operation is not in this result chain.');
  const additions: Project['geometrySourcesById'] = {}, sources = { ...project.geometrySourcesById };
  const materials: Project['materialsById'] = {}, assets: Project['assetsById'] = {};
  let previousId = history[index].targetSourceId, evaluation: SolidEvaluation | undefined;
  for (let i = index; i < history.length; i++) {
    const source = cloneDocument(history[i]); source.id = newId(); source.targetSourceId = previousId; source.policy = SOLID_POLICY;
    if (i === index) {
      if (changes.operation !== undefined) source.operation = changes.operation;
      if (changes.generatedMaterialId !== undefined) source.generatedMaterialId = changes.generatedMaterialId || undefined;
      if (changes.metersPerTile !== undefined) source.metersPerTile = changes.metersPerTile;
      if (changes.toolObjectIds) {
        if (!changes.toolObjectIds.length || new Set(changes.toolObjectIds).size !== changes.toolObjectIds.length || changes.toolObjectIds.includes(resultObjectId)) throw new Error('TOOLS: invalid history replacement tools.');
        const inverse = worldMatrix(project, resultObjectId).invert();
        source.tools = changes.toolObjectIds.map(id => {
          const tool = body(project, id);
          if (rigidFrame(project, tool) !== rigidFrame(project, target)) throw new Error('FRAME: replacement tool is in an independent rigid frame.');
          if (sourceGraphIds(project, tool.sourceId!).has(history[i].id)) throw new Error('HISTORY: result-dependent replacement tool would form a recursive feature.');
          return { sourceId: tool.sourceId!, label: tool.name, matrix: inverse.clone().multiply(worldMatrix(project, id)).elements,
            ...(tool.materialId ? { materialId: tool.materialId } : {}) };
        });
      }
      const snapshots = snapshotMaterials({ ...project, materialsById: { ...project.materialsById, ...materials },
        assetsById: { ...project.assetsById, ...assets } }, source, sources);
      Object.assign(materials, snapshots.materials); Object.assign(assets, snapshots.assets);
      if (changes.tools) {
        if (changes.tools.length !== source.tools.length) throw new Error('TOOLS: parameter edits must match retained tool count.');
        source.tools.forEach((tool, ti) => {
          const change = changes.tools![ti];
          if (change.matrix) tool.matrix = cloneDocument(change.matrix);
          if (change.primitive) {
            const old = sources[tool.sourceId];
            if (old.type !== 'primitive') throw new Error('HISTORY: shape parameters require a retained primitive tool.');
            const id = newId();
            additions[id] = sources[id] = { ...cloneDocument(change.primitive), id, type: 'primitive' }; tool.sourceId = id;
          }
        });
      }
    }
    try { evaluation = await evaluateRecord(requestId, source, sources, signal, onStage); }
    catch (error) { throw new Error(`HISTORY feature ${history[i].id}: ${error instanceof Error ? error.message : error}`, { cause: error }); }
    if (!evaluation.mesh || evaluation.status === 'empty') throw new Error(`HISTORY feature ${history[i].id}: empty result; previous chain preserved.`);
    additions[source.id] = sources[source.id] = source; previousId = source.id;
  }
  const resultObject = { ...cloneDocument(target), sourceId: previousId }; delete resultObject.connectorHousing;
  onStage?.('Validating rebuilt chain and native package budgets');
  const candidateStart = performance.now(), candidate = candidateProject(project, additions, resultObject, [], materials, assets), packed = packageDocument(candidate);
  const prepared: PreparedSolidBoolean = { requestId, targetObjectId: resultObjectId, toolObjectIds: changes.toolObjectIds ?? [],
    operation: changes.operation ?? history[index].operation, evaluation: { ...evaluation!, status: 'valid' },
    package: { values: packed.values, jsonBytes: packed.jsonBytes },
    timing: { captureMs: 0, roundTripMs: candidateStart - captureStart, candidateMs: performance.now() - candidateStart } };
  transactions.set(prepared, { input: project, additions, resultObject, consume: [], options: { operation: prepared.operation }, materials, assets });
  return prepared;
}

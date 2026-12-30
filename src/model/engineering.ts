import { plateExpressions, plateSketch } from '../engineering/plate';
import { engineeringInput } from '../engineering/schema';
import { evaluateExpression, expressionLimits } from '../engineering/expression';
import type { EngineeringDefinition, EngineeringExpression, EngineeringParameter, FeatureProperty } from '../engineering/types';
import type { CadFeature, CadSketch } from '../cad/types';
import { runSketchSolve } from '../cad/constraintJobs';
import { CadRepairRequired, discardCadRepair, prepareCadHistoryEdit, preparedCadProject } from './cad';
import { bindSketchGeometry, sketchPrimitives, sketchSignature } from './sketchGeometry';
import { cloneDocument, unlockedObjectById } from './helpers';
import { sourceGraphIds } from './source-usage';
import { validateProject } from './validation';
import { packageDocument } from '../io/projectBudgets';
import type { EditorStore } from './store';
import type { Project } from './types';

export function engineeringDefinition(project: Pick<Project, 'engineering'>): EngineeringDefinition {
  return project.engineering ?? { version: 1, parametersById: {}, bindings: [] };
}
export function resolveEngineering(input: EngineeringDefinition): EngineeringDefinition {
  const parsed = engineeringInput.parse(input), byName = new Map<string, EngineeringParameter>();
  for (const [id, parameter] of Object.entries(parsed.parametersById)) {
    if (parameter.id !== id || byName.has(parameter.name)) throw new Error('Parameter IDs and globally unique names must match their definitions.');
    byName.set(parameter.name, parameter);
  }
  const active = new Set<string>(), evaluated = new Map<string, EngineeringParameter>();
  const resolve = (name: string): EngineeringParameter => {
    const parameter = byName.get(name);
    if (!parameter) throw new Error(`Undefined parameter: ${name}.`);
    const previous = evaluated.get(parameter.id);
    if (previous) return previous;
    if (active.has(parameter.id)) throw new Error(`Cyclic parameter dependency: ${[...active].map(id => parsed.parametersById[id].name).join(' -> ')} -> ${name}.`);
    if (active.size >= expressionLimits.parameters) throw new Error('Parameter dependency depth exceeds the project limit.');
    active.add(parameter.id);
    const expression = evaluateExpression(parameter.expression.text, parameter.expression.dimension, dependency => {
      const p = resolve(dependency); return { id: p.id, value: p.expression.value, dimension: p.expression.dimension };
    });
    active.delete(parameter.id);
    const result = { ...parameter, expression }; evaluated.set(parameter.id, result); return result;
  };
  for (const parameter of byName.values()) resolve(parameter.name);
  const parametersById = Object.fromEntries([...evaluated].map(([id, value]) => [id, value]));
  const environment = parameterEnvironment({ version: 1, parametersById, bindings: [] });
  for (const b of parsed.bindings) if (b.plate) {
    if (b.property !== 'depth') throw new Error('A plate sketch requires an extrusion depth binding.');
    for (const e of plateExpressions(b.plate)) Object.assign(e, evaluateExpression(e.text,'length',environment));
  }
  const bindings = parsed.bindings.map(binding => ({ ...binding,
    expression: evaluateExpression(binding.expression.text, featureDimension(binding.property), environment) }));
  const ids = new Set<string>(), targets = new Set<string>();
  for (const binding of bindings) {
    const target = `${binding.objectId}/${binding.featureId}/${binding.property}`;
    if (ids.has(binding.id) || targets.has(target)) throw new Error('Expression binding IDs/feature properties must be unique.');
    ids.add(binding.id); targets.add(target);
  }
  return { version: 1, parametersById, bindings };
}
export function parameterEnvironment(definition: EngineeringDefinition) {
  const names = new Map(Object.values(definition.parametersById).map(p => [p.name, p]));
  return (name: string) => {
    const parameter = names.get(name);
    if (!parameter) throw new Error(`Undefined parameter: ${name}.`);
    return { id: parameter.id, dimension: parameter.expression.dimension, value: parameter.expression.value };
  };
}
export const featureDimension = (property: FeatureProperty) => property.endsWith('angle') ? 'angle' as const : 'length' as const;
export function featureValue(feature: CadFeature, property: FeatureProperty, value?: number): number {
  const parts = property.split('.'), tool = parts[0] === 'tool';
  const primitive = tool ? feature.kind === 'boolean' ? feature.tool : undefined : feature;
  if (!primitive) throw new Error('This feature has no analytic tool to bind.');
  const key = parts[tool ? 1 : 0];
  if (key === 'dimensions') {
    if (primitive.kind !== 'box') throw new Error('Dimension axes require an analytic Box feature.');
    const axis = ['x', 'y', 'z'].indexOf(parts[1]);
    if (axis < 0) throw new Error('Choose a supported Box dimension axis.');
    if (value !== undefined) primitive.dimensions[axis] = value;
    return primitive.dimensions[axis];
  }
  if (key === 'radius' && (primitive.kind === 'cylinder' || primitive.kind === 'fillet' || primitive.kind === 'chamfer')) {
    if (value !== undefined) primitive.radius = value; return primitive.radius;
  }
  if (key === 'height' && primitive.kind === 'cylinder') { if (value !== undefined) primitive.height = value; return primitive.height; }
  if (key === 'depth' && primitive.kind === 'extrude') { if (value !== undefined) primitive.depth = value; return primitive.depth; }
  if (key === 'angle' && primitive.kind === 'revolve') {
    if (value !== undefined) primitive.angle = value * 180 / Math.PI;
    return primitive.angle * Math.PI / 180;
  }
  if (key === 'distance' && primitive.kind === 'face-extrude') { if (value !== undefined) primitive.distance = value; return primitive.distance; }
  throw new Error(`Feature ${feature.kind} does not support binding ${property}.`);
}
function sameExpression(a: EngineeringExpression, b: EngineeringExpression): boolean {
  return a.text === b.text && a.dimension === b.dimension && sketchSignature(a.references) === sketchSignature(b.references) &&
    Math.abs(a.value - b.value) <= Math.max(1e-14, Math.abs(b.value) * 1e-12);
}
type EngineeringProject = Pick<Project, 'objectsById' | 'geometrySourcesById' | 'sketchesById' | 'engineering'>;
export function validateEngineeringProject(project: EngineeringProject): void {
  const original = engineeringDefinition(project), evaluated = resolveEngineering(original), environment = parameterEnvironment(evaluated);
  for (const parameter of Object.values(original.parametersById)) {
    if (parameter.ownerId !== null && !['module', 'assembly'].includes(project.objectsById[parameter.ownerId]?.kind))
      throw new Error('Parameter owner must be the project, a component or an assembly.');
    if (!sameExpression(parameter.expression, evaluated.parametersById[parameter.id].expression))
      throw new Error(`Parameter ${parameter.name} has stale evaluated values or references.`);
  }
  for (const binding of original.bindings) {
    const normalized = evaluated.bindings.find(value => value.id === binding.id)!;
    const object = project.objectsById[binding.objectId], source = object?.sourceId ? project.geometrySourcesById[object.sourceId] : undefined;
    const feature = source?.type === 'cad' ? source.history.find(row => row.id === binding.featureId)?.feature : undefined;
    if (!feature) throw new Error(`Bound CAD feature ${binding.featureId} is no longer live. Detach its expression before deleting or retaining the body.`);
    if (normalized.plate) {
      if (feature.kind !== 'extrude' || (feature.direction ?? 'positive') !== 'positive' ||
          (feature.endScale ?? 1) !== 1 || (feature.tiltAngle ?? 0) !== 0)
        throw new Error('Repair or detach plate extrusion ' + binding.featureId + ' before changing its direction or taper.');
      if (feature.sketchId || sketchSignature(normalized.plate)!==sketchSignature(binding.plate) ||
        sketchSignature(feature.sketch)!==sketchSignature(plateSketch(normalized.plate,normalized.expression.value)))
        throw new Error('Bound sketch '+binding.featureId+' differs from its binding. Repair or detach it first.');
    }
    const value = featureValue(feature, binding.property);
    if (!sameExpression(binding.expression, normalized.expression) || Math.abs(value - normalized.expression.value) > Math.max(1e-14, Math.abs(value) * 1e-12))
      throw new Error(`Bound ${binding.property} differs from its stored expression. Edit or detach it in Parameters, not as an independent numeric value.`);
  }
  const checkSketch = (sketch: CadSketch | undefined) => {
    for (const constraint of sketch?.constraints ?? []) if ('expression' in constraint) {
      const expression = evaluateExpression(constraint.expression.text, constraint.kind === 'angle' ? 'angle' : 'length', environment);
      if (!sameExpression(constraint.expression, expression)) throw new Error(`Constraint ${constraint.id} has stale parameter values/references.`);
    }
  };
  for (const sketch of Object.values(project.sketchesById)) if (sketch.geometry.kind === 'exact-cad') checkSketch(sketch.geometry.sketch);
  const visited = new Set<string>();
  for (const object of Object.values(project.objectsById)) if (object.sourceId) for (const id of sourceGraphIds(project, object.sourceId)) {
    if (visited.has(id)) continue; visited.add(id);
    const source = project.geometrySourcesById[id];
    if (source.type === 'cad') source.history.forEach(row => sketchPrimitives(row.feature).forEach(p => checkSketch(p.sketch)));
  }
}
const preparations = new WeakMap<object, { input: Project; result: Project }>();
export interface PreparedEngineeringEdit { rebuiltBodies: number; affectedObjectIds:string[] }
export async function prepareEngineeringEdit(project: Project, definition: EngineeringDefinition, signal?: AbortSignal): Promise<PreparedEngineeringEdit> {
  const engineering = resolveEngineering(definition), original = engineeringDefinition(project), environment = parameterEnvironment(engineering);
  for (const parameter of [...Object.values(original.parametersById), ...Object.values(engineering.parametersById)]) {
    const old = original.parametersById[parameter.id], next = engineering.parametersById[parameter.id];
    if (sketchSignature(old) !== sketchSignature(next) && parameter.ownerId) unlockedObjectById(project, parameter.ownerId);
  }
  let working: Project = { ...project, engineering, sketchesById: { ...project.sketchesById } };
  const cancelled = () => { if (signal?.aborted) throw new Error('CANCELLED: engineering rebuild cancelled without changing the document.'); };
  const resolveSketch = async (input: CadSketch): Promise<CadSketch> => {
    const sketch = cloneDocument(input);
    for (const constraint of sketch.constraints ?? []) if ('expression' in constraint)
      constraint.expression = evaluateExpression(constraint.expression.text, constraint.kind === 'angle' ? 'angle' : 'length', environment);
    if (sketchSignature(sketch) === sketchSignature(input)) return input;
    cancelled();
    return (await runSketchSolve(sketch, signal)).sketch;
  };
  cancelled();
  for (const sketch of Object.values(project.sketchesById)) if (sketch.geometry.kind === 'exact-cad') {
    const solved = await resolveSketch(sketch.geometry.sketch);
    if (solved !== sketch.geometry.sketch) {
      if (sketch.ownerId) unlockedObjectById(project, sketch.ownerId);
      working.sketchesById[sketch.id] = { ...sketch, geometry: { kind: 'exact-cad', sketch: solved } };
    }
  }
  const rebuilt = new Set<string>();
  for (const object of Object.values(project.objectsById)) if (object.sourceId) {
    const source = project.geometrySourcesById[object.sourceId];
    for (const sourceId of sourceGraphIds(project, object.sourceId)) {
      const retained = project.geometrySourcesById[sourceId];
      if (sourceId === object.sourceId || retained.type !== 'cad') continue;
      for (const row of retained.history) for (const primitive of sketchPrimitives(row.feature)) {
        const linked = primitive.sketchId && working.sketchesById[primitive.sketchId];
        if (linked && sketchSignature(linked) !== sketchSignature(project.sketchesById[linked.id]) ||
            primitive.sketch && sketchSignature(await resolveSketch(primitive.sketch)) !== sketchSignature(primitive.sketch))
          throw new Error('A changed parameter is captured by retained Boolean construction. Make an independent component/profile copy; retained inputs cannot be silently rewritten.');
      }
    }
    if (source.type !== 'cad') continue;
    const replacements = new Map<string, CadFeature>();
    for (const originalRow of source.history) {
      cancelled();
      const currentSource = working.geometrySourcesById[working.objectsById[object.id].sourceId!];
      if (currentSource.type !== 'cad') throw new Error('Engineering dependent is no longer CAD.');
      const currentRow = currentSource.history.find(row => row.id === originalRow.id)!;
      const feature = cloneDocument(currentRow.feature);
      for (const primitive of sketchPrimitives(feature)) {
        if (primitive.sketchId) {
          const definition = working.sketchesById[primitive.sketchId];
          if (!definition) throw new Error('A bound feature references a missing completed sketch.');
          Object.assign(primitive, bindSketchGeometry(primitive, definition.geometry));
        } else if (primitive.sketch) primitive.sketch = await resolveSketch(primitive.sketch);
      }
      for (const binding of engineering.bindings.filter(b => b.objectId === object.id && b.featureId === originalRow.id)) {
        featureValue(feature, binding.property, binding.expression.value);
        if (binding.plate && feature.kind==='extrude') feature.sketch=plateSketch(binding.plate,feature.depth);
      }
      if (sketchSignature(feature) === sketchSignature(currentRow.feature)) continue;
      replacements.set(originalRow.id, feature);
    }
    if (replacements.size) {
      try {
        const [id, feature] = replacements.entries().next().value!;
        working = preparedCadProject(await prepareCadHistoryEdit(working, object.id, id, feature, signal, { waitForIdle: true, replacements }));
        rebuilt.add(object.id);
      } catch (error) {
        if (error instanceof CadRepairRequired) {
          discardCadRepair(error.details.repairToken);
          throw new Error(`Parameter rebuild requires explicit repair at feature ${error.details.featureId}. No parameters, sketches or bodies changed; detach the binding or use an independent copy.`, { cause: error });
        }
        throw error;
      }
    }
  }
  cancelled();
  const issues = validateProject(working);
  if (issues.length) throw new Error(issues.map(issue => issue.message).join('; '));
  packageDocument(working);
  const result = { rebuiltBodies: rebuilt.size, affectedObjectIds:[...rebuilt] };
  preparations.set(result, { input: project, result: working });
  return result;
}
export function commitEngineeringEdit(store: EditorStore, prepared: PreparedEngineeringEdit): void {
  const transaction = preparations.get(prepared);
  if (!transaction) throw new Error('Not an authorized engineering preparation.');
  if (store.getSnapshot().project !== transaction.input) throw new Error('STALE: document changed during parameter/constraint rebuild.');
  store.execute('Edit parameters and dependent features', draft => Object.assign(draft, cloneDocument(transaction.result)));
  preparations.delete(prepared);
}

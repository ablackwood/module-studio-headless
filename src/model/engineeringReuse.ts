import { plateExpressions } from '../engineering/plate';
import type { EngineeringDefinition, EngineeringExpression } from '../engineering/types';
import { renameExpression } from '../engineering/expression';
import type { Project } from './types';
import { cloneDocument } from './helpers';
import { sourceGraphIds } from './source-usage';
import { sketchPrimitives } from './sketchGeometry';

type Subset = Pick<Project, 'objectsById' | 'geometrySourcesById' | 'sketchesById'>;
export function visitEngineeringExpressions(subset: Subset, visit: (expression: EngineeringExpression) => void): void {
  const seen = new WeakSet<EngineeringExpression>();
  const expression = (value: EngineeringExpression) => { if (!seen.has(value)) { seen.add(value); visit(value); } };
  const sketch = (value: import('../cad/types').CadSketch | undefined) => {
    for (const constraint of value?.constraints ?? []) if ('expression' in constraint) expression(constraint.expression);
  };
  for (const definition of Object.values(subset.sketchesById)) if (definition.geometry.kind === 'exact-cad') sketch(definition.geometry.sketch);
  const sources = new Set(Object.values(subset.objectsById).flatMap(object => object.sourceId ? [...sourceGraphIds(subset, object.sourceId)] : []));
  for (const id of sources) {
    const source = subset.geometrySourcesById[id];
    if (source.type === 'cad') source.history.forEach(row => sketchPrimitives(row.feature).forEach(p => sketch(p.sketch)));
  }
}
export function collectEngineering(project: Project, subset: Subset, wholeProject: boolean, detachOwners = false): EngineeringDefinition | undefined {
  if (!project.engineering) return undefined;
  const original = project.engineering, objects = new Set(Object.keys(subset.objectsById)), needed = new Set<string>();
  const bindings = cloneDocument(original.bindings.filter(binding => objects.has(binding.objectId)));
  const reference = (expression: EngineeringExpression) => expression.references.forEach(ref => needed.add(ref.id));
  for (const binding of bindings) {
    reference(binding.expression);
    if (binding.plate) plateExpressions(binding.plate).forEach(reference);
  }
  visitEngineeringExpressions(subset, reference);
  for (const parameter of Object.values(original.parametersById))
    if (parameter.ownerId ? objects.has(parameter.ownerId) : wholeProject) needed.add(parameter.id);
  const parametersById: EngineeringDefinition['parametersById'] = {};
  const add = (id: string) => {
    if (Object.hasOwn(parametersById, id)) return;
    const parameter = original.parametersById[id];
    if (!parameter) throw new Error('A retained expression references a missing parameter.');
    if (parameter.ownerId && !objects.has(parameter.ownerId) && !detachOwners)
      throw new Error(`Parameter ${parameter.name} belongs to another component. Include its owner or detach/make independent its dependent expressions before extraction/deletion.`);
    parametersById[id] = { ...cloneDocument(parameter), ...(detachOwners ? { ownerId: null } : {}) };
    parameter.expression.references.forEach(ref => add(ref.id));
  };
  needed.forEach(add);
  return { version: 1, parametersById, bindings };
}
export function remapImportedEngineering(target: Project, imported: Project, objectIds: Map<string, string>, fresh: () => string, ownerId: string | null) {
  const incoming = imported.engineering;
  if (!incoming) return undefined;
  const names = new Set(Object.values(target.engineering?.parametersById ?? {}).map(parameter => parameter.name));
  const renamed = new Map<string, string>(), ids = new Map(Object.keys(incoming.parametersById).map(id => [id, fresh()]));
  for (const parameter of Object.values(incoming.parametersById)) {
    let name = parameter.name;
    for (let suffix = 2; names.has(name); suffix++) name = `${parameter.name.slice(0, 40)}_${suffix}`;
    names.add(name); renamed.set(parameter.name, name);
  }
  const expressions = new WeakSet<EngineeringExpression>();
  const remap = (expression: EngineeringExpression) => {
    if (expressions.has(expression)) return; expressions.add(expression);
    expression.text = renameExpression(expression.text, renamed);
    expression.references = expression.references.map(ref => {
      const id = ids.get(ref.id), name = renamed.get(ref.name);
      if (!id || !name) throw new Error('Imported engineering dependency is not closed.');
      return { id, name };
    });
  };
  const parametersById: EngineeringDefinition['parametersById'] = {};
  for (const parameter of Object.values(incoming.parametersById)) {
    parameter.id = ids.get(parameter.id)!; parameter.name = renamed.get(parameter.name)!;
    parameter.ownerId = parameter.ownerId ? objectIds.get(parameter.ownerId)! : ownerId;
    remap(parameter.expression); parametersById[parameter.id] = parameter;
  }
  const bindings = incoming.bindings.map(binding => {
    binding.id = fresh(); binding.objectId = objectIds.get(binding.objectId)!; remap(binding.expression);
    if (binding.plate) plateExpressions(binding.plate).forEach(remap);
    return binding;
  });
  visitEngineeringExpressions(imported, remap);
  return { version: 1 as const, parametersById: { ...target.engineering?.parametersById, ...parametersById },
    bindings: [...target.engineering?.bindings ?? [], ...bindings] };
}

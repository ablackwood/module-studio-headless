import type { Project } from './types';
import type { EngineeringExpression } from '../engineering/types';
import { engineeringDefinition, prepareEngineeringEdit, resolveEngineering } from './engineering';
import { cloneDocument, objectById } from './helpers';
import { sketchPrimitives } from './sketchGeometry';
import { literal, PartError } from '../engineering/partSpec';
import { sourceGraphIds } from './source-usage';

const units = { length: 'm', angle: 'rad', area: 'm²', volume: 'm³', scalar: '1' };
export function inspectPart(project: Project, objectId: string) {
  const object = objectById(project, objectId);
  const owner = object.kind === 'mesh' ? object.parentId : object.id;
  const def = engineeringDefinition(project),
    params = Object.values(def.parametersById);
  const targets = new Map<string, Set<string>>(),
    foreign = new Set<string>();
  function mark(expression: EngineeringExpression, target: string, ownerId: string | null) {
    for (const ref of expression.references) {
      const used = targets.get(ref.id) ?? new Set<string>();
      if (used.has(target)) continue;
      used.add(target);
      targets.set(ref.id, used);
      const parameter = def.parametersById[ref.id];
      if (ownerId !== parameter.ownerId) foreign.add(ref.id);
      mark(parameter.expression, target, ownerId);
    }
  }
  for (const p of params) mark(p.expression, 'parameter/' + p.id, p.ownerId);
  for (const b of def.bindings)
    mark(b.expression, b.objectId + '/' + b.featureId + '/' + b.property, project.objectsById[b.objectId].parentId);
  for (const body of Object.values(project.objectsById))
    if (body.sourceId) {
      for (const id of sourceGraphIds(project, body.sourceId)) {
        const source = project.geometrySourcesById[id];
        if (source.type !== 'cad') continue;
        for (const row of source.history)
          for (const primitive of sketchPrimitives(row.feature))
            for (const c of primitive.sketch?.constraints ?? [])
              if ('expression' in c) mark(c.expression, body.id + '/' + row.id + '/' + c.id, body.parentId);
      }
    }
  for (const s of Object.values(project.sketchesById))
    if (s.geometry.kind === 'exact-cad')
      for (const c of s.geometry.sketch.constraints ?? [])
        if ('expression' in c) mark(c.expression, 'sketch/' + s.id + '/' + c.id, s.ownerId);
  const parameters = params.flatMap((p) => {
    const boundTargets = [...(targets.get(p.id) ?? [])];
    const affectedObjectIds = [
      ...new Set(boundTargets.map((t) => t.split('/')[0]).filter((id) => Object.hasOwn(project.objectsById, id))),
    ];
    if (p.ownerId !== owner && !affectedObjectIds.includes(objectId)) return [];
    const shared = !p.ownerId || p.ownerId !== owner || foreign.has(p.id) || affectedObjectIds.length > 1;
    return [
      {
        id: p.id,
        name: p.name,
        editable: !shared && literal(p.expression.text),
        shared,
        dimension: p.expression.dimension,
        text: p.expression.text,
        value: p.expression.value,
        unit: units[p.expression.dimension],
        dependencies: p.expression.references.map((r) => r.name),
        boundTargets,
        affectedObjectIds,
      },
    ];
  });
  return { objectId, parameters };
}

export async function preparePartUpdate(
  project: Project,
  objectId: string,
  set: Record<string, string>,
  signal?: AbortSignal,
) {
  const { parameters } = inspectPart(project, objectId);
  const definition = cloneDocument(engineeringDefinition(project));
  for (const [name, text] of Object.entries(set)) {
    const matches = parameters.filter((p) => p.name === name);
    if (matches.length !== 1 || !matches[0].editable)
      throw new PartError(
        'NOT_EDITABLE',
        'set.' + name,
        'Choose an unambiguous local input. Derived and shared parameters are read-only.',
      );
    definition.parametersById[matches[0].id].expression.text = text;
  }
  const resolved = resolveEngineering(definition);
  const changed = parameters.flatMap((p) => {
    const next = resolved.parametersById[p.id].expression;
    return next.value === p.value && next.text === p.text
      ? []
      : [{ name: p.name, previous: p.value, value: next.value, unit: p.unit }];
  });
  const prepared = await prepareEngineeringEdit(project, resolved, signal);
  return {
    prepared,
    report: {
      objectId,
      changed,
      affectedObjectIds: prepared.affectedObjectIds,
      rebuiltBodies: prepared.rebuiltBodies,
      warnings: [],
    },
  };
}

import { compilePart, localExpression } from '../engineering/compilePart';
import { renameExpression } from '../engineering/expression';
import type { PartSpec } from '../engineering/partSpec';
import { prepareCad, preparedCadProject } from './cad';
import { newId } from './helpers';
import { validateProject } from './validation';
import { packageDocument } from '../io/projectBudgets';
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
  const labels = new Map(params.map((p) => [p.name, p.local?.name ?? p.name]));
  for (const b of def.bindings) {
    if (b.plate) {
      const target = b.objectId + '/' + b.featureId + '/';
      const owner = project.objectsById[b.objectId].parentId;
      for (const k of ['width', 'height'] as const) mark(b.plate[k], target + b.plate.key + '.' + k, owner);
      for (const h of b.plate.holes)
        for (const k of ['x', 'y', 'diameter'] as const) mark(h[k], target + h.key + '.' + k, owner);
    }
    mark(b.expression, b.objectId + '/' + b.featureId + '/' + b.property, project.objectsById[b.objectId].parentId);
  }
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
    if (object.kind === 'mesh' && affectedObjectIds.length && !affectedObjectIds.includes(objectId)) return [];
    const shared = !p.ownerId || p.ownerId !== owner || foreign.has(p.id) || affectedObjectIds.length > 1;
    return [
      {
        id: p.id,
        name: labels.get(p.name)!,
        editable: !shared && (p.local ? p.local.role === 'input' : literal(p.expression.text)),
        shared,
        dimension: p.expression.dimension,
        text:
          p.local && p.expression.references.length ? renameExpression(p.expression.text, labels) : p.expression.text,
        value: p.expression.value,
        unit: units[p.expression.dimension],
        dependencies: p.expression.references.map((r) => labels.get(r.name)!),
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
  const names = new Map(parameters.filter((p) => !p.shared).map((p) => [p.name, definition.parametersById[p.id].name]));
  for (const [name, text] of Object.entries(set)) {
    const matches = parameters.filter((p) => p.name === name);
    if (matches.length !== 1 || !matches[0].editable)
      throw new PartError(
        'NOT_EDITABLE',
        'set.' + name,
        'Choose an unambiguous local input. Derived and shared parameters are read-only.',
      );
    definition.parametersById[matches[0].id].expression.text = localExpression(text, names, 'set.' + name);
  }
  const resolved = resolveEngineering(definition);
  const changed = parameters.flatMap((p) => {
    const next = resolved.parametersById[p.id].expression;
    return next.value === p.value && next.text === project.engineering!.parametersById[p.id].expression.text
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

export async function preparePartCreation(project: Project, spec: PartSpec, signal?: AbortSignal) {
  const original = engineeringDefinition(project);
  const { parameters, plate, depth, feature } = compilePart(spec, original);
  const cad = await prepareCad(project, feature, undefined, spec.name, 0.00001, signal, { waitForIdle: true });
  const next = preparedCadProject(cad);
  const { objectId, exportRootId } = cad;
  if (!exportRootId) throw Error('Missing plate owner.');
  for (const p of Object.values(parameters)) p.ownerId = exportRootId;
  next.engineering = resolveEngineering({
    version: 1,
    parametersById: { ...original.parametersById, ...parameters },
    bindings: [
      ...original.bindings,
      { id: newId(), objectId, featureId: cad.source.history[0].id, property: 'depth', expression: depth, plate },
    ],
  });
  const issues = validateProject(next);
  if (issues.length) throw Error(issues.map((i) => i.message).join('; '));
  packageDocument(next);
  const dimensions = {
    unit: 'm',
    width: plate.width.value,
    height: plate.height.value,
    depth: depth.value,
    holes: plate.holes.map((h) => ({ key: h.key, x: h.x.value, y: h.y.value, diameter: h.diameter.value })),
  };
  return {
    next,
    report: {
      objectId,
      exportRootId,
      dimensions,
      affectedObjectIds: [objectId],
      rebuiltBodies: 1,
      warnings: [],
      changed: Object.values(parameters).map((p) => ({
        name: p.local!.name,
        value: p.expression.value,
        unit: units[p.expression.dimension],
      })),
    },
  };
}

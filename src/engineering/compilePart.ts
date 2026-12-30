import { evaluateExpression, expressionLimits, expressionNames, renameExpression } from './expression';
import { PartError, literal, type PartSpec } from './partSpec';
import type { EngineeringDefinition, EngineeringParameter, PlateBinding } from './types';
import { parameterEnvironment, resolveEngineering } from '../model/engineering';
import { plateSketch } from './plate';
import { newId } from '../model/helpers';

export function localExpression(text: string, names: Map<string, string>, path: string) {
  for (const ref of expressionNames(text))
    if (!names.has(ref)) throw new PartError('UNKNOWN_NAME', path, 'Unknown local parameter ' + ref + '.');
  return expressionNames(text).some((ref) => names.get(ref) !== ref) ? renameExpression(text, names) : text;
}
export function compilePart(spec: PartSpec, original: EngineeringDefinition) {
  const entries = [...Object.entries(spec.inputs), ...Object.entries(spec.derived ?? {})];
  if (entries.length + Object.keys(original.parametersById).length > expressionLimits.parameters)
    throw new PartError('PARAMETER_LIMIT', 'inputs', 'Project limit is 128 parameters.');
  if (original.bindings.length >= expressionLimits.bindings)
    throw new PartError('BINDING_LIMIT', 'features', 'Project limit is 512 feature bindings.');
  const taken = new Set(Object.values(original.parametersById).map((p) => p.name)),
    names = new Map<string, string>();
  for (const [name] of entries) {
    if (names.has(name)) throw new PartError('DUPLICATE_NAME', 'derived.' + name, 'Input and derived names overlap.');
    let internal = name;
    for (let i = 2; taken.has(internal); i++) internal = name.slice(0, 40) + '_' + i;
    taken.add(internal);
    names.set(name, internal);
  }
  const parametersById: Record<string, EngineeringParameter> = {};
  for (const [name, q] of entries) {
    const input = Object.hasOwn(spec.inputs, name),
      id = newId();
    if (input && !literal(q.text))
      throw new PartError('EXPECTED_LITERAL', 'inputs.' + name + '.text', 'Inputs require literal quantities.');
    parametersById[id] = {
      version: 1,
      id,
      name: names.get(name)!,
      ownerId: null,
      local: { version: 1, name, role: input ? 'input' : 'derived' },
      expression: { ...q, text: localExpression(q.text, names, 'derived.' + name + '.text'), value: 0, references: [] },
    };
  }
  const resolved = resolveEngineering({ version: 1, parametersById, bindings: [] });
  const env = parameterEnvironment(resolved);
  const read = (text: string, path: string) => {
    try {
      return evaluateExpression(localExpression(text, names, path), 'length', env);
    } catch (error) {
      if (error instanceof PartError) throw error;
      throw new PartError('INVALID_EXPRESSION', path, error instanceof Error ? error.message : String(error));
    }
  };
  const [base, ...holes] = spec.features;
  if (base.kind !== 'plate') throw new PartError('EXPECTED_PLATE', 'features[0]', 'First feature must be a plate.');
  const plate: PlateBinding = {
    version: 1,
    key: base.key,
    width: read(base.width, 'features[0].width'),
    height: read(base.height, 'features[0].height'),
    holes: holes.map((hole, i) => {
      const path = 'features[' + (i + 1) + ']';
      if (hole.kind !== 'throughHole')
        throw new PartError('EXPECTED_HOLE', path, 'Only through-holes may follow a plate.');
      return {
        key: hole.key,
        x: read(hole.x, path + '.x'),
        y: read(hole.y, path + '.y'),
        diameter: read(hole.diameter, path + '.diameter'),
      };
    }),
  };
  const depth = read(base.depth, 'features[0].depth');
  return {
    parameters: resolved.parametersById,
    plate,
    depth,
    feature: { kind: 'extrude' as const, depth: depth.value, sketch: plateSketch(plate, depth.value) },
  };
}

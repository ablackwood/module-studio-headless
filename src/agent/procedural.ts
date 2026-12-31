import { z } from 'zod';
import { evaluateExpression, expressionNames, validParameterName } from '../engineering/expression';
import { customAssembly } from './customAssembly';

const scalar = z.union([z.number(), z.string().min(1).max(512)]);
const vec = z.tuple([scalar, scalar, scalar]);
const variables = z.record(z.string().refine(validParameterName), scalar);
const common = {
  id: z.string().min(1).max(80),
  at: vec.optional(),
  parent: z.string().max(80).optional(),
};
const part = z.strictObject({
  ...common,
  size: vec,
  shape: customAssembly.shape.parts.element.shape.shape.optional(),
  rot: vec.optional(),
  color: z.string().optional(),
  metalness: scalar.optional(),
});
export const procedural = z.strictObject({
  name: z.string().min(1).max(80),
  vars: variables.optional(),
  nodes: z.array(part).min(1).max(184),
});
type Scope = Map<string, number>;
type Scalar = z.infer<typeof scalar>;
type Triple = [number, number, number];
type Assembly = z.infer<typeof customAssembly>;
function value(v: Scalar, env: Scope) {
  if (typeof v === 'number') return v;
  return evaluateExpression(v, 'scalar', (name) => {
    if (!env.has(name)) throw Error('Unknown variable: ' + name);
    return { id: name, value: env.get(name)!, dimension: 'scalar' };
  }).value;
}
function vector(v: z.infer<typeof vec> | undefined, env: Scope): Triple {
  return v ? (v.map((x) => value(x, env)) as Triple) : [0, 0, 0];
}
function scope(defs: Record<string, Scalar>, base: Scope = new Map()) {
  const env = new Map(base),
    path = new Set<string>();
  if (Object.keys(defs).length > 64) throw Error('At most 64 variables per scope');
  function visit(k: string) {
    if (path.has(k)) throw Error('Cyclic variable: ' + k);
    if (env.has(k)) return;
    if (!Object.hasOwn(defs, k)) throw Error('Unknown variable: ' + k);
    path.add(k);
    const v = defs[k];
    if (typeof v === 'string') expressionNames(v).forEach(visit);
    env.set(k, value(v, env));
    path.delete(k);
  }
  for (const k of Object.keys(defs)) {
    if (base.has(k)) throw Error('Variable already bound: ' + k);
    visit(k);
  }
  return env;
}

// Expand into the same validated assembly format used by hand-authored jobs.
export function compileProcedural(input: unknown): Assembly {
  const spec = procedural.parse(input);
  const env = scope(spec.vars ?? {});
  const output: Assembly = { kind: 'custom', name: spec.name, parts: [], joints: [] };
  for (const node of spec.nodes) {
    const position = vector(node.at, env);
    output.parts.push({
      id: node.id,
      parent: node.parent,
      shape: node.shape ?? 'box',
      dimensions: vector(node.size, env),
      position,
      color: node.color,
      rotation: node.rot ? vector(node.rot, env) : undefined,
      metalness: node.metalness === undefined ? undefined : value(node.metalness, env),
    });
  }
  return customAssembly.parse(output);
}

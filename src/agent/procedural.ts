import { declaration } from '../vehicle/schema';
import { compileRig, rigSchema } from '../rig/compile';
import { principal, direction } from '../rig/motion';
import { arrange, layout } from '../assembly/layout';
import { Euler, Matrix4 } from 'three';
import { z } from 'zod';
import { evaluateExpression, expressionNames, validParameterName } from '../engineering/expression';
import { customAssembly } from './customAssembly';

const scalar = z.union([z.number(), z.string().min(1).max(512)]);
const vec = z.tuple([scalar, scalar, scalar]);
const variables = z.record(z.string().refine(validParameterName), scalar);
const grid = z.strictObject({ count: z.union([scalar, vec]), step: vec, take: scalar.optional() });
const common = {
  spread: z
    .tuple([z.enum(['x', 'y', 'z']), scalar, z.union([scalar, z.strictObject({ gap: scalar })])])
    .optional(),
  vary: z
    .record(z.string().refine(validParameterName), z.tuple([scalar, scalar]))
    .refine((x) => Object.keys(x).length <= 16, 'At most 16 variation parameters')
    .optional(),
  loop: z
    .strictObject({
      count: scalar,
      as: z.string().refine(validParameterName).optional(),
      start: scalar.optional(),
      step: scalar.optional(),
    })
    .optional(),
  when: z.tuple([scalar, z.enum(['<', '<=', '==', '!=', '>=', '>']), scalar]).optional(),
  mirror: z
    .strictObject({
      axis: z.enum(['x', 'y', 'z']),
      plane: scalar.optional(),
      id: z.string().min(1).max(80).optional(),
    })
    .optional(),
  grid: grid.optional(),
  radial: z
    .strictObject({
      count: scalar,
      radius: scalar,
      axis: z.enum(['x', 'y', 'z']).optional(),
      start: scalar.optional(),
      step: scalar.optional(),
    })
    .optional(),
  id: z.string().min(1).max(80),
  at: vec.optional(),
  parent: z.string().max(80).optional(),
};
const part = z.strictObject({
  ...common,
  size: vec,
  shape: customAssembly.shape.parts.element.shape.shape.optional(),
  rot: vec.optional(),
  color: z
    .union([
      z.string(),
      z.strictObject({
        palette: z
          .array(z.string().regex(/^#[0-9a-fA-F]{6}$/))
          .min(1)
          .max(32),
        index: scalar,
      }),
    ])
    .optional(),
  metalness: scalar.optional(),
});
const componentName = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,39}$/);
const instance = z.strictObject({
  ...common,
  use: componentName,
  frame: z.boolean().optional(),
  args: variables.optional(),
});
const joint = z.strictObject({
  ...common,
  axis: z.union([vec, principal]),
  keys: z.union([z.literal('auto'), z.number(), z.array(scalar).min(2).max(32)]),
  times: z.array(scalar).min(2).max(32).optional(),
  motion: z.enum(['rotate', 'translate']).optional(),
});
const group = z.strictObject({ ...common, group: z.literal(true) });
const nodeSchema = z.union([part, instance, joint, group]);
export const component = z.strictObject({
  inputs: variables.optional(),
  nodes: z.array(nodeSchema).min(1).max(184),
});
export const procedural = z.strictObject({
  vehicle: declaration.optional(),
  rig: rigSchema.optional(),
  layout: layout.optional(),
  seed: z.number().int().min(0).max(4294967295).optional(),
  components: z
    .record(componentName, component)
    .refine((v) => Object.keys(v).length <= 32, 'At most 32 definitions')
    .optional(),
  name: z.string().min(1).max(80),
  vars: variables.optional(),
  nodes: z.array(nodeSchema).min(1).max(184),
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

export type Node = z.infer<typeof nodeSchema>;
function count(n: number, max = 184) {
  if (!Number.isSafeInteger(n) || n < 1 || n > max) throw Error('Count must be an integer from 1 to ' + max);
  return n;
}
function finish(color: z.infer<typeof part>['color'], env: Scope) {
  if (typeof color !== 'object') return color;
  const i = value(color.index, env),
    n = color.palette.length;
  if (!Number.isSafeInteger(i)) throw Error('Palette index must be an integer');
  return color.palette[((i % n) + n) % n];
}
type Placement = { env: Scope; suffix: string; offset: Triple };
function* placements(node: Node, base: Scope): Generator<Placement> {
  if (node.spread) {
    if (node.loop || node.grid || node.radial) throw Error('Use one pattern per node');
    const [axis, qty, span] = node.spread,
      k = 'xyz'.indexOf(axis),
      n = count(value(qty, base));
    let pitch: number;
    if (typeof span === 'object') {
      if (!('size' in node) || node.rot || node.shape === 'cone')
        throw Error('Gap requires an unrotated uniform part');
      const gap = value(span.gap, base);
      if (gap < 0) throw Error('Negative gap');
      pitch = value(node.size[k], base) + gap;
    } else pitch = value(span, base) / Math.max(n - 1, 1);
    if (!(pitch > 0)) throw Error('Positive spacing required');
    for (let i = 0; i < n; i++) {
      const offset: Triple = [0, 0, 0];
      offset[k] = (i - (n - 1) / 2) * pitch;
      yield { env: scope({ i }, base), suffix: String(i), offset };
    }
    return;
  }
  if (node.loop) {
    if (node.grid || node.radial) throw Error('Use one pattern per node');
    const loop = node.loop,
      n = count(value(loop.count, base)),
      name = loop.as ?? 'i';
    const first = value(loop.start ?? 0, base),
      step = value(loop.step ?? 1, base);
    for (let i = 0; i < n; i++) {
      const v = first + i * step;
      if (!Number.isFinite(v)) throw Error('Invalid loop value');
      yield { env: scope({ [name]: v }, base), suffix: String(i), offset: [0, 0, 0] };
    }
    return;
  }
  if (node.radial) {
    if (node.grid) throw Error('Use one pattern per node');
    const r = node.radial,
      n = count(value(r.count, base)),
      radius = value(r.radius, base);
    if (radius <= 0) throw Error('Positive radius required');
    const start = value(r.start ?? 0, base),
      step = value(r.step ?? 360 / n, base);
    const axis = r.axis ?? 'z';
    for (let i = 0; i < n; i++) {
      const angle = start + i * step;
      if (!Number.isFinite(angle)) throw Error('Invalid angle');
      const theta = ((angle % 360) * Math.PI) / 180,
        a = radius * Math.cos(theta),
        b = radius * Math.sin(theta);
      const offset: Triple = axis === 'z' ? [a, b, 0] : axis === 'x' ? [0, a, b] : [a, 0, -b];
      yield { env: scope({ i, angle }, base), offset, suffix: String(i) };
    }
    return;
  }
  if (node.grid) {
    const { step, count: qty, take } = node.grid;
    const linear = !Array.isArray(qty);
    const dims = linear ? [count(value(qty, base)), 1, 1] : vector(qty, base).map((n) => count(n));
    const [nx, ny, nz] = dims,
      capacity = nx * ny * nz;
    const total = count(take === undefined ? capacity : value(take, base), Math.min(184, capacity));
    const delta = vector(step, base);
    for (let i = 0; i < total; i++) {
      const x = i % nx,
        z = Math.floor(i / nx) % nz,
        y = Math.floor(i / (nx * nz));
      const env = scope({ i, x, y, z }, base);
      const offset = delta.map((n, k) => n * (linear ? i : [x, y, z][k])) as Triple;
      yield { env, suffix: String(i), offset };
    }
    return;
  }
  yield { env: base, suffix: '', offset: [0, 0, 0] };
}
// Shorten decimal placement results only within the rounding error of a few
// operations. Keep higher-precision authored coordinates outside that tolerance.
function clean(n: number) {
  const rounded = Number(n.toFixed(12));
  return Math.abs(rounded - n) <= 4 * Number.EPSILON * Math.max(1, Math.abs(n)) ? rounded : n;
}
function add(a: Triple, b: Triple): Triple {
  return a.map((v, i) => clean(v + b[i])) as Triple;
}

type Axis = 'x' | 'y' | 'z';
const index = (axis: Axis) => ({ x: 0, y: 1, z: 2 })[axis];
function reflectPoint(position: Triple, axis: Axis, plane = 0): Triple {
  const result: Triple = [...position];
  const k = index(axis);
  result[k] = clean(2 * plane - position[k]);
  return result;
}
// S_world * R * S_localZ has determinant +1. All supported primitives, including
// the triangular prism and Y-axis frustum, are invariant under local Z reflection.
function reflectRotation(rotation: Triple | undefined, axis: Axis): Triple | undefined {
  if (!rotation && axis === 'z') return;
  const [x, y, z] = rotation ?? [0, 0, 0],
    rad = Math.PI / 180;
  const r = new Matrix4().makeRotationFromEuler(new Euler(x * rad, y * rad, z * rad));
  const sign: Triple = [1, 1, 1];
  sign[index(axis)] = -1;
  r.premultiply(new Matrix4().makeScale(...sign)).multiply(new Matrix4().makeScale(1, 1, -1));
  const result = new Euler().setFromRotationMatrix(r);
  return [result.x / rad, result.y / rad, result.z / rad];
}

function enabled(condition: Node['when'], env: Scope) {
  if (!condition) return true;
  const [lhs, op, rhs] = condition,
    a = value(lhs, env),
    b = value(rhs, env);
  return { '<': a < b, '<=': a <= b, '==': a === b, '!=': a !== b, '>=': a >= b, '>': a > b }[op];
}

type Part = Assembly['parts'][number];
type Joint = Assembly['joints'][number];
type Group = NonNullable<Assembly['groups']>[number];
type Flat = Part | Joint | Group;
function localName(prefix: string, id: string) {
  return id === '$' ? prefix : prefix + id;
}
function place(item: Flat, prefix: string, offset: Triple, parent?: string): Flat {
  const names = { id: localName(prefix, item.id), parent: item.parent ? localName(prefix, item.parent) : parent };
  if ('pivot' in item) return { ...item, ...names, pivot: item.parent ? item.pivot : add(item.pivot, offset) };
  return { ...item, ...names, position: item.parent ? item.position : add(item.position, offset) };
}
function reflected(item: Flat, axis: Axis, plane: number): Flat {
  const localPlane = item.parent ? 0 : plane;
  if ('pivot' in item) {
    // Axial vectors change handedness under reflection, linear directions do not.
    const direction = reflectPoint(item.axis, axis);
    if (item.motion === 'rotate') direction.forEach((v, i) => (direction[i] = -v));
    return { ...item, pivot: reflectPoint(item.pivot, axis, localPlane), axis: direction };
  }
  const position = reflectPoint(item.position, axis, localPlane);
  if ('dimensions' in item) return { ...item, position, rotation: reflectRotation(item.rotation, axis) };
  return { ...item, position };
}
// FNV-1a followed by a 32-bit avalanche. An instance's path and variable name
// identify its draw, so adding unrelated geometry never changes its variation.
function sample(key: string) {
  let h = 2166136261;
  for (let k = 0; k < key.length; k++) h = Math.imul(h ^ key.charCodeAt(k), 16777619);
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
function varied(env: Scope, node: Node, seed: number | undefined, path: string) {
  if (!node.vary) return env;
  if (seed === undefined) throw Error('Variation needs an explicit integer seed');
  const values: Record<string, number> = {};
  for (const [key, [lo, hi]] of Object.entries(node.vary)) {
    const a = value(lo, env),
      b = value(hi, env);
    if (a > b || !Number.isFinite(b - a)) throw Error('Invalid variation range: ' + key);
    values[key] = a + (b - a) * sample(JSON.stringify([seed, path, key]));
  }
  return scope(values, env);
}

// Expand into the same validated assembly format used by hand-authored jobs.
export function compileProcedural(input: unknown): Assembly {
  const spec = procedural.parse(input);
  const base = scope(spec.vars ?? {});
  const definitions = spec.components ?? {};
  let remaining = 1024;
  function expand(nodes: Node[], outer: Scope, path: string[] = [], instancePath: string[] = []): Flat[] {
    const out: Flat[] = [];
    for (const node of nodes)
      for (const spot of placements(node, outer)) {
        if (--remaining < 0) throw Error('Expansion limit of 1024 placements exceeded');
        const address = [...instancePath, node.id + spot.suffix];
        const env = varied(spot.env, node, spec.seed, JSON.stringify(address));
        if (!enabled(node.when, env)) continue;
        const offset = add(vector(node.at, env), spot.offset);
        let items: Flat[];
        if ('use' in node) {
          if (!Object.hasOwn(definitions, node.use)) throw Error('Unknown component: ' + node.use);
          const def = definitions[node.use],
            inputs = { ...def.inputs };
          for (const [key, v] of Object.entries(node.args ?? {})) {
            if (!Object.hasOwn(inputs, key)) throw Error('Undeclared input: ' + key);
            inputs[key] = value(v, env);
          }
          if (path.includes(node.use)) throw Error('Recursive component: ' + node.use);
          if (path.length >= 8) throw Error('Component nesting exceeds 8 levels');
          items = expand(def.nodes, scope(inputs, base), [...path, node.use], address);
          if (!items.length) throw Error('Empty component: ' + node.use);
          if (node.frame) {
            if (items.some((n) => n.id === '$')) throw Error('Instance already has a root');
            items = [{ id: '$', position: [0, 0, 0] }, ...items.map((n) => ({ ...n, parent: n.parent ?? '$' }))];
          }
        } else if ('axis' in node) {
          const times = node.times;
          if (node.keys === 'auto' && times) throw Error('Automatic keys cannot specify times');
          const values = node.keys === 'auto' ? [] : typeof node.keys === 'number' ? [0, node.keys, 0] : node.keys;
          if (times && times.length !== values.length) throw Error('Supply one time per key');
          items = [
            {
              id: '$',
              pivot: [0, 0, 0],
              motion: node.motion ?? 'rotate',
              axis: typeof node.axis === 'string' ? direction(node.axis) : vector(node.axis, env),
              keys: values.map((v, i) => ({
                at: times ? value(times[i], env) : i / (values.length - 1),
                value: value(v, env),
              })),
            },
          ];
        } else if ('group' in node) {
          items = [{ id: '$', position: [0, 0, 0] }];
        } else {
          items = [
            {
              id: '$',
              shape: node.shape ?? 'box',
              dimensions: vector(node.size, env),
              position: [0, 0, 0],
              color: finish(node.color, env),
              rotation: node.rot ? vector(node.rot, env) : undefined,
              metalness: node.metalness === undefined ? undefined : value(node.metalness, env),
            },
          ];
        }
        for (const item of items) {
          out.push(place(item, node.id + spot.suffix, offset, node.parent));
          if (node.mirror) {
            const { axis, plane, id } = node.mirror;
            const copy = reflected(item, axis, value(plane ?? 0, env));
            out.push(
              place(copy, (id ?? node.id + 'Mirror') + spot.suffix, reflectPoint(offset, axis), node.parent),
            );
          }
          if (out.length > 184) throw Error('At most 184 nodes');
        }
      }
    return out;
  }

  const flat = expand(spec.nodes, base);
  const parts: Part[] = [],
    groups: Group[] = [],
    joints: Joint[] = [];
  for (const node of flat) {
    if ('dimensions' in node) parts.push(node);
    else if ('pivot' in node) joints.push(node);
    else groups.push(node);
  }
  const auto = new Set(joints.filter((j) => !j.keys.length).map((j) => j.id));
  if (auto.size && !spec.rig) throw Error('Automatic joint requires rig');
  // Temporary nonzero motion allows layout validation before computing the drivers.
  for (const j of joints)
    if (auto.has(j.id))
      j.keys = [
        { at: 0, value: 0 },
        { at: 1, value: 1 },
      ];
  const result = customAssembly.parse({
    kind: 'custom',
    name: spec.name,
    parts,
    joints,
    ...(groups.length ? { groups } : {}),
  });
  if (spec.rig) return compileRig(result, spec.rig, spec.layout, auto);
  return spec.layout ? arrange(result, spec.layout) : result;
}

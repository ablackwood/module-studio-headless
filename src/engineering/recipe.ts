import { isCadPrimitive } from '../cad/validation';
import { z } from 'zod';
import { identifier, literal } from './partSpec';
import { evaluateExpression } from './expression';
import type { CadFeature, CadSource, CadPrimitive } from '../cad/types';
import { prepareCad, preparedCadProject } from '../model/cad';
import { geometryProtected } from '../model/solidBoolean';
import { cloneDocument, unlockedObjectById } from '../model/helpers';
import type { EditorStore } from '../model/store';
import type { Project } from '../model/types';
import { packageDocument } from '../io/projectBudgets';

const dim = z.union([z.number(), z.string().trim().min(1).max(512)]);
const xyz = z.tuple([dim, dim, dim]);
const values = z.record(identifier, dim);
const key = { key: identifier };
const block = z.strictObject({ ...key, kind: z.literal('box'), size: xyz });
const cylinder = z.strictObject({ ...key, kind: z.literal('cylinder'), diameter: dim, height: dim });
const points = z
  .array(z.tuple([dim, dim]))
  .min(3)
  .max(64);
const extrude = z.strictObject({
  ...key,
  kind: z.literal('extrude'),
  points,
  depth: dim,
  endScale: z.number().positive().optional(),
});
const revolve = z.strictObject({
  ...key,
  kind: z.literal('revolve'),
  points,
  degrees: z.number().positive().max(360),
});
const loft = z.strictObject({
  ...key,
  kind: z.literal('loft'),
  sections: z
    .array(z.strictObject({ z: dim, points }))
    .min(2)
    .max(8),
});
const sweep = z.strictObject({ ...key, kind: z.literal('sweep'), points, path: z.array(xyz).min(2).max(16) });
const primitive = z.union([block, cylinder, extrude, revolve, loft, sweep]);
const booleanStep = z.strictObject({
  ...key,
  kind: z.literal('boolean'),
  operation: z.enum(['subtract', 'union', 'intersect']),
  tool: primitive,
  at: xyz.optional(),
});
const side = z.enum(['+x', '-x', '+y', '-y', '+z', '-z']);
const rounding = {
  ...key,
  radius: dim,
  edges: z
    .array(z.union([z.tuple([side, side]), z.tuple([z.string().min(3).max(240), z.string().min(3).max(240)])]))
    .min(1)
    .max(12),
};
const fillet = z.strictObject({ ...rounding, kind: z.literal('fillet') });
const chamfer = z.strictObject({ ...rounding, kind: z.literal('chamfer') });
const shell = z.strictObject({ ...key, kind: z.literal('shell'), wall: dim, open: z.enum(['+z', '-z']) });
const seat = z.strictObject({ kind: z.enum(['counterbore', 'countersink']), diameter: dim, depth: dim });
const hole = z.strictObject({
  ...key,
  kind: z.literal('hole'),
  diameter: dim,
  entry: xyz,
  depth: dim.optional(),
  seat: seat.optional(),
});
const fastener = z.strictObject({
  ...key,
  kind: z.literal('fastener'),
  diameter: dim,
  length: dim,
  headDiameter: dim,
  headHeight: dim,
});
const step = z.union([hole, fastener, primitive, booleanStep, fillet, chamfer, shell]);
export const recipeSchema = z.strictObject({
  name: z.string().trim().min(1).max(100),
  mm: values.optional(),
  derive: z.record(identifier, z.string().min(1).max(512)).optional(),
  steps: z.array(step).min(1).max(16),
});
export type Recipe = z.infer<typeof recipeSchema>;
export const editRecipe = z.strictObject({
  objectId: z.string().min(1),
  replace: step.optional(),
  append: step.optional(),
  set: values.optional(),
});
type Step = Recipe['steps'][number];
function dimensions(recipe: Recipe) {
  const inputs = recipe.mm ?? {},
    formulas = recipe.derive ?? {};
  const keys = [...Object.keys(inputs), ...Object.keys(formulas)];
  if (keys.length > 128 || keys.length !== new Set(keys).size)
    throw Error('Duplicate parameter or too many parameters');
  const cache = new Map<string, number>(),
    active = new Set<string>();
  function lookup(id: string): { id: string; value: number; dimension: 'length' } {
    if (active.has(id)) throw Error('Cyclic parameter: ' + id);
    if (!cache.has(id)) {
      const input = Object.hasOwn(inputs, id);
      if (!input && !Object.hasOwn(formulas, id)) throw Error('Unknown parameter: ' + id);
      const text = String(input ? inputs[id] : formulas[id]);
      if (input && !literal(text)) throw Error('Input must be literal: ' + id);
      active.add(id);
      cache.set(id, read(text));
      active.delete(id);
    }
    return { id, dimension: 'length', value: cache.get(id)! };
  }
  function read(d: z.infer<typeof dim>) {
    return evaluateExpression(String(d), 'length', lookup).value;
  }
  keys.forEach(lookup);
  return read;
}
function feature(
  s: Step,
  read: ReturnType<typeof dimensions>,
  prior?: CadSource,
  history: Step[] = [],
): CadFeature {
  if (s.kind === 'hole' || s.kind === 'fastener') {
    const r = read(s.diameter) / 2;
    if (!(r >= 0.000005)) throw Error('Positive shank diameter required');
    if (s.kind === 'fastener') {
      if (prior) throw Error('Make a fastener as a standalone solid');
      const l = read(s.length),
        R = read(s.headDiameter) / 2,
        h = read(s.headHeight);
      if (!(l > 0 && R > r && h > 0)) throw Error('Invalid head or shank dimensions');
      return {
        kind: 'revolve',
        angle: 360,
        profile: [
          [0, -l],
          [r, -l],
          [r, 0],
          [R, 0],
          [R, h],
          [0, h],
        ],
      };
    }
    if (!prior) throw Error('Hole needs a preceding solid');
    const position = s.entry.map(read) as [number, number, number];
    const overshoot = 0.0001;
    let bottom = Infinity;
    for (let i = 2; i < prior.display.positions.length; i += 3)
      bottom = Math.min(bottom, prior.display.positions[i]);
    const depth = s.depth === undefined ? position[2] - bottom + overshoot : read(s.depth);
    if (!(depth > 0)) throw Error('Positive hole depth required');
    const profile: [number, number][] = [
      [0, -depth],
      [r, -depth],
    ];
    let top = r;
    if (s.seat) {
      const R = read(s.seat.diameter) / 2,
        h = read(s.seat.depth);
      if (!(R > r && h > 0 && h < depth)) throw Error('Seat must be wider and shallower than the hole');
      profile.push([r, -h]);
      if (s.seat.kind === 'counterbore') profile.push([R, -h]);
      else profile.push([R, 0]);
      top = R;
    }
    profile.push([top, overshoot], [0, overshoot]);
    return { kind: 'boolean', operation: 'subtract', tool: { kind: 'revolve', angle: 360, profile }, position };
  }
  if (s.kind === 'shell') {
    const base = prior?.history[0].feature;
    if (!base || prior!.history.length !== 1 || (base.kind !== 'box' && base.kind !== 'cylinder'))
      throw Error('Shell needs a plain box or cylinder');
    const wall = read(s.wall);
    const height = base.kind === 'box' ? base.dimensions[2] : base.height;
    if (wall < 1e-5 || wall >= height) throw Error('Invalid wall thickness');
    const tool: CadPrimitive =
      base.kind === 'box'
        ? { kind: 'box', dimensions: [base.dimensions[0] - 2 * wall, base.dimensions[1] - 2 * wall, height] }
        : { kind: 'cylinder', radius: base.radius - wall, height };
    return { kind: 'boolean', operation: 'subtract', tool, position: [0, 0, s.open === '-z' ? -wall : wall] };
  }
  if (s.kind === 'fillet' || s.kind === 'chamfer') {
    if (!prior?.topology) throw Error('Edge treatment needs a solid');
    const edgeIds = s.edges.map((pair) => {
      if (pair[0] === pair[1]) throw Error('Choose two different supporting faces');
      const wanted = pair
        .map((label) => {
          if (!side.safeParse(label).success) return label;
          return history[0].key + '/box/plane/' + 'xyz'.indexOf(label[1]) + '/' + (label[0] === '+' ? 1 : -1);
        })
        .sort();
      const candidates = recipeEdges(prior, history).filter((e) => e.pair.every((id, i) => id === wanted[i]));
      if (candidates.length !== 1) throw Error('Missing or ambiguous edge');
      return candidates[0].id;
    });
    return { kind: s.kind, radius: read(s.radius), edgeIds };
  }
  if (s.kind === 'boolean') {
    if (!prior) throw Error('Boolean needs a preceding solid');
    const tool = feature(s.tool, read);
    if (!isCadPrimitive(tool)) throw Error('Expected a solid tool');
    return {
      kind: 'boolean',
      operation: s.operation,
      tool,
      position: s.at ? (s.at.map(read) as [number, number, number]) : [0, 0, 0],
    };
  }
  if (prior) throw Error('Only the first step may be a base solid');
  const profile = (pts: z.infer<typeof points>) => pts.map(([x, y]): [number, number] => [read(x), read(y)]);
  if (s.kind === 'extrude')
    return {
      kind: 'extrude',
      profile: profile(s.points),
      depth: read(s.depth),
      ...(s.endScale === undefined ? {} : { endScale: s.endScale }),
    };
  if (s.kind === 'revolve') return { kind: 'revolve', profile: profile(s.points), angle: s.degrees };
  if (s.kind === 'loft')
    return { kind: 'loft', sections: s.sections.map((v) => ({ z: read(v.z), points: profile(v.points) })) };
  if (s.kind === 'sweep')
    return {
      kind: 'sweep',
      points: profile(s.points),
      path: s.path.map((v) => v.map(read) as [number, number, number]),
    };
  if (s.kind === 'box') return { kind: 'box', dimensions: s.size.map(read) as [number, number, number] };
  return { kind: 'cylinder', radius: read(s.diameter) / 2, height: read(s.height) };
}
function existing(project: Project, id: string) {
  const obj = project.objectsById[id],
    src = project.geometrySourcesById[obj?.sourceId ?? ''];
  if (!obj || src?.type !== 'cad' || !src.recipe) throw Error('No editable CAD recipe on this object');
  return { obj, src, recipe: recipeSchema.parse(src.recipe) };
}
export function inspectRecipe(project: Project, id: string) {
  return existing(project, id).recipe;
}
export async function runRecipe(
  store: EditorStore,
  raw: Recipe | z.infer<typeof editRecipe>,
  revision: number,
  dryRun = false,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const snap = store.getSnapshot();
  if (snap.revision !== revision) throw Error('STALE_REVISION');
  const project = snap.project;
  const edit = 'objectId' in raw ? editRecipe.parse(raw) : undefined;
  const old = edit ? existing(project, edit.objectId) : undefined;
  const recipe = old?.recipe ?? recipeSchema.parse(raw);
  if (old && edit) {
    unlockedObjectById(project, old.obj.id);
    geometryProtected(project, old.obj.id);
    if (old.obj.skin || old.src.faceAppearance?.length || old.src.history.length !== recipe.steps.length)
      throw Error('Detach external features or face overrides before rebuilding');
    if (!edit.replace && !edit.append && !Object.keys(edit.set ?? {}).length)
      throw Error('Supply input values, append or replace a step');
    for (const [name, value] of Object.entries(edit.set ?? {})) {
      if (!recipe.mm || !Object.hasOwn(recipe.mm, name)) throw Error('Unknown or derived input: ' + name);
      recipe.mm[name] = value;
    }
    const change = edit.replace;
    if (change) {
      const at = recipe.steps.findIndex((s) => s.key === change.key);
      if (at < 0) throw Error('Missing feature key');
      recipe.steps[at] = change;
    }
    if (edit.append) recipe.steps.push(edit.append);
    recipeSchema.parse(recipe);
  }
  if (new Set(recipe.steps.map((s) => s.key)).size !== recipe.steps.length) throw Error('Duplicate feature key');
  const read = dimensions(recipe);
  let staged = project,
    body: string | undefined,
    root: string | undefined,
    source: CadSource | undefined;
  for (const s of recipe.steps) {
    const f = feature(s, read, source, recipe.steps);
    const next = await prepareCad(staged, f, body, recipe.name, undefined, signal);
    staged = preparedCadProject(next);
    body = next.objectId;
    root ??= next.exportRootId;
    source = next.source;
  }
  if (!body || !root || !source) throw Error('Empty CAD recipe');
  const final = {
    ...source,
    recipe,
    ...(old?.src.exportDetail ? { exportDetail: cloneDocument(old.src.exportDetail) } : {}),
  };
  const objectId = old?.obj.id ?? body,
    exportRootId = old?.obj.parentId ?? root;
  const candidate = {
    ...(old ? project : staged),
    geometrySourcesById: { ...project.geometrySourcesById, [final.id]: final },
  };
  if (old) candidate.objectsById = { ...project.objectsById, [objectId]: { ...old.obj, sourceId: final.id } };
  packageDocument(candidate);
  signal?.throwIfAborted();
  if (store.getSnapshot().revision !== revision) throw Error('STALE_REVISION');
  if (!dryRun)
    store.execute('Build CAD recipe', (draft) => {
      draft.geometrySourcesById[final.id] = cloneDocument(final);
      draft.objectsById[objectId] = cloneDocument(candidate.objectsById[objectId]);
      if (!old) {
        draft.objectsById[root] = staged.objectsById[root];
        draft.rootObjectIds.push(root);
      }
    });
  return {
    revision: store.getSnapshot().revision,
    committed: !dryRun,
    volume: source.display.volume,
    features: recipe.steps.length,
    ...(!dryRun ? { objectId, exportRootId } : {}),
  };
}
// Map native ancestry to recipe keys. Never select by traversal order.
export function recipeEdges(source: CadSource, steps: Step[]) {
  const ids = new Map(source.history.map((h, i) => [h.id, steps[i]?.key]));
  const origin = (s: string) => {
    const [op, ...path] = s.split('/');
    const key = ids.get(op);
    if (!key || path.includes('unresolved')) return undefined;
    return [key, ...path].join('/');
  };
  return (source.topology?.edges ?? []).flatMap((edge) => {
    if (!edge.reliable) return [];
    const faces = edge.faces.map(origin);
    if (faces.length !== 2 || faces.some((x) => !x)) return [];
    const pair = faces as [string, string];
    pair.sort();
    return [{ pair, id: edge.edgeId, curve: edge.curve }];
  });
}
export function listRecipeEdges(project: Project, id: string) {
  const { src, recipe } = existing(project, id);
  const edges = recipeEdges(src, recipe.steps);
  const counts = new Map<string, number>();
  for (const e of edges) {
    const k = JSON.stringify(e.pair);
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return edges.filter((e) => counts.get(JSON.stringify(e.pair)) === 1).map(({ pair, curve }) => ({ pair, curve }));
}

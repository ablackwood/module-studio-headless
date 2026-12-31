import { isCadPrimitive } from '../cad/validation';
import { z } from 'zod';
import { identifier, literal } from './partSpec';
import { evaluateExpression } from './expression';
import type { CadFeature, CadSource } from '../cad/types';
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
const extrude = z.strictObject({ ...key, kind: z.literal('extrude'), points, depth: dim });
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
const step = z.union([primitive, booleanStep]);
export const recipeSchema = z.strictObject({
  name: z.string().trim().min(1).max(100),
  mm: values.optional(),
  derive: z.record(identifier, z.string().min(1).max(512)).optional(),
  steps: z.array(step).min(1).max(16),
});
export type Recipe = z.infer<typeof recipeSchema>;
export const editRecipe = z.strictObject({ objectId: z.string().min(1), replace: step });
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
function feature(s: Step, read: ReturnType<typeof dimensions>, prior?: CadSource): CadFeature {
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
  if (s.kind === 'extrude') return { kind: 'extrude', profile: profile(s.points), depth: read(s.depth) };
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
    const at = recipe.steps.findIndex((s) => s.key === edit.replace.key);
    if (at < 0) throw Error('Missing feature key');
    recipe.steps[at] = edit.replace;
  }
  if (new Set(recipe.steps.map((s) => s.key)).size !== recipe.steps.length) throw Error('Duplicate feature key');
  const read = dimensions(recipe);
  let staged = project,
    body: string | undefined,
    root: string | undefined,
    source: CadSource | undefined;
  for (const s of recipe.steps) {
    const f = feature(s, read, source);
    const next = await prepareCad(staged, f, body, recipe.name, undefined, signal);
    staged = preparedCadProject(next);
    body = next.objectId;
    root ??= next.exportRootId;
    source = next.source;
  }
  if (!body || !root || !source) throw Error('Empty CAD recipe');
  const final = { ...source, recipe };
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

import { z } from 'zod';
import { cadFeatureInput } from './cadSchema';
import { isCadPrimitive, validateCadFeature } from '../cad/validation';
import { modelingMeshFeatureInput, isModelingMeshFeature, modelingMeshTriangles, lightweightRecipeInput, expandLightweightRecipe } from './modelingMesh';

const id = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/).refine(s => !['__proto__', 'constructor', 'prototype'].includes(s), 'Unsafe ID');
const text = z.string().min(1).max(2000);
const sourceReference = z.string().min(1).max(200).refine(s => !['__proto__', 'constructor', 'prototype'].includes(s), 'Unsafe source reference');
const number = z.number().finite();
const vec3 = z.tuple([number, number, number]);
const dimensions = z.tuple([z.number().min(.00001).max(10), z.number().min(.00001).max(10), z.number().min(.00001).max(10)]);
const quaternion = z.tuple([number, number, number, number]).refine(q => Math.abs(q.reduce((s, n) => s + n * n, 0) - 1) < 1e-6, 'Quaternion must be normalized');
const placement = z.object({ position: vec3, rotation: quaternion }).strict();
const evidence = z.object({ reason: text, confidence: z.number().min(0).max(1), kind: z.enum(['source-fact', 'proposal']) }).strict();
const feature = z.union([modelingMeshFeatureInput, cadFeatureInput.refine(f => !('tool' in f && f.tool.kind === 'brep'), 'Plans reference native tools; inline BREP is not allowed')]);
export const modelingQualityInput = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('budget-first') }).strict(),
  z.object({ mode: z.literal('advanced-native'), reason: text }).strict(),
]);
export const housingRecipeInput = z.object({
  kind: z.literal('housing'), dimensions,
  profile: z.array(z.tuple([z.number().min(-10).max(10), z.number().min(-10).max(10)])).min(3).max(64).optional(),
  bores: z.array(z.object({ id, radius: z.number().min(.00001).max(5), position: vec3, required: z.boolean() }).strict()).max(6),
  tabs: z.array(z.object({ id, dimensions, position: vec3, required: z.boolean() }).strict()).max(6),
}).strict();
const operation = z.object({ id, feature, required: z.boolean(), dependsOn: z.array(id).max(16), evidence }).strict();
const connector = z.object({
  id, parentInstanceId: id, required: z.boolean(), evidence, placement,
  identity: z.object({ connectorId: text, designation: text }).strict(),
  grid: z.object({ rows: z.number().int().min(1).max(16), columns: z.number().int().min(1).max(32),
    spacingX: z.number().positive().max(1), spacingY: z.number().positive().max(1),
    startNumber: z.number().int().nonnegative(), ordering: z.enum(['row', 'column']), positionZ: number,
    pinCount: z.number().int().min(1).max(256) }).strict(),
  housing: z.object({ nominalDimensions: dimensions, wallThickness: z.number().positive().max(1),
    clearance: z.number().nonnegative().max(1), frontSign: z.union([z.literal(1), z.literal(-1)]) }).strict(),
}).strict();
export const modelingPlanInput = z.object({
  version: z.literal(1), jobId: id, name: text,
  quality: modelingQualityInput.optional().describe('New jobs default to budget-first. Advanced native intent must be explicit; legacy ledger plans remain recoverable.'),
  source: z.object({ inputHash: text, parser: text, settings: z.record(z.string().max(80), z.union([z.string().max(1000), number, z.boolean()])),
    units: z.literal('meters'), axes: text, matrixConvention: z.literal('row-major-part-to-assembly'),
    mapping: z.array(number).length(16), analysisId: text.optional(),
    inventory: z.array(z.object({ id: sourceReference, name: text, definitionId: id.optional(), occurrenceIds: z.array(sourceReference).max(128),
      bounds: dimensions.optional(), evidence, retained: z.boolean(), omissionReason: text.optional() }).strict()).max(128),
  }).strict(),
  definitions: z.array(z.object({ id, name: text, sourceId: sourceReference, evidence,
    operations: z.array(operation).min(1).max(16),
    nativeJustification: text.optional().describe('Budget-first CAD must earn its cost: protected hole/interface not expressible by coarse mesh.'),
    triangleAllowance: z.number().int().positive().max(10_000_000).optional().describe('Required reserved triangle allocation for justified native CAD; not measured cost.'),
    material: z.object({ name: text, color: z.string().regex(/^#[0-9a-f]{6}$/i), metalness: z.number().min(0).max(1), evidence }).strict().optional(),
  }).strict()).min(1).max(64),
  instances: z.array(z.object({ id, definitionId: id, sourceOccurrenceId: sourceReference, required: z.boolean(),
    placement, dependsOn: z.array(id).max(64) }).strict()).min(1).max(128),
  connectors: z.array(connector).max(64),
  requirements: z.array(z.object({ id, instanceId: id, required: z.boolean(), evidence,
    check: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('bounds'), dimensions, tolerance: z.number().nonnegative().max(.1) }).strict(),
      z.object({ kind: z.literal('through-bore'), radius: z.number().positive(), position: vec3,
        tolerance: z.number().nonnegative().max(.01) }).strict(),
      z.object({ kind: z.literal('connector'), connectorId: id }).strict(),
    ]) }).strict()).max(128),
  budget: z.object({ triangles: z.number().int().positive().max(10_000_000).default(1000), maxOperations: z.number().int().min(1).max(2048).default(256),
    maxInstances: z.number().int().min(1).max(128).default(128), maxDrawCalls: z.number().int().positive().max(10000).optional(),
    maxMaterials: z.number().int().positive().max(10000).optional(), maxExportBytes: z.number().int().positive().max(64 * 1024 * 1024).optional() }).strict(),
  approvalRequired: z.boolean(),
}).strict();
export type ModelingPlan = z.infer<typeof modelingPlanInput>;
export const modelingRecipeInput = z.union([housingRecipeInput, lightweightRecipeInput]);
export function effectiveModelingBudget(plan: ModelingPlan) {
  return { ...plan.budget, maxExportBytes: plan.budget.maxExportBytes ?? (plan.quality?.mode === 'budget-first' ? 150000 : undefined) };
}
export function modelingPlanCost(plan: ModelingPlan) {
  const definitions = plan.definitions.map(d => {
    const mesh = d.operations.length === 1 && isModelingMeshFeature(d.operations[0].feature);
    return { id: d.id, representation: mesh ? 'mesh' : 'native', triangles: mesh ?
      modelingMeshTriangles(d.operations[0].feature as import('./modelingMesh').ModelingMeshFeature) : d.triangleAllowance ?? 0,
      measuredGeometry: mesh };
  });
  return { definitions, allocatedTriangles: plan.instances.reduce((n, i) => n + definitions.find(d => d.id === i.definitionId)!.triangles, 0) +
    plan.connectors.length * 28, connectorHousingTriangles: plan.connectors.length * 28,
    note: 'Mesh compile counts plus managed socket geometry; native allowance is a reservation. Actual serialized bytes/reload required at checkpoints.' };
}
export function expandModelingRecipe(value: unknown) {
  const parsed = modelingRecipeInput.parse(value);
  return parsed.kind === 'housing' ? { operations: expandHousingRecipe(parsed), representation: 'native',
    note: 'Native housing recipe requires justification/allocation in budget-first jobs.' } :
    { ...expandLightweightRecipe(parsed), representation: 'mesh' };
}
export const modelingJobInput = z.discriminatedUnion('action', [
  z.object({ action: z.literal('create'), plan: modelingPlanInput, expectedRevision: z.number().int().nonnegative() }).strict(),
  z.object({ action: z.literal('validate-plan'), plan: modelingPlanInput }).strict(),
  z.object({ action: z.literal('inspect'), jobId: id.optional(), offset: z.number().int().nonnegative().optional(), limit: z.number().int().min(1).max(64).optional() }).strict(),
  z.object({ action: z.literal('validate'), jobId: id }).strict(),
  z.object({ action: z.enum(['run', 'resume']), jobId: id, expectedRevision: z.number().int().nonnegative(), approve: z.boolean().optional() }).strict(),
  z.object({ action: z.enum(['pause', 'cancel']), jobId: id }).strict(),
]);

export function expandHousingRecipe(input: unknown): ModelingPlan['definitions'][number]['operations'] {
  const recipe = housingRecipeInput.parse(input);
  if (recipe.profile) for (const axis of [0, 1]) {
    const coordinates = recipe.profile.map(p => p[axis]);
    if (Math.abs(Math.max(...coordinates) - Math.min(...coordinates) - recipe.dimensions[axis]) > 1e-9)
      throw new Error('Profile span must match explicit housing X/Y dimensions; no silent profile scaling.');
  }
  const evidence = { kind: 'proposal' as const, confidence: 1, reason: 'Explicit housing recipe parameters; not recovered source design history.' };
  const result: ModelingPlan['definitions'][number]['operations'] = [
    { id: 'base', feature: recipe.profile ? { kind: 'extrude', profile: recipe.profile, depth: recipe.dimensions[2], direction: 'symmetric' } :
      { kind: 'box', dimensions: recipe.dimensions }, required: true, dependsOn: [], evidence },
  ];
  for (const tab of recipe.tabs) result.push({ id: tab.id, required: tab.required, dependsOn: [result.at(-1)!.id], evidence,
    feature: { kind: 'boolean', operation: 'union', tool: { kind: 'box', dimensions: tab.dimensions }, position: tab.position } });
  for (const bore of recipe.bores) result.push({ id: bore.id, required: bore.required, dependsOn: [result.at(-1)!.id], evidence,
    feature: { kind: 'boolean', operation: 'subtract', tool: { kind: 'cylinder', radius: bore.radius, height: recipe.dimensions[2] * 2 },
      position: bore.position } });
  for (const op of result) if (!isModelingMeshFeature(op.feature)) validateCadFeature(op.feature);
  if (new Set(result.map(op => op.id)).size !== result.length) throw new Error('Recipe feature IDs must be unique, including reserved base.');
  return result;
}

export function readModelingPlan(value: unknown, options: { legacyLedger?: boolean } = {}): ModelingPlan {
  if (new TextEncoder().encode(JSON.stringify(value)).length > 240 * 1024) throw new Error('Plan exceeds 240 KiB; bridge envelope is limited to 256 KiB.');
  const plan = modelingPlanInput.parse(value);
  // Do not alter hashes/semantics of existing native receipts during ledger recovery.
  if (!options.legacyLedger) plan.quality ??= { mode: 'budget-first' };
  const unique = (ids: string[], label: string) => { if (new Set(ids).size !== ids.length) throw new Error(`Duplicate ${label} ID.`); };
  unique(plan.source.inventory.map(s => s.id), 'source');
  unique(plan.source.inventory.flatMap(s => s.occurrenceIds), 'source occurrence');
  unique(plan.definitions.map(d => d.id), 'definition');
  unique(plan.instances.map(i => i.id), 'instance');
  unique(plan.connectors.map(c => c.id), 'connector');
  unique(plan.connectors.map(c => c.identity.connectorId), 'connector identity');
  unique(plan.requirements.map(r => r.id), 'requirement');
  const sourceIds = new Set(plan.source.inventory.map(s => s.id));
  // This vertical slice accepts already-normalized source frames, not silent axis conversion.
  if (plan.source.mapping.some((n, i) => n !== (i % 5 === 0 ? 1 : 0))) throw new Error('Only identity source mapping is supported. Normalize placements exactly once before submitting.');
  for (const d of plan.definitions) {
    if (!sourceIds.has(d.sourceId)) throw new Error(`Missing source ${d.sourceId}.`);
    if (!plan.source.inventory.find(s => s.id === d.sourceId)!.retained) throw new Error(`Definition ${d.id} references an omitted source.`);
    unique(d.operations.map(o => o.id), 'operation');
    const meshOperations = d.operations.filter(o => isModelingMeshFeature(o.feature));
    if (meshOperations.length && (d.operations.length !== 1 || meshOperations.length !== 1))
      throw new Error('A coarse mesh definition has one create operation; split independent parts, never mix mesh/CAD chains.');
    if (plan.quality?.mode === 'budget-first') {
      if (!meshOperations.length && (!d.nativeJustification || !d.triangleAllowance))
        throw new Error(`Budget-first definition ${d.id} requires coarse mesh or explicit nativeJustification + triangleAllowance.`);
      if (!meshOperations.length && (d.operations.length > 4 || d.operations.some(o => ['fillet', 'chamfer', 'face-extrude', 'face-offset', 'face-split'].includes(o.feature.kind))))
        throw new Error('Budget-first excludes decorative CAD history/face recreation. Use coarse geometry or explicitly approved advanced-native mode.');
      for (const op of meshOperations) {
        const f = op.feature;
        if (isModelingMeshFeature(f) && (f.segments > 12 || f.kind === 'mesh-tube-path' && f.points.length > 12 ||
            f.kind === 'mesh-revolve' && f.profile.length > 16 || f.kind === 'mesh-primitive' && (f.profile?.length ?? 0) > 16))
          throw new Error('Budget-first coarse limits: <=12 radial sides/path stations, <=16 profile points; advanced-native intent is explicit.');
      }
    }
    const seen = new Set<string>();
    for (const [index, op] of d.operations.entries()) {
      if (isModelingMeshFeature(op.feature)) {
        if (op.dependsOn.length) throw new Error('A single coarse create operation cannot reference prior features.');
        modelingMeshTriangles(op.feature); seen.add(op.id); continue;
      }
      validateCadFeature(op.feature);
      if (op.dependsOn.some(id => !seen.has(id))) throw new Error(`Operation ${op.id} has missing/forward dependencies.`);
      if (index === 0 && !isCadPrimitive(op.feature)) throw new Error('First operation must create a native primitive/profile.');
      if (index > 0 && isCadPrimitive(op.feature)) throw new Error('Subsequent operations must be native body features.');
      seen.add(op.id);
    }
  }
  const seen = new Set<string>();
  unique(plan.instances.map(i => i.sourceOccurrenceId), 'planned source occurrence');
  for (const instance of plan.instances) {
    if (!plan.definitions.some(d => d.id === instance.definitionId)) throw new Error(`Missing definition ${instance.definitionId}.`);
    if (!plan.source.inventory.some(s => s.occurrenceIds.includes(instance.sourceOccurrenceId))) throw new Error(`Missing source occurrence ${instance.sourceOccurrenceId}.`);
    if (instance.dependsOn.some(id => !seen.has(id))) throw new Error(`Instance ${instance.id} has cyclic/forward dependencies. Order dependencies first.`);
    seen.add(instance.id);
  }
  for (const c of plan.connectors) {
    if (!seen.has(c.parentInstanceId)) throw new Error(`Missing connector parent ${c.parentInstanceId}.`);
    if (c.grid.pinCount > c.grid.rows * c.grid.columns) throw new Error('Connector pinCount exceeds grid capacity.');
  }
  for (const r of plan.requirements) {
    if (!seen.has(r.instanceId)) throw new Error(`Missing required instance ${r.instanceId}.`);
    const check = r.check;
    if (check.kind === 'connector' && !plan.connectors.some(c => c.id === check.connectorId && c.parentInstanceId === r.instanceId))
      throw new Error(`Required connector ${check.connectorId} is missing or has the wrong parent.`);
  }
  const count = plan.instances.reduce((n, i) => n + plan.definitions.find(d => d.id === i.definitionId)!.operations.length + 1, 1) + plan.connectors.length;
  if (count > plan.budget.maxOperations || plan.instances.length > plan.budget.maxInstances) throw new Error('Plan exceeds operation/instance budget.');
  for (const source of plan.source.inventory) if (!source.retained && !source.omissionReason) throw new Error(`Omitted source ${source.id} requires an omission reason.`);
  if (plan.quality?.mode === 'budget-first' && modelingPlanCost(plan).allocatedTriangles > plan.budget.triangles)
    throw new Error('Coarse primitive/native reservation allocation exceeds job triangle budget before construction. Simplify/replan; do not defer to Ultra Low.');
  if (plan.requirements.some(r => r.required && r.evidence.confidence < .7) ||
      plan.connectors.some(c => c.required && c.evidence.confidence < .7)) plan.approvalRequired = true;
  return plan;
}

/** Portable artifact contract; this module does not import the native document or editor. */
import { z } from 'zod';
import type { MechanismDefinition, RigDefinition } from '../mechanism/types';
import { compileMechanism, decodeMechanismDefinition } from '../mechanism/validate';
import { solveMechanism } from '../mechanism/solve';
import { inspectGlb } from './runtime';
import { mechanismJointTransform, transformsAgree } from './mechanismTransforms';

export const MECHANISM_FORMAT_VERSION = 1;
export const MAX_MECHANISM_BYTES = 8 * 1024 * 1024;
export const MECHANISM_CAPABILITIES = [
  'directJoint', 'cyclicJoint', 'planarCylinder', 'planarFourBar', 'planarProfiles',
  'parallelPrismClearance', 'continuousRotation', 'controlActions', 'absoluteZeroFrames',
] as const;

const finite = z.number().finite();
const vec3 = z.tuple([finite, finite, finite]);
const quat = z.tuple([finite, finite, finite, finite]).refine(q => Math.abs(Math.hypot(...q) - 1) < 1e-6, 'Quaternion must be normalized.');
const transform = z.object({ position: vec3, rotation: quat, scale: vec3.refine(s => s.every(v => v > 0), 'Positive scale is required.') }).strict();
const id = z.string().min(1).max(256).refine(s => !['__proto__', 'constructor', 'prototype'].includes(s));
const joint = z.object({
  motion: z.enum(['rotate', 'translate']), axis: vec3.refine(v => Math.abs(Math.hypot(...v) - 1) < 1e-6),
  restValue: finite, limits: z.object({ min: finite, max: finite }).strict().refine(l => l.min < l.max),
}).strict();
const rigSchema = z.object({ objects: z.record(id, z.object({
  id, parentId: id.nullable(), transform, joint: joint.optional(),
}).strict()) }).strict();
const bindingSchema = z.object({
  objectId: id, nodeIndex: z.number().int().nonnegative(), parentNodeIndex: z.number().int().nonnegative().nullable(),
  rest: transform,
}).strict();
const envelope = z.object({
  format: z.literal('module-studio-mechanism'), version: z.literal(1),
  coordinates: z.object({ units: z.literal('meters'), upAxis: z.literal('+Y'), frontAxis: z.literal('+Z'), quaternion: z.literal('xyzw'), angles: z.literal('radians') }).strict(),
  requiredFeatures: z.array(z.string().min(1).max(100)).max(32),
  optionalFeatures: z.array(z.string().min(1).max(100)).max(32),
  asset: z.object({ sha256: z.string().regex(/^[a-f0-9]{64}$/), byteLength: z.number().int().positive(), rootId: id, rootNodeIndex: z.number().int().nonnegative() }).strict(),
  rig: rigSchema, bindings: z.array(bindingSchema).min(1).max(20_000),
  mechanisms: z.array(z.unknown()).min(1).max(128),
}).strict();
export type MechanismBinding = z.infer<typeof bindingSchema>;
export type MechanismSidecar = Omit<z.infer<typeof envelope>, 'mechanisms'> & { mechanisms: MechanismDefinition[] };

function fail(message: string): never { throw new Error(`ASSET_BINDING_MISMATCH: ${message}`); }

function boundedShape(value: unknown): void {
  const queue: { value: unknown; depth: number }[] = [{ value, depth: 0 }];
  let count = 0;
  while (queue.length) {
    const entry = queue.pop()!;
    if (++count > 200_000 || entry.depth > 48) throw new Error('Mechanism JSON exceeds shape limits.');
    if (entry.value && typeof entry.value === 'object') {
      if (Object.keys(entry.value).length + queue.length + count > 200_000) throw new Error('Mechanism JSON exceeds shape limits.');
      for (const [key, child] of Object.entries(entry.value)) {
        if (['__proto__', 'constructor', 'prototype'].includes(key)) throw new Error('Unsafe mechanism property.');
        queue.push({ value: child, depth: entry.depth + 1 });
      }
    }
  }
}

export function decodeMechanismSidecar(bytes: Uint8Array | string): MechanismSidecar {
  if (typeof bytes === 'string' && bytes.length > MAX_MECHANISM_BYTES) throw new Error('Mechanism sidecar exceeds the 8 MiB limit.');
  const size = typeof bytes === 'string' ? new TextEncoder().encode(bytes).byteLength : bytes.byteLength;
  if (!size || size > MAX_MECHANISM_BYTES) throw new Error('Mechanism sidecar exceeds the 8 MiB limit.');
  const value: unknown = JSON.parse(typeof bytes === 'string' ? bytes : new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  boundedShape(value);
  const parsed = envelope.parse(value);
  const mechanisms = parsed.mechanisms.map(value => {
    const result = decodeMechanismDefinition(value);
    if (!result.ok) throw new Error(result.diagnostics.map(d => d.message).join('; '));
    return result.value;
  });
  const sidecar: MechanismSidecar = { ...parsed, mechanisms };
  validateSidecar(sidecar);
  return sidecar;
}

function validateSidecar(sidecar: MechanismSidecar): void {
  if (new Set(sidecar.requiredFeatures).size !== sidecar.requiredFeatures.length ||
      sidecar.requiredFeatures.some(feature => !(MECHANISM_CAPABILITIES as readonly string[]).includes(feature))) fail('Unknown or duplicate required feature.');
  for (const feature of requiredMechanismFeatures(sidecar.mechanisms)) if (!sidecar.requiredFeatures.includes(feature)) fail(`Missing required feature ${feature}.`);
  const ids = new Set<string>(), indices = new Set<number>();
  for (const binding of sidecar.bindings) {
    if (ids.has(binding.objectId) || indices.has(binding.nodeIndex)) fail('Duplicate binding.');
    ids.add(binding.objectId); indices.add(binding.nodeIndex);
    if (!sidecar.rig.objects[binding.objectId]) fail('Binding references an absent rig object.');
  }
  if (ids.size !== Object.keys(sidecar.rig.objects).length) fail('Rig objects and bindings disagree.');
  const byId = new Map(sidecar.bindings.map(binding => [binding.objectId, binding]));
  for (const [key, object] of Object.entries(sidecar.rig.objects)) {
    if (object.id !== key) fail('Rig object key and identity disagree.');
    const binding = byId.get(key)!;
    const parent = object.parentId === null ? null : byId.get(object.parentId)?.nodeIndex;
    if (parent === undefined || parent !== binding.parentNodeIndex) fail('Rig hierarchy and node bindings disagree.');
    const rest = object.joint ? mechanismJointTransform(object.transform, object.joint, object.joint.restValue) : object.transform;
    if (!transformsAgree(rest, binding.rest)) fail(`Zero frame and rest disagree for ${key}.`);
  }
  const root = byId.get(sidecar.asset.rootId);
  if (!root || root.nodeIndex !== sidecar.asset.rootNodeIndex || root.parentNodeIndex !== null) fail('Export root is invalid.');
  const connected = new Set<string>([sidecar.asset.rootId]);
  for (const id of ids) {
    const path = new Set<string>(); let current: string | null = id;
    while (current !== null && !connected.has(current)) {
      if (path.has(current)) fail('Cyclic rig hierarchy.');
      path.add(current); current = sidecar.rig.objects[current]?.parentId ?? null;
    }
    if (current === null) fail('Rig object lies outside the exported root.');
    path.forEach(id => connected.add(id));
  }
  const mechanismIds = new Set<string>(), writers = new Set<string>();
  for (const definition of sidecar.mechanisms) {
    if (mechanismIds.has(definition.id)) fail('Duplicate mechanism identity.');
    mechanismIds.add(definition.id);
    const compiled = compileMechanism(definition, sidecar.rig);
    if (!compiled.ok) throw new Error(compiled.diagnostics.map(d => d.message).join('; '));
    const defaults = solveMechanism(compiled.mechanism, {});
    if (!defaults.ok) throw new Error(defaults.diagnostics.map(d => d.message).join('; '));
    for (const id of compiled.mechanism.ownedJointIds) {
      if (writers.has(id)) fail(`Duplicate mechanism writer ${id}.`);
      writers.add(id);
      const object = sidecar.rig.objects[id];
      const solvedRest = mechanismJointTransform(object.transform, { ...object.joint!, continuous: compiled.mechanism.continuousJointIds.includes(id) }, defaults.jointValues[id]);
      if (!transformsAgree(solvedRest, byId.get(id)!.rest)) fail(`Default controls and exported rest disagree for ${id}.`);
    }
  }
  for (const definition of sidecar.mechanisms) for (const id of definition.externalJointIds ?? []) {
    if (writers.has(id)) fail(`External input competes with a mechanism writer ${id}.`);
  }
}

export function requiredMechanismFeatures(definitions: readonly MechanismDefinition[]): string[] {
  return [...new Set(['absoluteZeroFrames', ...definitions.flatMap(definition => [
    ...definition.constraints.map(c => c.type), ...definition.clearance.map(c => c.type),
    ...(definition.clearance.length ? ['parallelPrismClearance'] : []),
    ...(definition.actions.length ? ['controlActions'] : []),
    ...(definition.controls.some(c => c.semantics === 'continuous') ? ['continuousRotation'] : []),
  ])])].sort();
}

export async function mechanismAssetHash(bytes: ArrayBuffer): Promise<string> {
  const hash = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(hash)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

const gltfNode = z.object({
  name: z.string().optional(), children: z.array(z.number().int().nonnegative()).optional(),
  translation: vec3.optional(), rotation: quat.optional(), scale: vec3.optional(),
  matrix: z.unknown().optional(), extras: z.unknown().optional(),
}).passthrough();
const semanticObject = z.object({ moduleEditor: z.object({ objectId: z.string() }).passthrough() }).passthrough();

export function mechanismGlbNodes(bytes: ArrayBuffer) {
  const json = inspectGlb(bytes);
  const nodes = z.array(gltfNode).min(1).max(100_000).parse(json.nodes);
  const parents = new Map<number, number>();
  nodes.forEach((node, index) => {
    if (node.matrix !== undefined) fail('Runtime rig requires explicit TRS, not matrix nodes.');
    for (const child of node.children ?? []) {
      if (child >= nodes.length || child === index || parents.has(child)) fail('Invalid GLB node hierarchy.');
      parents.set(child, index);
    }
  });
  const visited = new Set<number>();
  for (let i = 0; i < nodes.length; i++) {
    const seen = new Set<number>(); let current: number | undefined = i;
    while (current !== undefined && !visited.has(current)) {
      if (seen.has(current)) fail('Cyclic GLB hierarchy.');
      seen.add(current); current = parents.get(current);
    }
    seen.forEach(index => visited.add(index));
  }
  return { nodes, parents };
}

export async function verifyMechanismAsset(bytes: ArrayBuffer, sidecar: MechanismSidecar): Promise<void> {
  // Revalidate even a caller-provided typed object; TypeScript is not a trust boundary.
  const validated = decodeMechanismSidecar(JSON.stringify(sidecar));
  if (bytes.byteLength !== validated.asset.byteLength || await mechanismAssetHash(bytes) !== validated.asset.sha256) fail('GLB SHA256 or byte length differs.');
  const { nodes, parents } = mechanismGlbNodes(bytes);
  for (const binding of validated.bindings) {
    const node = nodes[binding.nodeIndex];
    if (!node || (parents.get(binding.nodeIndex) ?? null) !== binding.parentNodeIndex) fail('Exported hierarchy differs.');
    const semantic = semanticObject.safeParse(node.extras);
    if (semantic.success && semantic.data.moduleEditor.objectId !== binding.objectId) fail(`Exported semantic identity differs for ${binding.objectId}.`);
    const local = { position: node.translation ?? [0, 0, 0] as [number, number, number], rotation: node.rotation ?? [0, 0, 0, 1] as [number, number, number, number], scale: node.scale ?? [1, 1, 1] as [number, number, number] };
    if (!transformsAgree(local, binding.rest)) fail(`Exported rest TRS differs for ${binding.objectId}.`);
  }
}

export async function createMechanismSidecar(rig: RigDefinition, mechanisms: MechanismDefinition[], rootId: string, bytes: ArrayBuffer, exportedNodeBindings: Readonly<Record<string, number>>): Promise<MechanismSidecar> {
  if (!exportedNodeBindings || typeof exportedNodeBindings !== 'object' || Array.isArray(exportedNodeBindings)) fail('Verified exporter node bindings are required.');
  const { nodes, parents } = mechanismGlbNodes(bytes);
  const indexById = new Map<string, number>();
  for (const objectId of Object.keys(rig.objects)) {
    const index = exportedNodeBindings[objectId];
    if (!Object.hasOwn(exportedNodeBindings, objectId) || !Number.isInteger(index) || !nodes[index]) fail(`Missing exporter binding for ${objectId}.`);
    const semantic = semanticObject.safeParse(nodes[index].extras);
    if (semantic.success && semantic.data.moduleEditor.objectId !== objectId) fail(`Exported semantic identity differs for ${objectId}.`);
    indexById.set(objectId, index);
  }
  const bindings = Object.values(rig.objects).map(object => {
    const nodeIndex = indexById.get(object.id);
    if (nodeIndex === undefined) fail(`Missing exported object ${object.id}.`);
    const node = nodes[nodeIndex];
    return { objectId: object.id, nodeIndex, parentNodeIndex: parents.get(nodeIndex) ?? null,
      rest: { position: node.translation ?? [0, 0, 0] as [number, number, number], rotation: node.rotation ?? [0, 0, 0, 1] as [number, number, number, number], scale: node.scale ?? [1, 1, 1] as [number, number, number] } };
  });
  const rootNodeIndex = indexById.get(rootId);
  if (rootNodeIndex === undefined) fail('Export root is missing.');
  const sidecar: MechanismSidecar = {
    format: 'module-studio-mechanism', version: 1,
    coordinates: { units: 'meters', upAxis: '+Y', frontAxis: '+Z', quaternion: 'xyzw', angles: 'radians' },
    requiredFeatures: requiredMechanismFeatures(mechanisms), optionalFeatures: [],
    asset: { sha256: await mechanismAssetHash(bytes), byteLength: bytes.byteLength, rootId, rootNodeIndex },
    rig, bindings, mechanisms,
  };
  return decodeMechanismSidecar(JSON.stringify(sidecar));
}

export function encodeMechanismSidecar(sidecar: MechanismSidecar): Uint8Array {
  const text = JSON.stringify(sidecar);
  decodeMechanismSidecar(text);
  return new TextEncoder().encode(text);
}

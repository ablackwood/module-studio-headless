import type { GeometrySource, Project, SolidBooleanSource } from '../model/types';
import { sourceDependencies } from '../model/source-usage';
import { checkedAffine, GENERAL_SOLID_LIMITS, inspectSolidMesh, SOLID_KERNEL, SOLID_POLICY } from './kernel';
import type { EditableMeshSource } from '../model/types';
const validatedMeshes = new Map<string, number>();
let meshValidationBytes = 0;
export function adoptWorkerMeshValidation(mesh: EditableMeshSource, verifiedSignature: string): void {
  const signature = JSON.stringify(mesh);
  if (signature !== verifiedSignature) throw new Error('STALE_VALIDATION: canonical mesh changed after worker validation.');
  if (validatedMeshes.has(signature)) return;
  validatedMeshes.set(signature, signature.length * 2); meshValidationBytes += signature.length * 2;
  while (meshValidationBytes > 16 * 1024 * 1024 || validatedMeshes.size > 64) {
    const key = validatedMeshes.keys().next().value!;
    meshValidationBytes -= validatedMeshes.get(key)!; validatedMeshes.delete(key);
  }
}

export function fingerprint(value: unknown): string {
  const text = JSON.stringify(value);
  let a = 2166136261, b = 5381;
  for (let i = 0; i < text.length; i++) { a = Math.imul(a ^ text.charCodeAt(i), 16777619); b = Math.imul(b, 33) ^ text.charCodeAt(i); }
  return `${text.length}:${(a >>> 0).toString(16)}:${(b >>> 0).toString(16)}`;
}
export function solidInputFingerprint(source: SolidBooleanSource, sources: Project['geometrySourcesById']): string {
  const visited = new Set<string>(), active = new Set<string>(), dependencies: GeometrySource[] = [];
  const visit = (id: string, depth: number) => {
    if (active.has(id)) throw new Error(`SOURCE_CYCLE: ${id}.`);
    if (depth > GENERAL_SOLID_LIMITS.graphDepth) throw new Error('BUDGET: source graph depth exceeds 64.');
    if (visited.has(id)) return;
    const dependency = Object.hasOwn(sources, id) ? sources[id] : undefined;
    if (!dependency) throw new Error(`SOURCE_REFERENCE: missing ${id}.`);
    if (visited.size >= GENERAL_SOLID_LIMITS.graphNodes) throw new Error('BUDGET: source graph exceeds 256 nodes.');
    visited.add(id); active.add(id); dependencies.push(dependency);
    sourceDependencies(dependency).forEach(child => visit(child, depth + 1));
    active.delete(id);
  };
  sourceDependencies(source).forEach(id => visit(id, 1));
  return fingerprint([source.operation, source.targetSourceId, source.targetMaterialId, source.tools,
    source.generatedMaterialId, source.metersPerTile, source.materialSnapshots, source.kernel, source.policy, dependencies]);
}
export function refreshSolidFingerprints(source: SolidBooleanSource, sources: Project['geometrySourcesById']): void {
  source.resultFingerprint = fingerprint(source.evaluated);
  source.inputFingerprint = solidInputFingerprint(source, sources);
}
export function validateSolidSource(source: SolidBooleanSource, sources: Project['geometrySourcesById']): void {
  if (source.version !== 1 || source.kernel !== SOLID_KERNEL || !(Number.isInteger(source.policy) && source.policy >= 1 && source.policy <= SOLID_POLICY)) throw new Error('SOLID_VERSION: unsupported kernel or geometry policy; explicit rebuild required.');
  if (!['union', 'subtract', 'intersect'].includes(source.operation) || !Array.isArray(source.tools) ||
      source.tools.length < 1 || source.tools.length > GENERAL_SOLID_LIMITS.tools) throw new Error('SOLID_OPTIONS: unknown operation or invalid tool count.');
  if (!(source.metersPerTile > 0) || !Number.isFinite(source.metersPerTile)) throw new Error('SOLID_UV: invalid metres per tile.');
  if (!source.materialSnapshots || typeof source.materialSnapshots !== 'object' || Array.isArray(source.materialSnapshots) ||
      Object.values(source.materialSnapshots).some(value => typeof value !== 'string' || !value)) throw new Error('SOLID_MATERIALS: invalid snapshot map.');
  if (typeof source.targetLabel !== 'string' || source.targetLabel.length > 10000 ||
      source.tools.some(tool => typeof tool.label !== 'string' || tool.label.length > 10000)) throw new Error('SOLID_LABEL: invalid operand label.');
  source.tools.forEach(tool => checkedAffine(tool.matrix));
  if (solidInputFingerprint(source, sources) !== source.inputFingerprint) throw new Error('SOLID_FINGERPRINT: retained inputs do not match the evaluated record.');
  if (!source.evaluated || source.evaluated.id !== `${source.id}:mesh` || source.resultFingerprint !== fingerprint(source.evaluated)) throw new Error('SOLID_FINGERPRINT: invalid canonical result.');
  const signature = JSON.stringify(source.evaluated);
  if (!validatedMeshes.has(signature)) {
    inspectSolidMesh(source.evaluated); adoptWorkerMeshValidation(source.evaluated, signature);
  }
}

export function refreshSolidGraph(sources: Project['geometrySourcesById']): void {
  const visited = new Set<string>(), active = new Set<string>();
  const visit = (id: string) => {
    if (visited.has(id)) return;
    if (active.has(id)) throw new Error('SOURCE_CYCLE: cannot refresh fingerprints.');
    active.add(id);
    const source = sources[id];
    sourceDependencies(source).forEach(visit);
    if (source.type === 'solidBoolean') refreshSolidFingerprints(source, sources);
    active.delete(id); visited.add(id);
  };
  Object.keys(sources).forEach(visit);
}

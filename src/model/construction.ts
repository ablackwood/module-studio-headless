import { cloneDocument, newId, owns, unlockedObjectById } from './helpers';
import { requireEditableSource } from './modeling';
import { approveConstructionChange, requireUniqueSource } from './source-usage';
import type { BooleanSource, GeometrySource, PrimitiveSource, Project, SceneObject, Transform, Vec3 } from './types';
import { validateProject } from './validation';

export interface BooleanOperationOptions {
  operation: 'union' | 'subtract';
  cutterDimensions: Vec3;
  cutterTransform: Transform;
  cutMaterialId?: string;
}

function leaf(project: Project, objectId: string, unitScale = false): { object: SceneObject; source: GeometrySource } {
  const object = unlockedObjectById(project, objectId);
  if (object.kind !== 'mesh' || object.childIds.length) throw new Error('Select an unlocked leaf mesh for construction, not a module, assembly or connector.');
  if (!object.sourceId || !owns(project.geometrySourcesById, object.sourceId)) throw new Error('The mesh has no geometry source.');
  if (!Array.isArray(object.transform.scale) || object.transform.scale.length !== 3 || !object.transform.scale.every(value => Number.isFinite(value) && value > 0)) {
    throw new Error('Mesh scale must contain three positive finite values.');
  }
  if (unitScale && object.transform.scale.some(value => value !== 1)) throw new Error('Boolean add/update requires unit leaf scale. Reset scale or convert the result to editable to bake scale.');
  return { object, source: project.geometrySourcesById[object.sourceId] };
}

function checked(project: Project): void {
  const issues = validateProject(project);
  if (issues.length) throw new Error(issues.slice(0, 12).map(issue => `${issue.code}: ${issue.message}`).join('\n'));
}

function operationSource(id: string, baseSourceId: string, cutterSourceId: string, options: BooleanOperationOptions): BooleanSource {
  if (!options || typeof options !== 'object') throw new Error('Boolean operation options are required.');
  return {
    id, type: 'boolean', baseSourceId, cutterSourceId,
    operation: options.operation, cutterTransform: cloneDocument(options.cutterTransform),
    ...(options.cutMaterialId !== undefined ? { cutMaterialId: options.cutMaterialId } : {}),
  };
}

/** Draft mutators. All candidate geometry is evaluated before publication. */
export function addBooleanOperation(project: Project, objectId: string, options: BooleanOperationOptions): string {
  const { object, source } = leaf(project, objectId, true);
  const cutterId = newId(), sourceId = newId();
  const operation = operationSource(sourceId, source.id, cutterId, options);
  const cutter: PrimitiveSource = { id: cutterId, type: 'primitive', primitive: 'box', dimensions: cloneDocument(options.cutterDimensions) };
  const candidate: Project = {
    ...project,
    geometrySourcesById: { ...project.geometrySourcesById, [cutterId]: cutter, [sourceId]: operation },
    objectsById: { ...project.objectsById, [objectId]: { ...object, sourceId } },
  };
  checked(candidate);
  project.geometrySourcesById[cutterId] = cutter;
  project.geometrySourcesById[sourceId] = operation;
  object.sourceId = sourceId;
  return sourceId;
}

export function updateBooleanOperation(project: Project, objectId: string, options: BooleanOperationOptions): void {
  const { source } = leaf(project, objectId, true);
  if (source.type !== 'boolean') throw new Error('Select a boolean result to update its latest operation.');
  requireUniqueSource(project, objectId, true);
  const originalCutter = project.geometrySourcesById[source.cutterSourceId];
  if (!originalCutter || originalCutter.type !== 'primitive' || originalCutter.primitive !== 'box') {
    throw new Error('Update latest operation requires a retained box cutter. Add a new operation for a graph cutter.');
  }
  const cutterReferences = Object.values(project.geometrySourcesById).reduce((count, candidate) =>
    count + (candidate.type === 'boolean' ? Number(candidate.baseSourceId === originalCutter.id) + Number(candidate.cutterSourceId === originalCutter.id) : 0), 0);
  if (cutterReferences !== 1) throw new Error('The latest cutter is reused inside retained history. Add a new operation rather than changing earlier cuts.');
  const operation = operationSource(source.id, source.baseSourceId, source.cutterSourceId, options);
  const cutter = { ...originalCutter, dimensions: cloneDocument(options.cutterDimensions) };
  const candidate: Project = { ...project, geometrySourcesById: { ...project.geometrySourcesById, [source.id]: operation, [cutter.id]: cutter } };
  checked(candidate);
  project.geometrySourcesById[source.id] = operation;
  project.geometrySourcesById[cutter.id] = cutter;
  approveConstructionChange(project, source.id);
  approveConstructionChange(project, cutter.id);
}

export function convertBooleanToEditable(project: Project, objectId: string): string {
  const { source } = leaf(project, objectId);
  if (source.type !== 'boolean' && source.type !== 'solidBoolean') throw new Error('Select a boolean result to convert to editable geometry.');
  checked(project);
  return requireEditableSource(project, objectId).source.id;
}

export function setMeshProfile(project: Project, objectId: string, points: [number, number][], dimensions: Vec3): void {
  const { source } = leaf(project, objectId);
  if (source.type !== 'primitive' || source.primitive !== 'profile') throw new Error('Select a primitive profile to edit its outline.');
  requireUniqueSource(project, objectId);
  const updated: PrimitiveSource = { ...source, profile: cloneDocument(points), dimensions: cloneDocument(dimensions) };
  checked({ ...project, geometrySourcesById: { ...project.geometrySourcesById, [source.id]: updated } });
  project.geometrySourcesById[source.id] = updated;
}

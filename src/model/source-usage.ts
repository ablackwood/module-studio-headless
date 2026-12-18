import { owns, unlockedObjectById } from './helpers';
import type { GeometrySource, Project } from './types';

export function sourceDependencies(source: GeometrySource): string[] {
  return source.type === 'boolean' ? [source.baseSourceId, source.cutterSourceId] :
    source.type === 'solidBoolean' ? [source.targetSourceId, ...source.tools.map(tool => tool.sourceId)] : [];
}

/** Includes placements reached through any number of retained construction edges. */
export function sourceObjectIds(project: Project, sourceId: string): string[] {
  const dependents = new Set([sourceId]), pending = [sourceId];
  const parents = new Map<string, string[]>();
  for (const source of Object.values(project.geometrySourcesById)) {
    for (const child of sourceDependencies(source)) {
      const entries = parents.get(child) ?? [];
      entries.push(source.id); parents.set(child, entries);
    }
  }
  while (pending.length) {
    for (const parent of parents.get(pending.pop()!) ?? []) {
      if (!dependents.has(parent)) { dependents.add(parent); pending.push(parent); }
    }
  }
  return Object.values(project.objectsById).filter(object => object.sourceId && dependents.has(object.sourceId)).map(object => object.id);
}

export function sourceGraphIds(project: Pick<Project, 'geometrySourcesById'>, sourceId: string): Set<string> {
  const result = new Set<string>(), pending = [sourceId];
  while (pending.length) {
    const id = pending.pop()!;
    if (result.has(id)) continue;
    if (!owns(project.geometrySourcesById, id)) throw new Error(`Missing geometry source "${id}".`);
    result.add(id);
    const source = project.geometrySourcesById[id];
    pending.push(...sourceDependencies(source));
  }
  return result;
}

/** Retained, unplaced operations count as owners too; editing cannot rewrite history. */
export function requireUniqueSource(project: Project, objectId: string, wholeGraph = false): void {
  const object = unlockedObjectById(project, objectId);
  if (!object.sourceId) throw new Error('The mesh has no geometry source.');
  const graph = wholeGraph ? sourceGraphIds(project, object.sourceId) : new Set([object.sourceId]);
  for (const id of graph) {
    for (const user of sourceObjectIds(project, id)) {
      if (user !== objectId) {
        unlockedObjectById(project, user);
        throw new Error('This geometry source is shared, including indirect construction dependencies. Make unique before editing.');
      }
    }
  }
  for (const source of Object.values(project.geometrySourcesById)) {
    if (!graph.has(source.id) && sourceDependencies(source).some(id => graph.has(id))) {
      throw new Error('This geometry source is shared by retained construction history. Make unique before editing.');
    }
  }
}

const approvedChanges = new WeakMap<Project, Map<string, string>>();

/** Internal command authorization is bound to the exact evaluated replacement. */
export function approveConstructionChange(project: Project, sourceId: string): void {
  const changes = approvedChanges.get(project) ?? new Map<string, string>();
  changes.set(sourceId, JSON.stringify(project.geometrySourcesById[sourceId]));
  approvedChanges.set(project, changes);
}

export function protectConstructionDependencies(previous: Project, next: Project): void {
  const dependencies = new Set<string>();
  for (const source of [...Object.values(previous.geometrySourcesById), ...Object.values(next.geometrySourcesById)]) {
    if (sourceDependencies(source).length) {
      dependencies.add(source.id); sourceDependencies(source).forEach(id => dependencies.add(id));
    }
  }
  for (const id of dependencies) {
    if (!owns(previous.geometrySourcesById, id)) continue;
    const serialized = JSON.stringify(next.geometrySourcesById[id]);
    if (JSON.stringify(previous.geometrySourcesById[id]) === serialized) continue;
    for (const objectId of sourceObjectIds(previous, id)) unlockedObjectById(previous, objectId);
    if (approvedChanges.get(next)?.get(id) !== serialized || serialized === undefined) {
      throw new Error('This source is used by retained boolean construction. Make unique before primitive/editable edits, or use Update latest operation.');
    }
  }
  const retainedMaterials = new Set(Object.values(previous.geometrySourcesById)
    .flatMap(source => source.type === 'solidBoolean' ? Object.values(source.materialSnapshots) : []));
  for (const id of retainedMaterials) {
    if (JSON.stringify(previous.materialsById[id]) !== JSON.stringify(next.materialsById[id])) {
      throw new Error('Retained Boolean material snapshots are immutable. Assign a different face material or convert the result before editing appearance.');
    }
    const material = previous.materialsById[id];
    for (const assetId of [material?.baseColorAssetId, material?.normalAssetId]) if (assetId) {
      const oldAsset = previous.assetsById[assetId], nextAsset = next.assetsById[assetId];
      const metadata = (asset: typeof oldAsset) => asset && { ...asset, data: undefined };
      if (!nextAsset || oldAsset.data !== nextAsset.data || JSON.stringify(metadata(oldAsset)) !== JSON.stringify(metadata(nextAsset))) {
        throw new Error('Retained Boolean texture snapshots are immutable. Use a new asset/material.');
      }
    }
  }
}

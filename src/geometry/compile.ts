import { BufferGeometry, Float32BufferAttribute, Vector3 } from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import type { GeometrySource, Project } from '../model/types';
import { compileEditableMesh } from '../topology/index';
import { GENERAL_SOLID_LIMITS } from '../solid/kernel';
import { sourceDependencies as graphDependencies } from '../model/source-usage';
import { evaluateEditingSource } from './editing';
import { buildPrimitiveGeometry } from './primitive';
import { attachSkinAttributes } from './skinning';
import { attachMorphTargets, sourceMorphTargets } from './morphTargets';
import { exportNormalMappingPolicy, prepareTangents, type NormalUvPolicy } from '../io/tangents';

const cache = new WeakMap<GeometrySource, { signature: string; dependencies: GeometrySource[]; geometry: BufferGeometry }>();

function sourceDependencies(sourceId: string, sources: Project['geometrySourcesById']): GeometrySource[] {
  const dependencies: GeometrySource[] = [], visited = new Set<string>(), pending = [sourceId];
  while (pending.length) {
    const id = pending.pop()!;
    if (visited.has(id)) continue;
    visited.add(id);
    if (visited.size > GENERAL_SOLID_LIMITS.graphNodes) throw new Error(`Boolean graph node budget exceeds ${GENERAL_SOLID_LIMITS.graphNodes}.`);
    const source = Object.hasOwn(sources, id) ? sources[id] : undefined;
    if (!source) throw new Error(`Geometry source "${id}" was not found.`);
    dependencies.push(source);
    pending.push(...graphDependencies(source));
  }
  return dependencies;
}

/** Caller owns the returned buffers; disposal/mutation cannot invalidate other placements. */
export function compileGeometry(sourceId: string, project: Project): BufferGeometry {
  const source = project.geometrySourcesById[sourceId];
  if (!source) throw new Error(`Geometry source "${sourceId}" was not found.`);
  if (source.type === 'cad') {
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(source.display.positions, 3));
    geometry.setAttribute('normal', new Float32BufferAttribute(source.display.normals, 3));
    geometry.setAttribute('uv', new Float32BufferAttribute(source.display.uvs ??
      source.display.positions.flatMap((_, i, a) => i % 3 === 0 ? [a[i], a[i + 1]] : []), 2));
    geometry.setIndex(source.display.indices);
    if (source.faceAppearance?.length) {
      const assignments = new Map(source.faceAppearance.map(a => [a.faceId, a.materialId]));
      const materialIds: (string | null)[] = [];
      let start = 0, slot = -1;
      source.display.triangleFaceIds.forEach((faceId, triangle) => {
        const materialId = assignments.get(faceId) ?? null;
        let next = materialIds.indexOf(materialId);
        if (next < 0) { next = materialIds.length; materialIds.push(materialId); }
        if (next !== slot) {
          if (slot >= 0) geometry.addGroup(start, triangle * 3 - start, slot);
          start = triangle * 3; slot = next;
        }
      });
      geometry.addGroup(start, source.display.indices.length - start, slot);
      geometry.userData.materialIds = materialIds;
    }
    geometry.userData.cad = { faces: structuredClone(source.display.faces), edges: structuredClone(source.display.edges) };
    geometry.userData.topology = { triangleFaceIds: [...source.display.triangleFaceIds], renderVertexIds: [] };
    geometry.computeBoundingBox(); geometry.computeBoundingSphere();
    return geometry;
  }
  if (source.type !== 'primitive' && source.type !== 'editableMesh' && source.type !== 'boolean' && source.type !== 'solidBoolean') {
    throw new Error(`Geometry source type "${(source as GeometrySource).type}" is not supported in this release.`);
  }
  // A retained top operation can stay identical while a nested operand is edited or replaced.
  const dependencies = sourceDependencies(sourceId, project.geometrySourcesById);
  const signature = JSON.stringify(dependencies);
  let entry = cache.get(source);
  if (!entry || entry.signature !== signature || dependencies.some((dependency, i) => entry!.dependencies[i] !== dependency)) {
    let geometry: BufferGeometry;
    try {
      const compiled = compileEditableMesh(evaluateEditingSource(sourceId, project.geometrySourcesById));
      geometry = compiled.geometry;
      geometry.userData.topology = { triangleFaceIds: compiled.triangleFaceIds, renderVertexIds: compiled.renderVertexIds };
      geometry.userData.materialIds = compiled.materialIds;
      if (source.type === 'primitive') {
        geometry.clearGroups();
        delete geometry.userData.materialIds;
      }
    } catch (error) {
      if (source.type !== 'primitive') throw error;
      // Numerically unresolved authoring features remain visible at the exact
      // generator shape, with the editing blocker exposed by the inspector.
      geometry = buildPrimitiveGeometry(source);
      geometry.clearGroups();
      geometry.userData.editingError = error instanceof Error ? error.message : String(error);
    }
    geometry.setDrawRange(0, geometry.index?.count ?? geometry.getAttribute('position').count);
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    entry?.geometry.dispose();
    entry = { signature, dependencies, geometry };
    cache.set(source, entry);
  }
  const geometry = entry.geometry.clone();
  // Three's BufferGeometry.clone shares userData; picking maps must be caller-owned too.
  geometry.userData = structuredClone(entry.geometry.userData);
  return geometry;
}

export function exportFlatShadingPolicy(geometry: BufferGeometry, project: Project, materialId?: string): boolean[] {
  const slots = geometry.userData.materialIds as (string | null)[] | undefined;
  return (slots ?? [null]).map(id => {
    const effectiveId = id ?? materialId;
    return effectiveId !== undefined && project.materialsById[effectiveId]?.flatShading === true;
  });
}

/** Consumes caller-owned buffers. glTF has no flatShading flag, so bake only the affected triangles. */
export function prepareExportGeometry(source: BufferGeometry, flatSlots: readonly boolean[], normalSlots: readonly NormalUvPolicy[] = []): BufferGeometry {
  let geometry = source;
  try {
    if (flatSlots.some(Boolean)) {
      const corners = geometry.index ? geometry.toNonIndexed() : geometry.clone();
      corners.userData = structuredClone(geometry.userData);
      geometry.dispose();
      geometry = corners;
      const positions = geometry.getAttribute('position'), normals = geometry.getAttribute('normal');
      const groups = geometry.groups.length ? geometry.groups : [{ start: 0, count: positions.count, materialIndex: 0 }];
      const a = new Vector3(), b = new Vector3(), c = new Vector3();
      for (const group of groups) {
        if (!flatSlots[group.materialIndex ?? 0]) continue;
        for (let i = group.start; i < group.start + group.count; i += 3) {
          a.fromBufferAttribute(positions, i);
          b.fromBufferAttribute(positions, i + 1);
          c.fromBufferAttribute(positions, i + 2);
          const normal = b.sub(a).cross(c.sub(a)).normalize();
          if (!normal.lengthSq() || !normal.toArray().every(Number.isFinite)) throw new Error('Cannot bake a flat normal for a degenerate triangle.');
          for (let corner = i; corner < i + 3; corner++) normals.setXYZ(corner, normal.x, normal.y, normal.z);
        }
      }
      // Reindexing invalidates authoring picking maps; export geometry is never used for editor picking.
      delete geometry.userData.topology;
    }
    if (!geometry.index) {
      const indexed = mergeVertices(geometry, 1e-8);
      geometry.dispose();
      geometry = indexed;
    }
    geometry.setDrawRange(0, geometry.index!.count);
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    // Tangent generation consumes ownership, including on failure.
  } catch (error) { geometry.dispose(); throw error; }
  return prepareTangents(geometry, normalSlots);
}

/** Export costs: excluded branches are pruned; viewport visibility does not affect export. */
export function geometryStats(project: Project, rootId?: string): { triangles: number; vertices: number; materials: number; drawCalls: number } {
  const result = { triangles: 0, vertices: 0, materials: 0, drawCalls: 0 };
  const materialIds = new Set<string | undefined>(), visited = new Set<string>();
  const walk = (id: string) => {
    if (visited.has(id)) throw new Error(`Invalid hierarchy: repeated or cyclic object "${id}".`);
    visited.add(id);
    const object = project.objectsById[id];
    if (!object) throw new Error(`Object "${id}" was not found.`);
    if (!object.exportIncluded) return;
    if (object.sourceId) {
      const compiled = compileGeometry(object.sourceId, project);
      try {
        if (object.skin) attachSkinAttributes(compiled, object.skin);
        attachMorphTargets(compiled, sourceMorphTargets(project.geometrySourcesById[object.sourceId]));
      } catch (error) { compiled.dispose(); throw error; }
      const geometry = prepareExportGeometry(compiled, exportFlatShadingPolicy(compiled, project, object.materialId),
        exportNormalMappingPolicy(compiled, project, object.materialId));
      result.vertices += geometry.getAttribute('position').count;
      result.triangles += (geometry.index?.count ?? geometry.getAttribute('position').count) / 3;
      const faceMaterials = geometry.userData.materialIds as (string | null)[] | undefined;
      if (faceMaterials) {
        for (const group of geometry.groups) {
          if (!group.count) continue;
          result.drawCalls++;
          materialIds.add(faceMaterials[group.materialIndex ?? 0] ?? object.materialId);
        }
      } else {
        result.drawCalls++;
        materialIds.add(object.materialId);
      }
      geometry.dispose();
    }
    object.childIds.forEach(walk);
  };
  (rootId ? [rootId] : project.rootObjectIds).forEach(walk);
  result.materials = materialIds.size;
  return result;
}

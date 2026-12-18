import { commitEditableSource, getEditableSource } from './modeling';
import type { Project } from './types';
import { analyze } from '../topology/validation';
import { LIMITS, project as projectPoint } from '../topology/geometry';

export interface UvProjectionOptions {
  projection: 'planar' | 'box';
  axis: 'x' | 'y' | 'z';
  metersPerTile: number;
  faceIds?: string[];
}

function selectedIds(ids: string[], available: string[], kind: string): Set<string> {
  if (!Array.isArray(ids) || !ids.length || ids.some(id => typeof id !== 'string' || !available.includes(id))) {
    throw new Error(`Select existing ${kind}; the selection is empty or stale.`);
  }
  return new Set(ids);
}

/**
 * Draft mutator; call through EditorStore.execute. UVs are source-local metres
 * divided by metersPerTile, anchored at the source origin (object scale is not
 * baked). X drops X -> YZ; Y -> XZ; Z -> XY. Box chooses each face's dominant
 * normal axis, with X then Y tie-breaking. No automatic atlas packing/flipping.
 * Reject edge-on planar projections, Float32-collapsed UV triangles, and UVs
 * outside ±1e6 rather than publishing a degenerate tangent parameterization.
 */
export function reprojectMeshUvs(project: Project, objectId: string, options: UvProjectionOptions): void {
  if (!options || !['planar', 'box'].includes(options.projection) || !['x', 'y', 'z'].includes(options.axis)) {
    throw new Error('UV projection must be planar or box with axis x, y, or z.');
  }
  if (!Number.isFinite(options.metersPerTile) || options.metersPerTile <= 0) throw new Error('Meters per tile must be positive and finite.');
  const { source } = getEditableSource(project, objectId), analysis = analyze(source);
  const selected = options.faceIds === undefined ? new Set(source.faces.map(face => face.id)) :
    selectedIds(options.faceIds, source.faces.map(face => face.id), 'faces');
  const faces = source.faces.map((face, index) => {
    if (!selected.has(face.id)) return face;
    const geometry = analysis.faces[index];
    const axis = options.projection === 'box' ? geometry.dropAxis : ['x', 'y', 'z'].indexOf(options.axis);
    const uvs = geometry.points.map(point => projectPoint(point, axis).map(value => value / options.metersPerTile) as [number, number]);
    if (uvs.some(uv => uv.some(value => !Number.isFinite(value) || Math.abs(value) > LIMITS.uv))) {
      throw new Error('Projected UVs exceed the finite ±1,000,000 range. Increase meters per tile.');
    }
    for (const triangle of geometry.triangles) {
      const [a, b, c] = triangle.map(corner => uvs[corner].map(Math.fround));
      const ab = [b[0] - a[0], b[1] - a[1]], ac = [c[0] - a[0], c[1] - a[1]];
      const area = ab[0] * ac[1] - ab[1] * ac[0];
      if (!Number.isFinite(area) || Math.abs(area) <= 1e-7 * Math.hypot(...ab) * Math.hypot(...ac)) {
        throw new Error('Projection produces degenerate UVs. Choose another axis, select only facing faces, or use box projection.');
      }
    }
    return { ...face, uvs };
  });
  const updated = { ...source, faces };
  analyze(updated);
  if (JSON.stringify(faces) === JSON.stringify(source.faces)) return;
  commitEditableSource(project, objectId, updated, false);
}

/** Draft mutator; full topology/smooth-normal validation precedes publication. */
export function setMeshEdgesHard(project: Project, objectId: string, edgeIds: string[], hard: boolean): void {
  if (typeof hard !== 'boolean') throw new Error('Edge hard flag must be boolean.');
  const { source } = getEditableSource(project, objectId);
  analyze(source);
  const selected = selectedIds(edgeIds, source.edges.map(edge => edge.id), 'edges');
  if (source.edges.every(edge => !selected.has(edge.id) || (edge.hard !== false) === hard)) return;
  const affected = new Set(source.edges.filter(edge => selected.has(edge.id) && edge.hard !== hard).flatMap(edge => edge.vertexIds));
  const updated = {
    ...source,
    edges: source.edges.map(edge => selected.has(edge.id) ? { ...edge, hard } : edge),
  };
  const regenerated = analyze(updated);
  updated.faces = source.faces.map((face, f) => !face.normals ? face : {
    ...face, normals: face.normals.map((normal, corner) =>
      affected.has(face.vertexIds[corner]) ? regenerated.cornerNormals[f][corner] : normal),
  });
  analyze(updated);
  commitEditableSource(project, objectId, updated, false);
}

import { cutQuadStrip, transformLoopVertices, type LoopTransformOptions } from '../topology/loops';
import type { MeshChangeMap } from '../topology/types';
import { commitEditableSource, getEditableSource } from './modeling';
import type { Project } from './types';

export type { QuadStrip, LoopTransformOptions } from '../topology/loops';

/** Draft mutators: call through EditorStore.execute for atomic validation and undo. */
export function cutMeshLoop(project: Project, objectId: string, seedEdgeId: string, fraction: number):
{ changes: MeshChangeMap; loopVertexIds: string[] } {
  const { source } = getEditableSource(project, objectId, true);
  const result = cutQuadStrip(source, seedEdgeId, fraction);
  commitEditableSource(project, objectId, result.source);
  return { changes: result.changes, loopVertexIds: result.loopVertexIds };
}

export function transformMeshLoop(project: Project, objectId: string, vertexIds: string[], options: LoopTransformOptions): MeshChangeMap {
  const { source } = getEditableSource(project, objectId, true);
  const result = transformLoopVertices(source, vertexIds, options);
  if (result.source.vertices.every((vertex, index) =>
    vertex.position.every((value, axis) => value === source.vertices[index].position[axis]))) return result.changes;
  commitEditableSource(project, objectId, result.source);
  return result.changes;
}

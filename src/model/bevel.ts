import { bevelEdges } from '../topology/bevel';
import type { MeshChangeMap } from '../topology/types';
import { commitEditableSource, getEditableSource } from './modeling';
import type { Project } from './types';

/** Draft mutator: execute through EditorStore for atomic validation and undo. */
export function bevelMeshEdge(project: Project, objectId: string, edgeId: string, width: number): MeshChangeMap {
  return bevelMeshEdges(project, objectId, [edgeId], width);
}

export function bevelMeshEdges(project: Project, objectId: string, edgeIds: string[], width: number): MeshChangeMap {
  const { source } = getEditableSource(project, objectId, true);
  const result = bevelEdges(source, edgeIds, width);
  commitEditableSource(project, objectId, result.source);
  return result.changes;
}

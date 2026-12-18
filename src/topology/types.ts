import type { BufferGeometry } from 'three';
import type { EditableMeshSource } from '../model/types';

export interface HalfEdge {
  id: string;
  edgeId: string;
  originVertexId: string;
  faceId: string | null;
  nextId: string;
  twinId: string;
}
export interface HalfEdgeTopology {
  halfEdgesById: Record<string, HalfEdge>;
  faceHalfEdgeIds: Record<string, string>;
  edgeHalfEdgeIds: Record<string, [string, string]>;
  boundaryLoopIds: string[];
}
export interface MeshChangeMap {
  addedVertexIds: string[];
  removedVertexIds: string[];
  addedFaceIds: string[];
  removedFaceIds: string[];
  addedEdgeIds: string[];
  removedEdgeIds: string[];
  selectionFaceId?: string;
  selectionFaceIds?: string[];
  faceMap?: Record<string, string[]>;
  edgeMap?: Record<string, string[]>;
  vertexMap?: Record<string, string[]>;
}
export interface MeshOperationResult {
  source: EditableMeshSource;
  changes: MeshChangeMap;
}
export interface CompiledEditableMesh {
  geometry: BufferGeometry;
  triangleFaceIds: string[];
  renderVertexIds: string[];
  materialIds: (string | null)[];
}

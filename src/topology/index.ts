import { BufferAttribute, BufferGeometry } from 'three';
import type { EditableMeshSource, PrimitiveSource, TintRegion, Vec3 } from '../model/types';
import type { CompiledEditableMesh, HalfEdge, HalfEdgeTopology, MeshChangeMap, MeshOperationResult } from './types';
import { add, defaultUVs, distance, edgeKey, LIMITS, mul, sub } from './geometry';
import { analyze, analyzeForCompilation, isVec3, type Analysis } from './validation';
import { evaluatePrimitiveMesh } from './procedural';

export { validateEditableMesh } from './validation';
export type { CompiledEditableMesh, HalfEdge, HalfEdgeTopology, MeshChangeMap, MeshOperationResult } from './types';

export const TINT_REGIONS: readonly TintRegion[] = ['skin', 'top', 'trousers', 'hi-vis', 'hair'];

export const TINT_REGION_COLORS: Readonly<Record<TintRegion | 'unmarked', [number, number, number]>> = {
  unmarked: [1, 1, 1],
  skin: [1, 0, 0],
  top: [0, 1, 0],
  trousers: [0, 0, 1],
  'hi-vis': [1, 1, 0],
  hair: [1, 0, 1],
};

function newId(): string { return crypto.randomUUID(); }

function halfEdges(analysis: Analysis): HalfEdgeTopology {
  const { source, uses } = analysis;
  const halfEdgesById: Record<string, HalfEdge> = Object.create(null);
  const faceHalfEdgeIds: Record<string, string> = Object.create(null);
  const edgeHalfEdgeIds: Record<string, [string, string]> = Object.create(null);
  const byCorner = source.faces.map(face => new Array<string>(face.vertexIds.length));
  const boundaryOutgoing = new Map<string, string>();
  for (const edge of source.edges) {
    const ids: [string, string] = [JSON.stringify([edge.id, 0]), JSON.stringify([edge.id, 1])];
    edgeHalfEdgeIds[edge.id] = ids;
    const edgeUses = uses.get(edgeKey(...edge.vertexIds))!;
    for (let side = 0; side < 2; side++) {
      const originVertexId = edge.vertexIds[side], use = edgeUses.find(u => u.from === originVertexId);
      const half: HalfEdge = {
        id: ids[side], edgeId: edge.id, originVertexId,
        faceId: use ? source.faces[use.face].id : null, nextId: '', twinId: ids[1 - side],
      };
      halfEdgesById[half.id] = half;
      if (use) byCorner[use.face][use.corner] = half.id;
      else boundaryOutgoing.set(originVertexId, half.id);
    }
  }
  source.faces.forEach((face, f) => {
    faceHalfEdgeIds[face.id] = byCorner[f][0];
    byCorner[f].forEach((id, corner) => { halfEdgesById[id].nextId = byCorner[f][(corner + 1) % byCorner[f].length]; });
  });
  for (const id of boundaryOutgoing.values()) {
    const half = halfEdgesById[id], destination = halfEdgesById[half.twinId].originVertexId;
    const next = boundaryOutgoing.get(destination);
    if (!next) throw new Error('Invalid boundary loop: missing outgoing boundary half-edge.');
    half.nextId = next;
  }
  const boundaryLoopIds: string[] = [], visited = new Set<string>();
  for (const id of boundaryOutgoing.values()) {
    if (visited.has(id)) continue;
    boundaryLoopIds.push(id);
    let current = id;
    do {
      if (visited.has(current)) throw new Error('Invalid boundary loop: branches or joins another loop.');
      visited.add(current);
      current = halfEdgesById[current].nextId;
    } while (current !== id);
  }
  return { halfEdgesById, faceHalfEdgeIds, edgeHalfEdgeIds, boundaryLoopIds };
}

export function buildHalfEdges(source: EditableMeshSource): HalfEdgeTopology {
  return halfEdges(analyze(source));
}

export function rebuildEdges(source: EditableMeshSource, inherited = new Map<string, boolean>()): void {
  const old = new Map(source.edges.map(e => [edgeKey(...e.vertexIds), e]));
  const edges = new Map<string, EditableMeshSource['edges'][number]>();
  for (const face of source.faces) face.vertexIds.forEach((a, i) => {
    const b = face.vertexIds[(i + 1) % face.vertexIds.length], key = edgeKey(a, b);
    if (!edges.has(key)) edges.set(key, old.get(key) ?? { id: newId(), vertexIds: [a, b], hard: inherited.get(key) ?? true });
  });
  source.edges = [...edges.values()];
}

export function createEditablePrimitive(source: PrimitiveSource, scale: Vec3 = [1, 1, 1]): EditableMeshSource {
  if (!isVec3(scale) || scale.some(v => v <= 0 || v > 1000)) throw new Error('Editable conversion requires finite positive scale components, at most 1000.');
  // Legacy callers use zero plane depth; the renderer ignores that dimension.
  const input = source.primitive === 'plane' && source.dimensions[2] === 0
    ? { ...source, dimensions: [source.dimensions[0], source.dimensions[1], 1] as Vec3 } : source;
  const result = evaluatePrimitiveMesh(input);
  result.id = newId();
  // Explicit legacy conversion creates a standalone mesh. The editing-view
  // facade, used by lazy first edits, retains deterministic component IDs.
  const vertexIds = new Map(result.vertices.map(vertex => [vertex.id, newId()]));
  for (const vertex of result.vertices) vertex.id = vertexIds.get(vertex.id)!;
  for (const face of result.faces) {
    face.id = newId();
    face.vertexIds = face.vertexIds.map(id => vertexIds.get(id)!);
  }
  for (const edge of result.edges) {
    edge.id = newId();
    edge.vertexIds = edge.vertexIds.map(id => vertexIds.get(id)!) as [string, string];
  }
  for (const vertex of result.vertices) vertex.position = vertex.position.map((v, i) => v * scale[i]) as Vec3;
  for (const face of result.faces) if (face.normals && scale.some(value => value !== 1)) face.normals = face.normals.map(normal => {
    const transformed = normal.map((v, i) => v / scale[i]) as Vec3;
    return mul(transformed, 1 / Math.hypot(...transformed));
  });
  return analyze(result).source;
}

export function meshChanges(before: EditableMeshSource, after: EditableMeshSource, selectionFaceId?: string): MeshChangeMap {
  const difference = (a: { id: string }[], b: { id: string }[]): string[] => {
    const existing = new Set(b.map(item => item.id));
    return a.filter(item => !existing.has(item.id)).map(item => item.id);
  };
  return {
    addedVertexIds: difference(after.vertices, before.vertices), removedVertexIds: difference(before.vertices, after.vertices),
    addedFaceIds: difference(after.faces, before.faces), removedFaceIds: difference(before.faces, after.faces),
    addedEdgeIds: difference(after.edges, before.edges), removedEdgeIds: difference(before.edges, after.edges),
    ...(selectionFaceId === undefined ? {} : { selectionFaceId }),
  };
}

export function moveVertices(source: EditableMeshSource, vertexIds: string[], delta: Vec3): MeshOperationResult {
  const analysis = analyze(source), result = analysis.source;
  if (!Array.isArray(vertexIds) || vertexIds.length === 0 || vertexIds.length > LIMITS.vertices) {
    throw new Error('Select one or more existing vertex IDs within the vertex budget.');
  }
  const selected = new Set<string>();
  for (let i = 0; i < vertexIds.length; i++) {
    const id = vertexIds[i];
    if (typeof id !== 'string' || !analysis.vertexIndex.has(id)) throw new Error('Select one or more existing vertex IDs within the vertex budget.');
    selected.add(id);
  }
  if (!isVec3(delta) || delta.some(value => Math.abs(value) > 1000)) throw new Error('Vertex translation requires three finite values within ±1000 metres.');
  for (const vertex of result.vertices) if (selected.has(vertex.id)) vertex.position = add(vertex.position, delta);
  if (selected.size !== result.vertices.length && delta.some(value => value !== 0)) for (const face of result.faces) {
    if (face.vertexIds.some(id => selected.has(id))) delete face.normals;
  }
  const validated = analyze(result).source;
  return { source: validated, changes: meshChanges(source, validated) };
}

export function extrudeFace(source: EditableMeshSource, faceId: string, distanceAlongNormal: number): MeshOperationResult {
  const analysis = analyze(source), result = analysis.source;
  const index = result.faces.findIndex(f => f.id === faceId);
  if (index < 0) throw new Error('Select one existing face to extrude.');
  if (typeof distanceAlongNormal !== 'number' || !Number.isFinite(distanceAlongNormal) ||
      distanceAlongNormal <= analysis.epsilon || distanceAlongNormal > 1000) {
    throw new Error('Face extrusion requires a positive distance above mesh tolerance and at most 1000 metres; inward/region extrusion is unsupported.');
  }
  const face = result.faces[index], geometry = analysis.faces[index];
  if (result.vertices.length + face.vertexIds.length > LIMITS.vertices ||
      result.faces.length + face.vertexIds.length > LIMITS.faces ||
      result.faces.reduce((sum, f) => sum + f.vertexIds.length, 0) + 4 * face.vertexIds.length > LIMITS.corners) {
    throw new Error('Extrusion would exceed the editable mesh size budget.');
  }
  const offset = mul(geometry.normal, distanceAlongNormal);
  const capVertices = face.vertexIds.map(id => ({
    id: newId(), position: add(result.vertices[analysis.vertexIndex.get(id)!].position, offset),
  }));
  result.vertices.push(...capVertices);
  const cap = {
    id: newId(), vertexIds: capVertices.map(v => v.id),
    ...(face.materialId === undefined ? {} : { materialId: face.materialId }),
    uvs: face.uvs?.map(uv => [...uv] as [number, number]) ?? defaultUVs(geometry),
    ...(face.normals ? { normals: face.normals.map(normal => [...normal] as Vec3) } : {}),
  };
  const inherited = new Map<string, boolean>(), oldEdges = new Map(result.edges.map(e => [edgeKey(...e.vertexIds), e]));
  let u = 0;
  const sides = face.vertexIds.map((a, i) => {
    const next = (i + 1) % face.vertexIds.length, b = face.vertexIds[next], capA = capVertices[i].id, capB = capVertices[next].id;
    const edgeLength = distance(geometry.points[i], geometry.points[next]);
    inherited.set(edgeKey(capA, capB), oldEdges.get(edgeKey(a, b))!.hard);
    const side: EditableMeshSource['faces'][number] = {
      id: newId(), vertexIds: [a, b, capB, capA],
      ...(face.materialId === undefined ? {} : { materialId: face.materialId }),
      // Unwrapped perimeter distance (metres) and extrusion height (metres).
      uvs: [[u, 0], [u + edgeLength, 0], [u + edgeLength, distanceAlongNormal], [u, distanceAlongNormal]],
    };
    u += edgeLength;
    return side;
  });
  result.faces.splice(index, 1, cap, ...sides);
  const affected = new Set(face.vertexIds);
  for (const adjacent of result.faces) if (adjacent.vertexIds.some(id => affected.has(id))) delete adjacent.normals;
  rebuildEdges(result, inherited);
  const validated = analyze(result).source;
  return { source: validated, changes: meshChanges(source, validated, cap.id) };
}

export function compileEditableMesh(source: EditableMeshSource, target?: CompiledEditableMesh): CompiledEditableMesh {
  const analysis = analyzeForCompilation(source), mesh = analysis.source;
  const offsets: number[] = [];
  const materialIds: (string | null)[] = [], materialIndices = new Map<string | null, number>();
  const batches: { faces: number[]; count: number }[] = [];
  let cornerCount = 0, indexCount = 0;
  mesh.faces.forEach((face, f) => {
    offsets.push(cornerCount); cornerCount += face.vertexIds.length;
    const material = face.materialId ?? null;
    let batch = materialIndices.get(material);
    if (batch === undefined) {
      batch = materialIds.length; materialIndices.set(material, batch); materialIds.push(material);
      batches.push({ faces: [], count: 0 });
    }
    const count = analysis.faces[f].triangles.length * 3;
    batches[batch].faces.push(f); batches[batch].count += count; indexCount += count;
  });
  const reusable = !!target && (['position', 'normal', 'uv'] as const).every(name => {
    const attribute = target.geometry.getAttribute(name);
    return attribute instanceof BufferAttribute && attribute.array instanceof Float32Array &&
      attribute.count === cornerCount && attribute.itemSize === (name === 'uv' ? 2 : 3);
  }) && target.geometry.index?.count === indexCount;
  const geometry = reusable && target ? target.geometry : new BufferGeometry();
  const buffer = (name: string, size: number): Float32Array => {
    const attribute = geometry.getAttribute(name);
    if (reusable && attribute instanceof BufferAttribute && attribute.array instanceof Float32Array) return attribute.array;
    const array = new Float32Array(cornerCount * size);
    geometry.setAttribute(name, new BufferAttribute(array, size));
    return array;
  };
  const positions = buffer('position', 3), normals = buffer('normal', 3), uvs = buffer('uv', 2);
  const hasTint = mesh.faces.some(face => face.tintRegion !== undefined);
  const colors = hasTint ? buffer('color', 3) : null;
  if (!hasTint && geometry.getAttribute('color')) geometry.deleteAttribute('color');
  const renderVertexIds = reusable && target ? target.renderVertexIds : new Array<string>(cornerCount);
  renderVertexIds.length = cornerCount;
  mesh.faces.forEach((face, f) => {
    const faceUvs = face.uvs ?? defaultUVs(analysis.faces[f]);
    const rgb = colors ? TINT_REGION_COLORS[face.tintRegion ?? 'unmarked'] : null;
    face.vertexIds.forEach((id, corner) => {
      const index = offsets[f] + corner;
      const position = mesh.vertices[analysis.vertexIndex.get(id)!].position;
      const normal = face.normals?.[corner] ?? analysis.cornerNormals[f][corner], uv = faceUvs[corner];
      positions[index * 3] = position[0]; positions[index * 3 + 1] = position[1]; positions[index * 3 + 2] = position[2];
      normals[index * 3] = normal[0]; normals[index * 3 + 1] = normal[1]; normals[index * 3 + 2] = normal[2];
      uvs[index * 2] = uv[0]; uvs[index * 2 + 1] = uv[1];
      if (colors && rgb) {
        colors[index * 3] = rgb[0]; colors[index * 3 + 1] = rgb[1]; colors[index * 3 + 2] = rgb[2];
      }
      renderVertexIds[index] = id;
    });
  });
  const currentIndex = geometry.index;
  const indexMatches = currentIndex?.itemSize === 1 && (cornerCount > 65535
    ? currentIndex.array instanceof Uint32Array : currentIndex.array instanceof Uint16Array);
  const indices = reusable && currentIndex && indexMatches
    ? currentIndex.array : cornerCount > 65535 ? new Uint32Array(indexCount) : new Uint16Array(indexCount);
  if (indices !== currentIndex?.array) geometry.setIndex(new BufferAttribute(indices, 1));
  const triangleFaceIds = reusable && target ? target.triangleFaceIds : new Array<string>(indexCount / 3);
  triangleFaceIds.length = indexCount / 3;
  geometry.clearGroups();
  let cursor = 0;
  batches.forEach((batch, materialIndex) => {
    geometry.addGroup(cursor, batch.count, materialIndex);
    for (const f of batch.faces) for (const triangle of analysis.faces[f].triangles) {
      const ia = offsets[f] + triangle[0], ib = offsets[f] + triangle[1], ic = offsets[f] + triangle[2];
      const a = ia * 3, b = ib * 3, c = ic * 3;
      const abx = positions[b] - positions[a], aby = positions[b + 1] - positions[a + 1], abz = positions[b + 2] - positions[a + 2];
      const acx = positions[c] - positions[a], acy = positions[c + 1] - positions[a + 1], acz = positions[c + 2] - positions[a + 2];
      const normal = analysis.faces[f].normal;
      const orientation = (aby * acz - abz * acy) * normal[0] +
        (abz * acx - abx * acz) * normal[1] + (abx * acy - aby * acx) * normal[2];
      if (!(orientation > 0)) {
        if (!reusable) geometry.dispose();
        throw new Error('Geometry loses triangle precision in the Float32 render buffer; enlarge features or move geometry closer to its local origin.');
      }
      triangleFaceIds[cursor / 3] = mesh.faces[f].id;
      indices[cursor++] = ia; indices[cursor++] = ib; indices[cursor++] = ic;
    }
  });
  for (const name of ['position', 'normal', 'uv']) geometry.getAttribute(name).needsUpdate = true;
  if (colors) geometry.getAttribute('color').needsUpdate = true;
  geometry.index!.needsUpdate = true;
  geometry.setDrawRange(0, indices.length);
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return { geometry, triangleFaceIds, renderVertexIds, materialIds };
}

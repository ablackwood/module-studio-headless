import type { EditableMeshSource, TintRegion, Vec3 } from '../model/types';
import { add, analyzeFace, CHARACTER_LIMITS, cross, dot, edgeKey, facesIntersect, GENERATED_LIMITS, length, LIMITS, mul, sub, tolerance, type FaceGeometry } from './geometry';

export interface EdgeUse { face: number; corner: number; from: string; to: string }
export interface Analysis {
  source: EditableMeshSource;
  epsilon: number;
  faces: FaceGeometry[];
  uses: Map<string, EdgeUse[]>;
  vertexIndex: Map<string, number>;
  cornerNormals: Vec3[][];
}
const analyses = new WeakMap<object, { signature: string; analysis: Omit<Analysis, 'source'> }>();
const contentAnalyses = new Map<string, Omit<Analysis, 'source'>>();
let contentCorners = 0;
const connectivityAnalyses = new Map<string, Omit<Analysis, 'source'>>();
let connectivityCorners = 0;
type BoundsNode = { min: Vec3; max: Vec3; ids?: number[]; left?: BoundsNode; right?: BoundsNode };
const contactBounds = new WeakMap<Omit<Analysis, 'source'>, BoundsNode>();
const faceGeometryCache = new Map<string, FaceGeometry>();
let cachedFaceCorners = 0;
function copyFace(face: FaceGeometry): FaceGeometry {
  return { ...face, points: face.points.map(point => [...point] as Vec3),
    projected: face.projected.map(point => [...point] as [number, number]),
    triangles: face.triangles.map(triangle => [...triangle] as [number, number, number]),
    normal: [...face.normal] as Vec3, min: [...face.min] as Vec3, max: [...face.max] as Vec3 };
}
function analyzedFace(points: Vec3[], epsilon: number): FaceGeometry {
  const signature = JSON.stringify([epsilon, points]);
  const cached = faceGeometryCache.get(signature);
  if (cached) return cached;
  const geometry = copyFace(analyzeFace(points, epsilon));
  faceGeometryCache.set(signature, geometry);
  cachedFaceCorners += geometry.points.length;
  while (faceGeometryCache.size > 4096 || cachedFaceCorners > 32768) {
    const oldest = faceGeometryCache.keys().next().value!;
    cachedFaceCorners -= faceGeometryCache.get(oldest)!.points.length;
    faceGeometryCache.delete(oldest);
  }
  return geometry;
}
function copyAnalysis(analysis: Omit<Analysis, 'source'>): Omit<Analysis, 'source'> {
  return {
    epsilon: analysis.epsilon, vertexIndex: new Map(analysis.vertexIndex),
    uses: new Map([...analysis.uses].map(([key, values]) => [key, values.map(value => ({ ...value }))])),
    faces: analysis.faces.map(copyFace),
    cornerNormals: analysis.cornerNormals.map(normals => normals.map(normal => [...normal] as Vec3)),
  };
}
const record = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const id = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= LIMITS.idLength;
const number = (v: unknown, max: number): v is number => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= max;
export function isVec3(v: unknown): v is Vec3 {
  return Array.isArray(v) && v.length === 3 &&
    number(v[0], LIMITS.coordinate) && number(v[1], LIMITS.coordinate) && number(v[2], LIMITS.coordinate);
}
function fail(message: string): never { throw new Error(message); }

function smoothNormals(source: EditableMeshSource, faces: FaceGeometry[], uses: Map<string, EdgeUse[]>): Vec3[][] {
  if (source.edges.every(edge => edge.hard || uses.get(edgeKey(...edge.vertexIds))!.length === 1)) {
    return source.faces.map((face, f) => face.vertexIds.map(() => faces[f].normal));
  }
  const offsets: number[] = [];
  let cornerCount = 0;
  for (const face of source.faces) { offsets.push(cornerCount); cornerCount += face.vertexIds.length; }
  const parent = Array.from({ length: cornerCount }, (_, i) => i);
  const root = (i: number): number => {
    while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; }
    return i;
  };
  const join = (a: number, b: number): void => { parent[root(b)] = root(a); };
  for (const edge of source.edges) {
    const edgeUses = uses.get(edgeKey(...edge.vertexIds))!;
    if (edge.hard || edgeUses.length !== 2) continue;
    const [a, b] = edgeUses;
    join(offsets[a.face] + a.corner, offsets[b.face] + (b.corner + 1) % source.faces[b.face].vertexIds.length);
    join(offsets[b.face] + b.corner, offsets[a.face] + (a.corner + 1) % source.faces[a.face].vertexIds.length);
  }
  const sums = new Map<number, { normal: Vec3; area: number }>();
  source.faces.forEach((face, f) => face.vertexIds.forEach((_, corner) => {
    const key = root(offsets[f] + corner), sum = sums.get(key) ?? { normal: [0, 0, 0], area: 0 };
    sum.normal = add(sum.normal, mul(faces[f].normal, faces[f].area));
    sum.area += faces[f].area;
    sums.set(key, sum);
  }));
  for (const sum of sums.values()) {
    const magnitude = length(sum.normal);
    if (magnitude <= sum.area * LIMITS.normalCancellation) fail('Smooth normal averaging cancels to zero; mark the affected edges hard.');
    sum.normal = mul(sum.normal, 1 / magnitude);
  }
  return source.faces.map((face, f) => face.vertexIds.map((_, corner) => sums.get(root(offsets[f] + corner))!.normal));
}

function readSource(input: unknown): EditableMeshSource {
  if (!record(input)) fail('Expected an editableMesh source with a nonempty bounded ID.');
  const { type, id: sourceId, vertices: rawVertices, faces: rawFaces, edges: rawEdges } = input;
  if (input.capacity !== undefined && input.capacity !== 'solidBoolean-v1' && input.capacity !== 'character-v1') fail('Unknown editable mesh capacity policy.');
  const limits = input.capacity === 'character-v1' ? CHARACTER_LIMITS : input.capacity === 'solidBoolean-v1' ? GENERATED_LIMITS : LIMITS;
  if (type !== 'editableMesh' || !id(sourceId)) fail('Expected an editableMesh source with a nonempty bounded ID.');
  if (!Array.isArray(rawVertices) || rawVertices.length < 3 || rawVertices.length > limits.vertices) fail(`Editable mesh requires 3–${limits.vertices} vertices.`);
  if (!Array.isArray(rawFaces) || rawFaces.length < 1 || rawFaces.length > limits.faces) fail(`Editable mesh requires 1–${limits.faces} faces.`);
  if (!Array.isArray(rawEdges) || rawEdges.length < 3 || rawEdges.length > limits.edges) fail(`Editable mesh requires explicit edges (3–${limits.edges}).`);
  const vertexCount = rawVertices.length, faceCount = rawFaces.length, edgeCount = rawEdges.length;
  const ids = new Set<string>([sourceId]);
  const register = (value: unknown, kind: string): string => {
    if (!id(value)) fail(`${kind} ID must be a nonempty string of at most ${LIMITS.idLength} characters.`);
    if (ids.has(value)) fail(`Duplicate topology ID: ${value}.`);
    ids.add(value);
    return value;
  };
  // Read only the bounded schema, never recursively clone or enumerate arbitrary input.
  const vertices: EditableMeshSource['vertices'] = [];
  for (let index = 0; index < vertexCount; index++) {
    const item: unknown = rawVertices[index];
    if (!record(item)) fail(`Vertex requires a finite three-component position within ±${LIMITS.coordinate} metres.`);
    const rawPosition = item.position;
    if (!Array.isArray(rawPosition) || rawPosition.length !== 3) fail(`Vertex requires a finite three-component position within ±${LIMITS.coordinate} metres.`);
    const position: unknown = [rawPosition[0], rawPosition[1], rawPosition[2]];
    if (!isVec3(position)) fail(`Vertex requires a finite three-component position within ±${LIMITS.coordinate} metres.`);
    vertices.push({ id: register(item.id, 'Vertex'), position });
  }
  const faces: EditableMeshSource['faces'] = [];
  let cornerCount = 0;
  for (let index = 0; index < faceCount; index++) {
    const item: unknown = rawFaces[index];
    if (!record(item)) fail(`Face requires 3–${LIMITS.faceCorners} distinct vertex IDs.`);
    const { vertexIds: rawIds, materialId, tintRegion, uvs: rawUvs, normals: rawNormals } = item;
    if (!Array.isArray(rawIds) || rawIds.length < 3 || rawIds.length > LIMITS.faceCorners) fail(`Face requires 3–${LIMITS.faceCorners} distinct vertex IDs.`);
    const count = rawIds.length;
    cornerCount += count;
    if (cornerCount > limits.corners) fail(`Editable mesh exceeds the ${limits.corners} total face-corner budget.`);
    const vertexIds: string[] = [];
    for (let corner = 0; corner < count; corner++) {
      const value: unknown = rawIds[corner];
      if (!id(value)) fail('Face has an invalid vertex ID.');
      vertexIds.push(value);
    }
    if (new Set(vertexIds).size !== vertexIds.length) fail('Face repeats a vertex ID.');
    if (materialId !== undefined && !id(materialId)) fail('Face materialId must be a nonempty bounded string.');
    if (tintRegion !== undefined && !['skin', 'top', 'trousers', 'hi-vis', 'hair'].includes(tintRegion as string)) {
      fail('Face tintRegion must be skin, top, trousers, hi-vis or hair.');
    }
    let uvs: [number, number][] | undefined;
    if (rawUvs !== undefined) {
      if (!Array.isArray(rawUvs) || rawUvs.length !== count) fail('Face UV count must equal its corner count.');
      uvs = [];
      for (let corner = 0; corner < count; corner++) {
        const uv: unknown = rawUvs[corner];
        if (!Array.isArray(uv) || uv.length !== 2) fail('Face UVs must be finite bounded pairs.');
        const u: unknown = uv[0], v: unknown = uv[1];
        if (!number(u, LIMITS.uv) || !number(v, LIMITS.uv)) fail('Face UVs must be finite bounded pairs.');
        uvs.push([u, v]);
      }
    }
    let normals: Vec3[] | undefined;
    if (rawNormals !== undefined) {
      if (!Array.isArray(rawNormals) || rawNormals.length !== count) fail('Face normal count must equal its corner count.');
      normals = [];
      for (let corner = 0; corner < count; corner++) {
        const raw: unknown = rawNormals[corner];
        if (!Array.isArray(raw) || raw.length !== 3) fail('Face normals must be finite normalized three-component vectors.');
        const normal: unknown = [raw[0], raw[1], raw[2]];
        if (!isVec3(normal) || Math.abs(length(normal) - 1) > 1e-6) fail('Face normals must be finite normalized three-component vectors.');
        normals.push(normal);
      }
    }
    faces.push({ id: register(item.id, 'Face'), vertexIds,
      ...(materialId === undefined ? {} : { materialId }),
      ...(tintRegion === undefined ? {} : { tintRegion: tintRegion as TintRegion }),
      ...(normals === undefined ? {} : { normals }),
      ...(uvs === undefined ? {} : { uvs }) });
  }
  const edges: EditableMeshSource['edges'] = [];
  for (let index = 0; index < edgeCount; index++) {
    const item: unknown = rawEdges[index];
    if (!record(item)) fail('Edge requires two vertex IDs and an explicit boolean hard flag.');
    const { vertexIds: rawIds, hard } = item;
    if (!Array.isArray(rawIds) || rawIds.length !== 2) fail('Edge requires two vertex IDs and an explicit boolean hard flag.');
    const a: unknown = rawIds[0], b: unknown = rawIds[1];
    if (!id(a) || !id(b) || typeof hard !== 'boolean') fail('Edge requires two vertex IDs and an explicit boolean hard flag.');
    edges.push({ id: register(item.id, 'Edge'), vertexIds: [a, b], hard });
  }
  return { id: sourceId, type: 'editableMesh', ...(input.capacity ? { capacity: input.capacity as 'solidBoolean-v1' | 'character-v1' } : {}), vertices, faces, edges };
}

function analyzePrivate(input: unknown): Analysis {
  const source = readSource(input);
  const signature = JSON.stringify(source);
  const cached = analyses.get(input as object);
  const established = cached?.signature === signature ? cached.analysis : contentAnalyses.get(signature);
  if (established) return { ...established, source };
  const epsilon = tolerance(source.vertices);
  const connectivity = JSON.stringify([source.vertices.map(vertex => vertex.id),
    source.faces.map(face => [face.id, face.vertexIds]), source.edges]);
  const previous = connectivityAnalyses.get(connectivity);
  const reusable = previous?.epsilon === epsilon ? previous : undefined;
  const changedFaces = new Set<number>();
  const vertexIndex = reusable ? reusable.vertexIndex : new Map(source.vertices.map((v, i) => [v.id, i]));
  const uses = reusable ? reusable.uses
    : new Map<string, EdgeUse[]>();
  const incident = new Map(reusable ? [] : source.vertices.map(v => [v.id, new Set<number>()]));
  const faces: FaceGeometry[] = [];
  source.faces.forEach((face, f) => {
    const points = face.vertexIds.map(v => {
      const index = vertexIndex.get(v);
      if (index === undefined) fail(`Face ${face.id} has a dangling vertex reference.`);
      if (!reusable) incident.get(v)!.add(f);
      return source.vertices[index].position;
    });
    const old = reusable?.faces[f];
    if (old && points.every((point, corner) => point.every((value, axis) => value === old.points[corner][axis]))) {
      faces.push(old);
    } else try {
      faces.push(analyzedFace(points, epsilon));
      changedFaces.add(f);
    }
    catch (error) { fail(`Face ${face.id}: ${error instanceof Error ? error.message : 'invalid geometry'}`); }
    if (!reusable) face.vertexIds.forEach((from, corner) => {
      const to = face.vertexIds[(corner + 1) % face.vertexIds.length], key = edgeKey(from, to);
      const list = uses.get(key) ?? [];
      list.push({ face: f, corner, from, to });
      if (list.length > 2) fail('Nonmanifold edge has more than two incident faces.');
      if (list.length === 2 && list[0].from === from) fail('Inconsistent face winding across an edge.');
      uses.set(key, list);
    });
  });
  if (!reusable) {
    const edgeKeys = new Set<string>();
    for (const edge of source.edges) {
      const [a, b] = edge.vertexIds, key = edgeKey(a, b);
      if (a === b) fail('Edge has duplicate endpoints (zero-length edge).');
      if (!vertexIndex.has(a) || !vertexIndex.has(b)) fail('Edge has a dangling vertex reference.');
      if (edgeKeys.has(key)) fail('Duplicate edge endpoint pair.');
      edgeKeys.add(key);
      if (!uses.has(key)) fail('Dangling edge does not belong to a face.');
    }
    if (edgeKeys.size !== uses.size) fail('Missing persistent edge record for a face boundary.');
    const vertexLinks = new Map(source.vertices.map(v => [v.id, new Map<number, number[]>()]));
    const boundaries = new Map<string, number>();
    for (const list of uses.values()) for (const v of [list[0].from, list[0].to]) {
      const link = vertexLinks.get(v)!;
      if (list.length === 1) boundaries.set(v, (boundaries.get(v) ?? 0) + 1);
      else {
        const [a, b] = list.map(u => u.face);
        link.set(a, [...(link.get(a) ?? []), b]); link.set(b, [...(link.get(b) ?? []), a]);
      }
    }
    for (const [v, fan] of incident) {
      if (fan.size === 0) fail(`Unused vertex ${v} is unsupported.`);
      const boundaryCount = boundaries.get(v) ?? 0;
      if (boundaryCount !== 0 && boundaryCount !== 2) fail(`Nonmanifold boundary vertex ${v}.`);
      const visited = new Set<number>(), pending = [fan.values().next().value!], links = vertexLinks.get(v)!;
      while (pending.length) {
        const f = pending.pop()!;
        if (visited.has(f)) continue;
        visited.add(f);
        for (const neighbor of links.get(f) ?? []) if (!visited.has(neighbor)) pending.push(neighbor);
      }
      if (visited.size !== fan.size) fail(`Nonmanifold vertex ${v}: disconnected face fan.`);
    }
  }
  // Sweep conservative epsilon-expanded face bounds before allocating contact data.
  // Shared topology necessarily overlaps these bounds, so no topology guard is skipped.
  const buildBounds = (ids: number[]): BoundsNode => {
    const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (const id of ids) for (let axis = 0; axis < 3; axis++) {
      min[axis] = Math.min(min[axis], faces[id].min[axis]); max[axis] = Math.max(max[axis], faces[id].max[axis]);
    }
    if (ids.length <= 8) return { min, max, ids };
    const extent = max.map((value, axis) => value - min[axis]), axis = extent.indexOf(Math.max(...extent));
    ids.sort((a, b) => (faces[a].min[axis] + faces[a].max[axis]) - (faces[b].min[axis] + faces[b].max[axis]));
    const middle = Math.floor(ids.length / 2);
    return { min, max, left: buildBounds(ids.slice(0, middle)), right: buildBounds(ids.slice(middle)) };
  };
  const refitBounds = (node: BoundsNode): BoundsNode => {
    if (node.ids) return node.ids.some(id => changedFaces.has(id)) ? buildBounds(node.ids) : node;
    const left = refitBounds(node.left!), right = refitBounds(node.right!);
    if (left === node.left && right === node.right) return node;
    return {
      min: [0, 1, 2].map(axis => Math.min(left.min[axis], right.min[axis])) as Vec3,
      max: [0, 1, 2].map(axis => Math.max(left.max[axis], right.max[axis])) as Vec3,
      left, right,
    };
  };
  const priorBounds = reusable && contactBounds.get(reusable);
  const bounds = priorBounds ? refitBounds(priorBounds) : buildBounds(faces.map((_, index) => index));
  const candidates = (face: FaceGeometry, node: BoundsNode, result: number[]): void => {
    if (face.min.some((value, axis) => value > node.max[axis] + epsilon || node.min[axis] > face.max[axis] + epsilon)) return;
    if (node.ids) result.push(...node.ids);
    else { candidates(face, node.left!, result); candidates(face, node.right!, result); }
  };
  const vertexSets = source.faces.map(face => new Set(face.vertexIds));
  for (let i = 0; i < faces.length; i++) {
    // At identical tolerance/connectivity, unchanged pairs retain their exact prior proof.
    if (reusable && !changedFaces.has(i)) continue;
    const nearby: number[] = []; candidates(faces[i], bounds, nearby);
    for (const j of nearby) {
    if (j === i || (j < i && (!reusable || changedFaces.has(j)))) continue;
    const ga = faces[i], gb = faces[j];
    if (ga.min.some((value, axis) => value > gb.max[axis] + epsilon || gb.min[axis] > ga.max[axis] + epsilon)) continue;
    const a = source.faces[i], b = source.faces[j];
    const commonIds = a.vertexIds.filter(v => vertexSets[j].has(v));
    if (commonIds.length > 2 || (commonIds.length === 2 &&
        !uses.get(edgeKey(commonIds[0], commonIds[1]))?.some(u => u.face === i)) ||
        (commonIds.length === 2 && !uses.get(edgeKey(commonIds[0], commonIds[1]))?.some(u => u.face === j))) {
      fail('Unsupported face pair: faces may share only one vertex or one complete edge.');
    }
    const common = commonIds.map(v => source.vertices[vertexIndex.get(v)!].position);
    if (facesIntersect(faces[i], faces[j], common, epsilon)) fail(`Self-intersection or unsupported contact between faces ${a.id} and ${b.id}.`);
    }
  }
  const neighbors = source.faces.map(() => new Set<number>()), openFaces = new Set<number>();
  for (const list of uses.values()) {
    if (list.length === 1) openFaces.add(list[0].face);
    else {
      neighbors[list[0].face].add(list[1].face);
      neighbors[list[1].face].add(list[0].face);
    }
  }
  const checked = new Set<number>();
  const shells: { component: number[]; signedVolume6: number }[] = [];
  for (let start = 0; start < faces.length; start++) {
    if (checked.has(start)) continue;
    const component: number[] = [], pending = [start];
    while (pending.length) {
      const index = pending.pop()!;
      if (checked.has(index)) continue;
      checked.add(index); component.push(index);
      pending.push(...neighbors[index]);
    }
    if (component.some(index => openFaces.has(index))) continue;
    // Relative coordinates avoid cancellation when a small part is far from its local origin.
    const origin = faces[start].points[0];
    let signedVolume6 = 0;
    for (const index of component) for (const triangle of faces[index].triangles) {
      const [a, b, c] = triangle.map(corner => sub(faces[index].points[corner], origin));
      signedVolume6 += dot(a, cross(b, c));
    }
    if (Math.abs(signedVolume6) <= epsilon ** 3) fail('Closed mesh component has zero volume.');
    shells.push({ component, signedVolume6 });
  }
  // The contact test above forbids crossing/touching shells. A surface vertex
  // can therefore classify nesting without inventing a fragile interior offset.
  const contains = (shell: typeof shells[number], point: Vec3): boolean => {
    let angle = 0;
    for (const index of shell.component) for (const triangle of faces[index].triangles) {
      const [a, b, c] = triangle.map(corner => sub(faces[index].points[corner], point));
      const la = length(a), lb = length(b), lc = length(c);
      angle += 2 * Math.atan2(dot(a, cross(b, c)), la * lb * lc + dot(a, b) * lc + dot(b, c) * la + dot(c, a) * lb);
    }
    return Math.abs(angle) > Math.PI * 2;
  };
  for (const shell of shells) {
    const sample = faces[shell.component[0]].points[0];
    const depth = shells.filter(other => other !== shell && contains(other, sample)).length;
    if ((shell.signedVolume6 > 0) !== (depth % 2 === 0)) {
      fail('Closed mesh component is inward-wound or has inconsistent cavity shell orientation.');
    }
  }
  const analysis = { epsilon, faces, uses, vertexIndex, cornerNormals: smoothNormals(source, faces, uses) };
  // Geometry and connectivity stay private; public consumers receive defensive projections.
  const entry = { signature, analysis };
  contactBounds.set(entry.analysis, bounds);
  analyses.set(input as object, entry);
  analyses.set(source, entry);
  contentAnalyses.set(signature, entry.analysis);
  const priorConnectivity = connectivityAnalyses.get(connectivity);
  if (priorConnectivity) connectivityCorners -= priorConnectivity.faces.reduce((sum, face) => sum + face.points.length, 0);
  connectivityAnalyses.delete(connectivity);
  connectivityAnalyses.set(connectivity, entry.analysis);
  connectivityCorners += source.faces.reduce((sum, face) => sum + face.vertexIds.length, 0);
  while (connectivityCorners > 65536 || connectivityAnalyses.size > 128) {
    const key = connectivityAnalyses.keys().next().value!;
    connectivityCorners -= connectivityAnalyses.get(key)!.faces.reduce((sum, face) => sum + face.points.length, 0);
    connectivityAnalyses.delete(key);
  }
  contentCorners += source.faces.reduce((sum, face) => sum + face.vertexIds.length, 0);
  while (contentCorners > 65536 || contentAnalyses.size > 128) {
    const key = contentAnalyses.keys().next().value!;
    contentCorners -= contentAnalyses.get(key)!.faces.reduce((sum, face) => sum + face.points.length, 0);
    contentAnalyses.delete(key);
  }
  return { source, ...analysis };
}

export function analyze(input: unknown): Analysis {
  const analysis = analyzePrivate(input);
  return { ...copyAnalysis(analysis), source: analysis.source };
}

export function readValidatedEditableMesh(input: unknown): EditableMeshSource {
  return analyzePrivate(input).source;
}

export function analyzeForCompilation(input: unknown): Pick<Analysis, 'source' | 'vertexIndex' | 'cornerNormals'> &
  { faces: Pick<FaceGeometry, 'triangles' | 'normal' | 'projected'>[] } {
  const analysis = analyzePrivate(input);
  return {
    source: analysis.source, vertexIndex: new Map(analysis.vertexIndex),
    faces: analysis.faces.map(face => ({
      triangles: face.triangles.map(triangle => [...triangle] as [number, number, number]), normal: [...face.normal] as Vec3,
      projected: face.projected.map(point => [...point] as [number, number]),
    })),
    cornerNormals: analysis.cornerNormals.map(normals => normals.map(normal => [...normal] as Vec3)),
  };
}

export function validateEditableMesh(input: unknown): string[] {
  try { analyzePrivate(input); return []; }
  catch (error) { return [error instanceof Error ? error.message : 'Malformed editable mesh.']; }
}

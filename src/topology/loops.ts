import { Quaternion, Vector3 } from 'three';
import type { EditableMeshSource, Quat, Vec3 } from '../model/types';
import { meshChanges, rebuildEdges } from './index';
import { add, defaultUVs, edgeKey, LIMITS, mul, sub } from './geometry';
import type { MeshOperationResult } from './types';
import { analyze, isVec3, type Analysis, type EdgeUse } from './validation';

export interface QuadStrip {
  edgeIds: string[];
  faceIds: string[];
  closed: boolean;
  canCut: boolean;
  termination: 'closed' | 'boundary' | 'non-quad' | 'pole';
  message: string;
}

export interface LoopTransformOptions {
  translation: Vec3;
  rotation: Quat;
  scale: number;
  pivot: Vec3;
}
const stripCache = new WeakMap<EditableMeshSource, { signature: string; seed: string; result: ReturnType<typeof traceStrip> }>();
function cachedStrip(source: EditableMeshSource, analysis: Analysis, seed: string): ReturnType<typeof traceStrip> {
  const signature = JSON.stringify(analysis.source), cached = stripCache.get(source);
  if (cached?.signature === signature && cached.seed === seed) return cached.result;
  const result = traceStrip(analysis, seed);
  stripCache.set(source, { signature, seed, result });
  return result;
}

function traceStrip(analysis: Analysis, seedEdgeId: string): {
  strip: QuadStrip; orientations: Map<string, [string, string]>;
} {
  const { source, uses } = analysis;
  const seed = source.edges.find(edge => edge.id === seedEdgeId);
  if (!seed) throw new Error('Select an existing seed edge for quad-strip discovery.');
  const byKey = new Map(source.edges.map(edge => [edgeKey(...edge.vertexIds), edge]));
  const orientations = new Map<string, [string, string]>([[seed.id, seed.vertexIds]]);
  const visitedFaces = new Set<string>();
  const walk = (first?: EdgeUse) => {
    const edgeIds = [seed.id], faceIds: string[] = [];
    let incoming = seed, use = first;
    let termination: QuadStrip['termination'] = 'boundary';
    while (use) {
      const face = source.faces[use.face];
      if (face.vertexIds.length !== 4) { termination = 'non-quad'; break; }
      if (visitedFaces.has(face.id)) { termination = 'pole'; break; }
      visitedFaces.add(face.id);
      faceIds.push(face.id);
      const ids = face.vertexIds, k = use.corner;
      const opposite = byKey.get(edgeKey(ids[(k + 2) % 4], ids[(k + 3) % 4]))!;
      // Transport endpoint rails, not stored edge direction or face winding:
      // [a,b,c,d] pairs a with d, and b with c.
      const forward = orientations.get(incoming.id)![0] === ids[k];
      const orientation: [string, string] = forward
        ? [ids[(k + 3) % 4], ids[(k + 2) % 4]]
        : [ids[(k + 2) % 4], ids[(k + 3) % 4]];
      if (orientations.has(opposite.id)) {
        termination = opposite.id === seed.id && orientations.get(seed.id)![0] === orientation[0]
          ? 'closed' : 'pole';
        break;
      }
      orientations.set(opposite.id, orientation);
      edgeIds.push(opposite.id);
      use = uses.get(edgeKey(...opposite.vertexIds))!.find(next => next.face !== use!.face);
      incoming = opposite;
    }
    return { edgeIds, faceIds, termination };
  };
  const seedUses = uses.get(edgeKey(...seed.vertexIds))!;
  const first = walk(seedUses[0]);
  const second = first.termination === 'closed' || first.termination === 'pole'
    ? undefined : walk(seedUses[1]);
  const termination = first.termination === 'closed' ? 'closed'
    : first.termination === 'pole' || second?.termination === 'pole' ? 'pole'
    : first.termination === 'non-quad' || second?.termination === 'non-quad' ? 'non-quad'
    : 'boundary';
  const closed = termination === 'closed';
  const edgeIds = second ? [...first.edgeIds].reverse().concat(second.edgeIds.slice(1)) : first.edgeIds;
  const faceIds = second ? [...first.faceIds].reverse().concat(second.faceIds) : first.faceIds;
  const message = termination === 'closed' ? 'Complete simple closed quad strip.'
    : termination === 'boundary' ? 'Complete boundary-to-boundary quad strip.'
    : termination === 'non-quad' ? 'Strip stops at a non-quad face; cutting would leave a T-junction and is unsupported.'
    : 'Strip revisits a face or has ambiguous/pole orientation; self-crossing or twisted strips cannot be cut.';
  return { strip: { edgeIds, faceIds, closed, canCut: (closed || termination === 'boundary') && faceIds.length > 0, termination, message }, orientations };
}

/** Opposite-edge strips do not stop merely because a corner has non-four valence. */
export function discoverQuadStrip(source: EditableMeshSource, seedEdgeId: string): QuadStrip {
  return structuredClone(cachedStrip(source, analyze(source), seedEdgeId).strip);
}

export function cutQuadStrip(source: EditableMeshSource, seedEdgeId: string, fraction: number):
MeshOperationResult & { loopVertexIds: string[] } {
  const analysis = analyze(source), result = analysis.source;
  if (typeof fraction !== 'number' || !Number.isFinite(fraction) || fraction <= 0 || fraction >= 1) {
    throw new Error('Quad-strip cut fraction must be finite and strictly between 0 and 1.');
  }
  const { strip, orientations } = cachedStrip(source, analysis, seedEdgeId);
  if (!strip.canCut) throw new Error(strip.message);
  if (result.vertices.length + strip.edgeIds.length > LIMITS.vertices ||
      result.edges.length + strip.edgeIds.length + strip.faceIds.length > LIMITS.edges ||
      result.faces.length + strip.faceIds.length > LIMITS.faces ||
      result.faces.reduce((sum, face) => sum + face.vertexIds.length, 0) + 4 * strip.faceIds.length > LIMITS.corners) {
    throw new Error('Quad-strip cut would exceed the editable mesh size budget.');
  }
  const inherited = new Map<string, boolean>();
  const splits = new Map<string, { id: string; from: string }>();
  for (const edgeId of strip.edgeIds) {
    const edge = result.edges.find(candidate => candidate.id === edgeId)!;
    const [a, b] = orientations.get(edgeId)!;
    const start = result.vertices[analysis.vertexIndex.get(a)!].position;
    const end = result.vertices[analysis.vertexIndex.get(b)!].position;
    const id = crypto.randomUUID();
    result.vertices.push({ id, position: add(start, mul(sub(end, start), fraction)) });
    splits.set(edgeKey(a, b), { id, from: a });
    inherited.set(edgeKey(a, id), edge.hard);
    inherited.set(edgeKey(id, b), edge.hard);
  }
  const stripFaces = new Set(strip.faceIds);
  result.faces = result.faces.flatMap((face, f) => {
    if (!stripFaces.has(face.id)) return [face];
    const k = face.vertexIds.findIndex((a, i) => splits.has(edgeKey(a, face.vertexIds[(i + 1) % 4])));
    const ids = Array.from({ length: 4 }, (_, i) => face.vertexIds[(k + i) % 4]);
    const originalUvs = face.uvs ?? defaultUVs(analysis.faces[f]);
    const uvs = Array.from({ length: 4 }, (_, i) => originalUvs[(k + i) % 4]);
    const normals = face.normals && Array.from({ length: 4 }, (_, i) => face.normals![(k + i) % 4]);
    const a = splits.get(edgeKey(ids[0], ids[1]))!, b = splits.get(edgeKey(ids[2], ids[3]))!;
    const interpolate = (split: typeof a, i: number): [number, number] => {
      const t = split.from === ids[i] ? fraction : 1 - fraction;
      return [uvs[i][0] + t * (uvs[i + 1][0] - uvs[i][0]), uvs[i][1] + t * (uvs[i + 1][1] - uvs[i][1])];
    };
    const uvA = interpolate(a, 0), uvB = interpolate(b, 2);
    const normalAt = (split: typeof a, i: number): Vec3 => {
      const t = split.from === ids[i] ? fraction : 1 - fraction;
      const value = normals![i].map((v, axis) => v + t * (normals![i + 1][axis] - v)) as Vec3;
      return mul(value, 1 / Math.hypot(...value));
    };
    const normalA = normals && normalAt(a, 0), normalB = normals && normalAt(b, 2);
    // A coplanar subdivision adds no crease. Split original edges retain their flag.
    inherited.set(edgeKey(a.id, b.id), false);
    return [
      { ...face, vertexIds: [ids[0], a.id, b.id, ids[3]], uvs: [uvs[0], uvA, uvB, uvs[3]],
        ...(normals ? { normals: [normals[0], normalA!, normalB!, normals[3]] } : {}) },
      { ...face, id: crypto.randomUUID(), vertexIds: [a.id, ids[1], ids[2], b.id], uvs: [uvA, uvs[1], uvs[2], uvB],
        ...(normals ? { normals: [normalA!, normals[1], normals[2], normalB!] } : {}) },
    ];
  });
  rebuildEdges(result, inherited);
  const validated = analyze(result).source;
  return {
    source: validated, changes: meshChanges(source, validated),
    loopVertexIds: strip.edgeIds.map(id => splits.get(edgeKey(...orientations.get(id)!))!.id),
  };
}

export function transformLoopVertices(source: EditableMeshSource, vertexIds: string[], options: LoopTransformOptions): MeshOperationResult {
  const analysis = analyze(source), result = analysis.source;
  if (!Array.isArray(vertexIds) || vertexIds.length < 2 || vertexIds.length > LIMITS.vertices) {
    throw new Error('Select a simple connected edge chain or ring of at least two existing vertices within the vertex budget.');
  }
  const selected = new Set<string>();
  for (const id of vertexIds) {
    if (typeof id !== 'string' || !analysis.vertexIndex.has(id) || selected.has(id)) {
      throw new Error('Loop selection requires distinct existing vertex IDs.');
    }
    selected.add(id);
  }
  const neighbors = new Map(vertexIds.map(id => [id, [] as string[]]));
  for (const edge of result.edges) {
    const [a, b] = edge.vertexIds;
    if (selected.has(a) && selected.has(b)) { neighbors.get(a)!.push(b); neighbors.get(b)!.push(a); }
  }
  const degrees = [...neighbors.values()].map(list => list.length), endpoints = degrees.filter(degree => degree === 1).length;
  const visited = new Set<string>(), pending = [vertexIds[0]];
  while (pending.length) {
    const id = pending.pop()!;
    if (visited.has(id)) continue;
    visited.add(id);
    pending.push(...neighbors.get(id)!);
  }
  if (visited.size !== selected.size || degrees.some(degree => degree < 1 || degree > 2) || (endpoints !== 0 && endpoints !== 2)) {
    throw new Error('Loop selection must induce one simple connected edge chain or ring, without branches or chords.');
  }
  if (!options || !isVec3(options.translation) || !isVec3(options.pivot) ||
      options.translation.some(value => Math.abs(value) > 1000) || options.pivot.some(value => Math.abs(value) > 1000) ||
      typeof options.scale !== 'number' || !Number.isFinite(options.scale) || options.scale <= 0 ||
      !Array.isArray(options.rotation) || options.rotation.length !== 4 ||
      !options.rotation.every(value => typeof value === 'number' && Number.isFinite(value)) ||
      !(Math.abs(Math.hypot(...options.rotation) - 1) <= 1e-6)) {
    throw new Error('Loop transform requires finite translation/pivot within ±1000, positive uniform scale and a normalized quaternion.');
  }
  const pivot = new Vector3(...options.pivot), translation = new Vector3(...options.translation);
  const rotation = new Quaternion(...options.rotation).normalize();
  const moved = new Set<string>();
  for (const vertex of result.vertices) if (selected.has(vertex.id)) {
    const position: Vec3 = new Vector3(...vertex.position).sub(pivot).multiplyScalar(options.scale)
      .applyQuaternion(rotation).add(pivot).add(translation).toArray();
    if (position.some((value, axis) => value !== vertex.position[axis])) moved.add(vertex.id);
    vertex.position = position;
  }
  result.faces.forEach((face, f) => {
    if (face.vertexIds.some(id => moved.has(id))) delete face.normals;
    if (face.uvs === undefined && face.vertexIds.some(id => moved.has(id))) face.uvs = defaultUVs(analysis.faces[f]);
  });
  const validated = analyze(result).source;
  return { source: validated, changes: meshChanges(source, validated) };
}

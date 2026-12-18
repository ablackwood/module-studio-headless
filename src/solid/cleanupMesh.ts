import type { Mesh } from 'manifold-3d';
import { Vector3 } from 'three';
import type { EditableMeshSource, Vec3 } from '../model/types';
import { add, analyzeFace, cross, dot, edgeKey, length, LIMITS, mul, sub, tolerance } from '../topology/geometry';
import { checkDeadline, CLEANUP_DEFAULTS, CleanupAbort, cleanupTriangleMesh, type CleanupTriangle } from './cleanup';
import type { SolidCleanupReport, SolidPacket } from './kernel';

type Face = EditableMeshSource['faces'][number];
export interface CleanupSource {
  packet: SolidPacket; output: Mesh; root: (vertex: number) => number;
  provenance: Map<number, { operand: number; materialId?: string }>; size: number; center: Vector3;
  deadline: number /* performance.now() timestamp */;
  inspect: (mesh: EditableMeshSource) => unknown; check: (mesh: EditableMeshSource, volumeSlack: number) => void;
}

export const zero = (value: number) => value === 0 ? 0 : value;
/** The kernel-interpolated source normal at a corner, flipped on backside runs. */
export function sourceNormal(output: Mesh, run: number, vertex: number): Vec3 {
  const extras = output.extras(vertex), normal = new Vector3(extras[2], extras[3], extras[4]);
  if (output.backside(run)) normal.negate();
  if (normal.lengthSq() < 1e-16) throw new Error('NORMAL: interpolated normal cancelled.');
  return normal.normalize().toArray().map(zero) as Vec3;
}
const areaVector = (points: Vec3[]): Vec3 => points.reduce((sum, p, i) =>
  add(sum, cross(sub(p, points[0]), sub(points[(i + 1) % points.length], points[0]))), [0, 0, 0] as Vec3);
/** Largest distance of a corner from the face's own Newell plane through the centroid. */
function planarityResidual(points: Vec3[]): number {
  const normal = areaVector(points), unit = mul(normal, 1 / length(normal));
  const center = mul(points.reduce((sum, p) => add(sum, p), [0, 0, 0] as Vec3), 1 / points.length);
  return Math.max(...points.map(p => Math.abs(dot(sub(p, center), unit))));
}

/** Cleaned conversion of the kernel output, then Float32 pre-pass, validation and repair; throws to request the raw fallback. */
export function cleanedSolidMesh({ packet, output, root, provenance, size, center, deadline, inspect, check }: CleanupSource):
  { mesh: EditableMeshSource; report: SolidCleanupReport; ms: number } {
  const start = performance.now(), index = new Map<number, number>(), positions: Vec3[] = [], triangles: CleanupTriangle[] = [];
  let maxAbs = 0, run = 0;
  for (let triangle = 0; triangle < output.numTri; triangle++) {
    while (run + 1 < output.numRun && triangle * 3 >= output.runIndex[run + 1]) run++;
    const seed = output.runOriginalID[run], origin = provenance.get(seed);
    if (!origin) throw new Error('PROVENANCE: kernel returned an unknown surface origin.');
    const cutWall = packet.operation === 'subtract' && origin.operand !== 0, corners = [...output.verts(triangle)];
    const vertices = corners.map(i => {
      const key = root(i);
      let vertex = index.get(key);
      if (vertex === undefined) {
        const position = [...output.position(key)] as Vec3;
        position.forEach((value, axis) => { maxAbs = Math.max(maxAbs, Math.abs(value * size + center.getComponent(axis))); });
        index.set(key, vertex = positions.length); positions.push(position);
      }
      return vertex;
    }) as CleanupTriangle['vertices'];
    const uvs = corners.map(i => { const p = output.extras(i); return [zero(p[0]), zero(p[1])]; }) as CleanupTriangle['uvs'];
    const materialId = cutWall ? packet.generatedMaterialId ?? packet.operands[0].materialId : origin.materialId;
    triangles.push({ vertices, seed, ...(materialId ? { materialId } : {}), cutWall, uvs,
      normals: corners.map(i => sourceNormal(output, run, i)) as CleanupTriangle['normals'] });
  }
  const faceEpsilon = Math.max(LIMITS.absoluteTolerance, maxAbs * LIMITS.relativeTolerance) / size;
  const result = cleanupTriangleMesh({ positions, triangles }, { faceEpsilon, deadline });
  const vertices = result.positions.map((p, n) => ({ id: `${packet.id}:v${n}`,
    position: new Vector3(...p).multiplyScalar(size).add(center).toArray().map(zero) as Vec3 }));
  const faces: Face[] = result.faces.map((face, n) => {
    const points = face.vertices.map(v => vertices[v].position), normal = new Vector3(...face.normal).normalize().toArray().map(zero) as Vec3;
    const drop = normal.map(Math.abs).indexOf(Math.max(...normal.map(Math.abs)));
    const uvs = face.uvs?.map(uv => uv.map(zero) as [number, number]) ?? points.map(p => (drop === 0 ? [p[1], p[2]] : drop === 1 ? [p[0], p[2]] :
      [p[0], p[1]]).map(value => value / packet.metersPerTile) as [number, number]);
    return { id: `${packet.id}:f${n}`, vertexIds: face.vertices.map(v => vertices[v].id), uvs,
      normals: face.normals?.map(corner => [...corner] as Vec3) ?? points.map(() => [...normal] as Vec3),
      ...(face.materialId ? { materialId: face.materialId } : {}) };
  });
  const edgeMap = new Map<string, EditableMeshSource['edges'][number]>();
  const addEdges = (face: Face) => face.vertexIds.forEach((from, i) => {
    const to = face.vertexIds[(i + 1) % face.vertexIds.length], key = edgeKey(from, to);
    if (!edgeMap.has(key)) edgeMap.set(key, { id: `${packet.id}:e${edgeMap.size}`, vertexIds: [from, to], hard: true });
  });
  faces.forEach(addEdges);
  const mesh: EditableMeshSource = { id: packet.id, type: 'editableMesh', capacity: 'solidBoolean-v1', vertices, faces, edges: [...edgeMap.values()] };
  const position = new Map(vertices.map(v => [v.id, v.position]));
  const pointsOf = (face: Face) => face.vertexIds.map(id => position.get(id)!);
  const slack = CLEANUP_DEFAULTS.tolerance * size * faces.reduce((area, face) => area + length(areaVector(pointsOf(face))) / 2, 0);
  const faceIds = new RegExp(`${packet.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:f\\d+`, 'g'), eps = tolerance(vertices);
  const floatVertices = vertices.map(v => ({ ...v, position: v.position.map(Math.fround) as Vec3 }));
  const floatPosition = new Map(floatVertices.map(v => [v.id, v.position]));
  const floatPointsOf = (face: Face) => face.vertexIds.map(id => floatPosition.get(id)!);
  let repairedFaces = 0, repairs = 0, nextFace = faces.length;
  const triangulate = (face: Face) => analyzeFace(pointsOf(face), eps).triangles.map(corners => ({
    id: `${packet.id}:f${nextFace++}`, vertexIds: corners.map(c => face.vertexIds[c]), uvs: corners.map(c => face.uvs![c]),
    normals: corners.map(c => face.normals![c]), ...(face.materialId ? { materialId: face.materialId } : {}) }));
  // Float32 rounding bends polygons, never triangles; the contact test magnifies the bend by 1 / sin of the angle
  // between the bent face and a neighbouring edge leaving a shared vertex. Triangulating a face adds such edges.
  const incident = new Map<string, number[]>(), untriangulable = new Set<string>();
  const atRisk = (face: Face, f: number) => {
    if (face.vertexIds.length === 3 || untriangulable.has(face.id)) return false;
    const points = floatPointsOf(face), residual = planarityResidual(points);
    if (!residual) return false;
    const normal = areaVector(points), area = length(normal), edges = new Set(face.vertexIds.map((id, i) => edgeKey(id, face.vertexIds[(i + 1) % face.vertexIds.length])));
    return face.vertexIds.some(v => incident.get(v)!.some(q => {
      if (q === f) return false;
      const ids = faces[q].vertexIds, at = ids.indexOf(v);
      return [ids[(at + 1) % ids.length], ids[(at + ids.length - 1) % ids.length]].some(other => {
        if (edges.has(edgeKey(v, other))) return false;
        const edge = sub(floatPosition.get(other)!, floatPosition.get(v)!), sine = Math.abs(dot(edge, normal)) / (length(edge) * area);
        return residual / Math.max(sine, 1e-12) > eps / 2;
      });
    }));
  };
  for (let changed = true; changed;) {
    checkDeadline(deadline);
    incident.clear(); changed = false;
    faces.forEach((face, f) => face.vertexIds.forEach(id => incident.set(id, [...incident.get(id) ?? [], f])));
    const predicted = faces.map(atRisk);
    faces.splice(0, faces.length, ...faces.flatMap((face, f) => {
      if (!predicted[f]) return [face];
      try { const pieces = triangulate(face); repairedFaces++; changed = true; return pieces; } catch { untriangulable.add(face.id); return [face]; }
    }));
  }
  checkDeadline(deadline);
  faces.forEach(addEdges); mesh.edges = [...edgeMap.values()];
  for (;;) try { inspect({ ...mesh, vertices: floatVertices }); check(mesh, slack); break; } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const residual = (f: number) => planarityResidual(floatPointsOf(faces[f]));
    const target = [...new Set(message.match(faceIds) ?? [])].map(id => faces.findIndex(face => face.id === id))
      .filter(f => f >= 0 && faces[f].vertexIds.length > 3)
      .sort((a, b) => residual(b) - residual(a) || faces[b].vertexIds.length - faces[a].vertexIds.length || a - b)[0];
    if (target === undefined || repairs === 64) throw error;
    if (performance.now() > deadline) throw new CleanupAbort(`Float32 repair budget exceeded: ${message}`);
    let pieces: Face[];
    try { pieces = triangulate(faces[target]); } catch { throw error; }
    faces.splice(target, 1, ...pieces); pieces.forEach(addEdges); mesh.edges = [...edgeMap.values()]; repairs++; repairedFaces++;
  }
  return { mesh, ms: performance.now() - start, report: { facesBefore: output.numTri, facesAfter: faces.length, verticesBefore: positions.length,
    verticesAfter: vertices.length, maxDisplacement: result.maxDisplacement * size, repairedFaces } };
}

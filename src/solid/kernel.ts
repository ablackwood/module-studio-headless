import createModule, { type Manifold, type ManifoldToplevel } from 'manifold-3d';
import { Matrix3, Matrix4, Vector3 } from 'three';
import type { EditableMeshSource, Vec3 } from '../model/types';
import { analyze } from '../topology/validation';
import { cross, defaultUVs, dot, edgeKey, sub } from '../topology/geometry';
import { cleanedSolidMesh, sourceNormal } from './cleanupMesh';

export const GENERAL_SOLID_LIMITS = Object.freeze({
  inputTriangles: 8192, outputTriangles: 8192, tools: 16, graphNodes: 256, graphDepth: 64,
  durationMs: 15000, packetBytes: 16 * 1024 * 1024,
});
/** Fractions of durationMs after evaluation start: skip cleanup past skipAfter, abort it at deadline; the rest is for the raw fallback. */
const CLEANUP_BUDGET = Object.freeze({ skipAfter: .3, deadline: .45 });
export const SOLID_KERNEL = 'manifold-3d@3.5.4';
export const SOLID_POLICY = 2;
export type SolidOperation = 'union' | 'subtract' | 'intersect';
export interface SolidOperand { mesh: EditableMeshSource; matrix: number[]; materialId?: string; label: string }
export interface SolidPacket {
  id: string; operation: SolidOperation; operands: SolidOperand[];
  generatedMaterialId?: string; metersPerTile: number; cleanup?: boolean;
}
export interface SolidCleanupReport {
  facesBefore: number; facesAfter: number; verticesBefore: number; verticesAfter: number;
  maxDisplacement: number /* metres */; repairedFaces: number; fallback?: string;
}
export interface SolidEvaluation {
  status: 'valid' | 'empty' | 'noop'; mesh?: EditableMeshSource;
  volume: number; targetVolume: number; components: number; triangles: number; cleanup?: SolidCleanupReport;
  timing: { initializationMs: number; preparationMs: number; kernelMs: number; validationMs: number; cleanupMs?: number };
}
export class SolidCoplanarError extends Error {
  readonly code = 'PRECISION_COPLANAR' as const;
  constructor(readonly operands: [number, number], readonly labels: [string, string],
    readonly separation: number, readonly resolution: number) {
    super(`PRECISION ${labels[0]} / ${labels[1]}: distinct near-coplanar surfaces separated by ${separation * 1000} mm are below the ${resolution * 1000} mm evaluation resolution.`);
    this.name = 'SolidCoplanarError';
  }
}
let modulePromise: Promise<ManifoldToplevel> | undefined;
export function loadSolidKernel(wasmUrl?: string): Promise<ManifoldToplevel> {
  return modulePromise ??= createModule(wasmUrl ? { locateFile: () => wasmUrl } : undefined)
    .then(module => { module.setup(); return module; });
}

export function checkedAffine(values: number[]): Matrix4 {
  if (!Array.isArray(values) || values.length !== 16 || !values.every(Number.isFinite) ||
      values[3] !== 0 || values[7] !== 0 || values[11] !== 0 || values[15] !== 1) {
    throw new Error('AFFINE: operands require a finite column-major affine matrix.');
  }
  const matrix = new Matrix4().fromArray(values), determinant = matrix.determinant();
  if (!(determinant > 0)) throw new Error('AFFINE: singular or reflected operand.');
  const inverse = matrix.clone().invert();
  const norm = (m: Matrix4) => Math.max(...[0, 1, 2].map(row =>
    Math.abs(m.elements[row]) + Math.abs(m.elements[row + 4]) + Math.abs(m.elements[row + 8])));
  if (!Number.isFinite(norm(matrix) * norm(inverse)) || norm(matrix) * norm(inverse) > 1e8) {
    throw new Error('PRECISION: relative transform is ill-conditioned.');
  }
  return matrix;
}

export function inspectSolidMesh(mesh: EditableMeshSource): { triangles: number; volume: number; shells: number } {
  const analysis = analyze(mesh);
  if ([...analysis.uses.values()].some(uses => uses.length !== 2)) throw new Error('OPEN_SOLID: body has boundary edges.');
  let volume6 = 0, triangles = 0;
  const origin = mesh.vertices[0].position;
  for (const face of analysis.faces) for (const corners of face.triangles) {
    const [a, b, c] = corners.map(index => sub(face.points[index], origin));
    volume6 += dot(a, cross(b, c)); triangles++;
  }
  const neighbors = analysis.faces.map(() => [] as number[]);
  for (const uses of analysis.uses.values()) {
    neighbors[uses[0].face].push(uses[1].face); neighbors[uses[1].face].push(uses[0].face);
  }
  let shells = 0;
  const visited = new Set<number>();
  for (let i = 0; i < neighbors.length; i++) {
    if (visited.has(i)) continue;
    shells++;
    const pending = [i];
    while (pending.length) {
      const f = pending.pop()!;
      if (visited.has(f)) continue;
      visited.add(f); pending.push(...neighbors[f]);
    }
  }
  return { triangles, volume: volume6 / 6, shells };
}

/** Only explicit canonical topology / kernel merge vectors establish vertex identity. */
export async function evaluateSolidPacket(packet: SolidPacket, wasmUrl?: string, onStage?: (stage: string) => void): Promise<SolidEvaluation> {
  if (!['union', 'subtract', 'intersect'].includes(packet.operation)) throw new Error('OPERATION: unknown solid operation.');
  if (packet.operands.length < 2 || packet.operands.length > GENERAL_SOLID_LIMITS.tools + 1) throw new Error('OPERANDS: requires one target and 1–16 tools.');
  if (!(packet.metersPerTile > 0) || !Number.isFinite(packet.metersPerTile)) throw new Error('UV: metersPerTile must be positive and finite.');
  onStage?.('Initializing local WASM');
  const before = performance.now(), module = await loadSolidKernel(wasmUrl), initializationMs = performance.now() - before;
  onStage?.('Preparing and validating operands');
  const allocations: Manifold[] = [];
  const own = (value: Manifold) => { allocations.push(value); return value; };
  const provenance = new Map<number, { operand: number; materialId?: string }>();
  const prepared = packet.operands.map((operand, index) => {
    try {
      const analysis = analyze(operand.mesh), info = inspectSolidMesh(operand.mesh);
      const matrix = checkedAffine(operand.matrix), normalMatrix = new Matrix3().getNormalMatrix(matrix);
      return { operand, analysis, info, matrix, normalMatrix,
        positions: operand.mesh.vertices.map(v => new Vector3(...v.position).applyMatrix4(matrix)) };
    } catch (error) { throw new Error(`INPUT ${operand.label || index}: ${error instanceof Error ? error.message : error}`); }
  });
  const inputTriangles = prepared.reduce((n, p) => n + p.info.triangles, 0);
  if (inputTriangles > GENERAL_SOLID_LIMITS.inputTriangles) throw new Error(`BUDGET: input has ${inputTriangles} triangles; limit ${GENERAL_SOLID_LIMITS.inputTriangles}.`);
  const min = new Vector3(Infinity, Infinity, Infinity), max = new Vector3(-Infinity, -Infinity, -Infinity);
  for (const item of prepared) for (const p of item.positions) { min.min(p); max.max(p); }
  const center = min.clone().add(max).multiplyScalar(0.5), size = max.clone().sub(min).length();
  if (!(size > 0) || !Number.isFinite(size)) throw new Error('PRECISION: invalid evaluation extent.');
  const planes = prepared.map(item => item.analysis.faces.map(face => ({
    normal: new Vector3(...face.normal).applyMatrix3(item.normalMatrix).normalize(),
    point: new Vector3(...face.points[0]).applyMatrix4(item.matrix).sub(center),
    min: new Vector3(Infinity, Infinity, Infinity), max: new Vector3(-Infinity, -Infinity, -Infinity),
    points: face.points.map(point => new Vector3(...point).applyMatrix4(item.matrix)),
  })));
  planes.forEach(faces => faces.forEach(face => face.points.forEach(point => { face.min.min(point); face.max.max(point); })));
  const lengthResolution = size * 2e-7;
  for (let a = 0; a < planes.length; a++) for (let b = a + 1; b < planes.length; b++) {
    for (const fa of planes[a]) for (const fb of planes[b]) {
      if (Math.abs(fa.normal.dot(fb.normal)) < 1 - 1e-12) continue;
      const separation = Math.abs(fa.normal.dot(fb.point.clone().sub(fa.point)));
      if (separation <= size * 1e-12 || separation >= lengthResolution) continue;
      if ([0, 1, 2].some(axis => fa.min.getComponent(axis) > fb.max.getComponent(axis) + lengthResolution ||
        fb.min.getComponent(axis) > fa.max.getComponent(axis) + lengthResolution)) continue;
      throw new SolidCoplanarError([a, b], [packet.operands[a].label, packet.operands[b].label], separation, lengthResolution);
    }
  }
  const kernelStart = performance.now();
  const preparationMs = kernelStart - before - initializationMs;
  onStage?.('Evaluating solid Boolean');
  try {
    const solids = prepared.map(({ operand, analysis, positions, normalMatrix }, operandIndex) => {
      const properties: number[] = [], indices: number[] = [], from: number[] = [], to: number[] = [];
      const runs: number[] = [], originals: number[] = [], faces: number[] = [];
      const firstVertex = new Map<string, number>();
      operand.mesh.faces.forEach((face, f) => {
        const original = module.Manifold.reserveIDs(1);
        provenance.set(original, { operand: operandIndex, materialId: face.materialId ?? operand.materialId });
        runs.push(indices.length); originals.push(original);
        const base = properties.length / 8;
        const faceUvs = face.uvs ?? defaultUVs(analysis.faces[f]);
        face.vertexIds.forEach((id, corner) => {
          const vi = analysis.vertexIndex.get(id)!, vertex = base + corner;
          const p = positions[vi].clone().sub(center).multiplyScalar(1 / size);
          const n = new Vector3(...(face.normals?.[corner] ?? analysis.cornerNormals[f][corner])).applyMatrix3(normalMatrix).normalize();
          const uv = faceUvs[corner];
          properties.push(p.x, p.y, p.z, ...uv, n.x, n.y, n.z);
          const first = firstVertex.get(id);
          if (first !== undefined) { from.push(vertex); to.push(first); } else firstVertex.set(id, vertex);
        });
        for (const triangle of analysis.faces[f].triangles) { indices.push(...triangle.map(c => base + c)); faces.push(f); }
      });
      runs.push(indices.length);
      const solid = own(new module.Manifold(new module.Mesh({
        numProp: 8, vertProperties: new Float32Array(properties), triVerts: new Uint32Array(indices),
        mergeFromVert: new Uint32Array(from), mergeToVert: new Uint32Array(to),
        runIndex: new Uint32Array(runs), runOriginalID: new Uint32Array(originals), faceID: new Uint32Array(faces),
      })));
      if (solid.status() !== 'NoError') throw new Error(`KERNEL_INPUT ${operand.label}: ${solid.status()}.`);
      if (solid.numTri() !== indices.length / 3) throw new Error(`PRECISION ${operand.label}: kernel collapsed input triangles; simplify or rescale explicitly.`);
      return solid;
    });
    let result = solids[0];
    for (const tool of solids.slice(1)) result = own(packet.operation === 'union' ? result.add(tool) :
      packet.operation === 'subtract' ? result.subtract(tool) : result.intersect(tool));
    if (result.status() !== 'NoError') throw new Error(`KERNEL_RESULT: ${result.status()}.`);
    const volume = result.volume() * size ** 3, targetVolume = solids[0].volume() * size ** 3;
    const triangles = result.numTri();
    const kernelMs = performance.now() - kernelStart;
    if (!triangles) return { status: 'empty', volume: 0, targetVolume, components: 0, triangles: 0,
      timing: { initializationMs, preparationMs, kernelMs, validationMs: 0 } };
    if (triangles > GENERAL_SOLID_LIMITS.outputTriangles) throw new Error(`BUDGET: output has ${triangles} triangles; limit ${GENERAL_SOLID_LIMITS.outputTriangles}.`);
    const validateStart = performance.now(), output = result.getMesh();
    onStage?.('Reconstructing and validating result');
    const parent = Array.from({ length: output.numVert }, (_, i) => i);
    const root = (i: number): number => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
    output.mergeFromVert.forEach((from, i) => {
      const to = output.mergeToVert[i];
      if ([...output.position(from)].some((value, axis) => value !== output.position(to)[axis])) throw new Error('TOPOLOGY: kernel merge vectors disagree on position.');
      parent[root(from)] = root(to);
    });
    const rawMesh = (): EditableMeshSource => {
      const vertices: EditableMeshSource['vertices'] = [], canonical = new Map<number, string>();
      const canonicalPositions = new Map<string, Vec3>();
      const vertexId = (i: number): string => {
        const key = root(i), existing = canonical.get(key);
        if (existing) return existing;
        const position = new Vector3(...output.position(key)).multiplyScalar(size).add(center);
        const id = `${packet.id}:v${vertices.length}`;
        const value = position.toArray().map(value => value === 0 ? 0 : value) as Vec3;
        canonical.set(key, id); canonicalPositions.set(id, value); vertices.push({ id, position: value }); return id;
      };
      const faces: EditableMeshSource['faces'] = [];
      let run = 0;
      for (let triangle = 0; triangle < output.numTri; triangle++) {
        while (run + 1 < output.numRun && triangle * 3 >= output.runIndex[run + 1]) run++;
        const origin = provenance.get(output.runOriginalID[run]);
        if (!origin) throw new Error('PROVENANCE: kernel returned an unknown surface origin.');
        const cutWall = packet.operation === 'subtract' && origin.operand !== 0;
        const corners = [...output.verts(triangle)];
        const vertexIds = corners.map(vertexId);
        const wallPoints = vertexIds.map(id => canonicalPositions.get(id)!);
        const wallNormal = cross(sub(wallPoints[1], wallPoints[0]), sub(wallPoints[2], wallPoints[0]));
        const drop = wallNormal.map(Math.abs).indexOf(Math.max(...wallNormal.map(Math.abs)));
        const normals = corners.map(index => sourceNormal(output, run, index));
        const uvs = corners.map((index, corner) => {
          if (!cutWall) { const p = output.extras(index); return [p[0] === 0 ? 0 : p[0], p[1] === 0 ? 0 : p[1]] as [number, number]; }
          const position = canonicalPositions.get(vertexIds[corner])!;
          return (drop === 0 ? [position[1], position[2]] : drop === 1 ? [position[0], position[2]] :
            [position[0], position[1]]).map(value => value / packet.metersPerTile) as [number, number];
        });
        const materialId = cutWall ? packet.generatedMaterialId ?? packet.operands[0].materialId : origin.materialId;
        faces.push({ id: `${packet.id}:f${triangle}`, vertexIds, uvs, normals, ...(materialId ? { materialId } : {}) });
      }
      const edgeMap = new Map<string, EditableMeshSource['edges'][number]>();
      for (const face of faces) face.vertexIds.forEach((from, i) => {
        const to = face.vertexIds[(i + 1) % 3], key = edgeKey(from, to);
        if (!edgeMap.has(key)) edgeMap.set(key, { id: `${packet.id}:e${edgeMap.size}`, vertexIds: [from, to], hard: true });
      });
      return { id: packet.id, type: 'editableMesh', capacity: 'solidBoolean-v1', vertices, faces, edges: [...edgeMap.values()] };
    };
    const checkMesh = (mesh: EditableMeshSource, volumeSlack = 0) => {
      const info = inspectSolidMesh(mesh);
      const floatMesh = { ...mesh, vertices: mesh.vertices.map(v => ({ ...v, position: v.position.map(Math.fround) as Vec3 })) };
      inspectSolidMesh(floatMesh);
      if (Math.abs(info.volume - volume) > Math.max(size ** 3 * 1e-7, Math.abs(volume) * 2e-5, volumeSlack)) throw new Error('PRECISION: canonical result volume differs from kernel.');
    };
    let mesh: EditableMeshSource | undefined, cleanup: SolidCleanupReport | undefined, cleanupMs: number | undefined, fallback: string | undefined;
    if (packet.cleanup && performance.now() - before > CLEANUP_BUDGET.skipAfter * GENERAL_SOLID_LIMITS.durationMs) fallback = 'cleanup time budget exceeded';
    else if (packet.cleanup) {
      const start = performance.now();
      try {
        ({ mesh, report: cleanup, ms: cleanupMs } = cleanedSolidMesh({ packet, output, root, provenance, size, center,
          deadline: before + CLEANUP_BUDGET.deadline * GENERAL_SOLID_LIMITS.durationMs, inspect: inspectSolidMesh, check: checkMesh }));
      }
      catch (error) { fallback = error instanceof Error ? error.message : String(error); cleanupMs = performance.now() - start; }
    }
    if (!mesh) {
      mesh = rawMesh(); checkMesh(mesh);
      if (packet.cleanup) cleanup = { facesBefore: output.numTri, facesAfter: mesh.faces.length, verticesBefore: mesh.vertices.length,
        verticesAfter: mesh.vertices.length, maxDisplacement: 0, repairedFaces: 0, fallback };
    }
    // Verify no-op by symmetric difference, not only equal volume.
    let status: SolidEvaluation['status'] = 'valid';
    if (packet.operation !== 'intersect' && Math.abs(volume - targetVolume) < size ** 3 * 1e-9) {
      const removed = own(solids[0].subtract(result)), added = own(result.subtract(solids[0]));
      if (removed.isEmpty() && added.isEmpty()) status = 'noop';
    }
    const parts = result.decompose(); parts.forEach(own);
    const components = parts.filter(part => part.volume() > 0).length;
    return { status, mesh, volume, targetVolume, components, triangles, ...(cleanup ? { cleanup } : {}),
      timing: { initializationMs, preparationMs, kernelMs, validationMs: performance.now() - validateStart - (cleanupMs ?? 0), ...(cleanupMs === undefined ? {} : { cleanupMs }) } };
  } finally { for (const allocation of allocations.reverse()) allocation.delete(); }
}

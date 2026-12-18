import { Box3, Line3, Matrix3, Matrix4, Triangle, Vector3 } from 'three';
import { evaluateEditingSource } from '../geometry/editing';
import { analyzeFace, edgeKey, tolerance as meshTolerance } from '../topology/geometry';
import { analyze, validateEditableMesh } from '../topology/validation';
import { cloneDocument, newId, objectById, owns, subtreeIds, unlockedObjectById } from './helpers';
import { commitEditableSource, getEditableSource } from './modeling';
import { moveObjectVisible, resolveMoveAnchor, type MoveAnchor } from './precisionMove';
import { geometryProtected } from './solidBoolean';
import { sourceDependencies, sourceObjectIds } from './source-usage';
import type { EditorStore } from './store';
import { worldMatrix } from './transforms';
import type { EditableMeshSource, Project, Vec3 } from './types';

export type SnapFeature = 'face' | 'edge' | 'vertex';
export interface PickedSnapArgs { kind: 'picked'; feature: SnapFeature; source: MoveAnchor; target: MoveAnchor }
export interface AutoSnapArgs { kind: 'auto'; movingObjectIds: string[]; stationaryObjectIds: string[]; tolerance: number }
export type FeatureSnapArgs = PickedSnapArgs | AutoSnapArgs;
export interface SnapMove { objectId: string; vertexId: string; from: Vec3; to: Vec3; kind: SnapFeature }
export interface PreparedFeatureSnap { moves: SnapMove[]; maxDisplacement: number; counts: Record<SnapFeature, number>; splitFaces: number }
export const DEFAULT_SNAP_TOLERANCE = 1e-6;
export const MAX_SNAP_TOLERANCE = 1e-3;

interface BakedBody { id: string; name: string; source: EditableMeshSource; world: Matrix4 }
interface SnapFace { normal: Vector3; point: Vector3; triangles: Triangle[]; box: Box3 }
interface SnapEdge { line: Line3; box: Box3 }
interface SnapCell { vertices: Vector3[]; edges: SnapEdge[]; faces: SnapFace[] }
interface SnapGrid { min: Vector3; size: number; counts: number[]; cells: Map<number, SnapCell> }
/** `oversize` holds elements spanning too many cells; they are scanned linearly with their AABB test. */
interface SnapTarget { box: Box3; grid: SnapGrid; faces: SnapFace[]; oversize: SnapCell }
interface SnapUpdate { id: string; source: EditableMeshSource; splitFaces: number }
interface SnapPlan { moves: SnapMove[]; updates: SnapUpdate[] }
interface PlaneHit { face: SnapFace; offset: number; distance: number }
const SOURCE_KINDS = { face: 'mesh-face-center', edge: 'mesh-edge-midpoint', vertex: 'mesh-vertex' } as const;
const MAX_ELEMENT_CELLS = 64;
const plans = new WeakMap<PreparedFeatureSnap, { project: Project; updates: SnapUpdate[] }>();

/** Snapping materializes primitive, derived or shared bodies as unique editable meshes. */
export function convertsOnSnap(project: Project, ids: string[]): boolean {
  return ids.some(id => {
    const source = project.geometrySourcesById[project.objectsById[id]?.sourceId ?? ''];
    return !!source && (source.type !== 'editableMesh' || sourceObjectIds(project, source.id).some(user => user !== id) ||
      Object.values(project.geometrySourcesById).some(other => sourceDependencies(other).includes(source.id)));
  });
}
function assertMovingBody(project: Project, id: string): void {
  const object = unlockedObjectById(project, id);
  if (!moveObjectVisible(project, id)) throw new Error(`"${object.name}" is hidden by itself or an ancestor.`);
  if (object.kind !== 'mesh' || !object.sourceId) throw new Error('Snap moves mesh bodies only.');
  if (object.skin) throw new Error('Bound (skinned) mesh vertices cannot be snapped; clear the skin first.');
  if (project.geometrySourcesById[object.sourceId]?.type === 'cad') throw new Error('CAD bodies can be snap destinations only.');
  geometryProtected(project, id);
}
// Baked frame: commitEditableSource bakes object scale into the source and resets it to [1, 1, 1].
function bakedBody(project: Project, id: string): BakedBody {
  const { object, source } = getEditableSource(project, id, true);
  return { id, name: object.name, source, world: worldMatrix(project, id).multiply(new Matrix4().makeScale(...object.transform.scale).invert()) };
}
function planar(points: Vec3[], epsilon: number): boolean {
  try { analyzeFace(points, epsilon); return true; } catch { return false; }
}
function updatedBody(body: BakedBody, moves: SnapMove[]): SnapUpdate {
  const inverse = body.world.clone().invert();
  const moved = new Map(moves.map(move => [move.vertexId, new Vector3(...move.to).applyMatrix4(inverse).toArray()]));
  const vertices = body.source.vertices.map(vertex => moved.has(vertex.id) ? { ...vertex, position: moved.get(vertex.id)! } : vertex);
  const positions = new Map(vertices.map(vertex => [vertex.id, vertex.position])), epsilon = meshTolerance(vertices);
  const analysis = analyze(body.source), edges = [...body.source.edges], keys = new Set(edges.map(edge => edgeKey(...edge.vertexIds)));
  let splitFaces = 0;
  // Split with the pre-move triangulation: it is valid for the nearly planar original polygon.
  const faces = body.source.faces.flatMap((face, f) => {
    if (face.vertexIds.length <= 3 || !face.vertexIds.some(id => moved.has(id)) || planar(face.vertexIds.map(id => positions.get(id)!), epsilon)) return [face];
    splitFaces++;
    return analysis.faces[f].triangles.map(corners => {
      const vertexIds = corners.map(corner => face.vertexIds[corner]);
      vertexIds.forEach((a, i) => {
        const b = vertexIds[(i + 1) % 3], key = edgeKey(a, b);
        if (!keys.has(key)) { keys.add(key); edges.push({ id: newId(), vertexIds: [a, b], hard: false }); }
      });
      return { ...face, id: newId(), vertexIds, ...(face.uvs ? { uvs: corners.map(corner => face.uvs![corner]) } : {}),
        ...(face.normals ? { normals: corners.map(corner => face.normals![corner]) } : {}) };
    });
  });
  const source = { ...body.source, vertices, faces, edges }, issues = validateEditableMesh(source);
  if (issues.length) throw new Error(`${body.name}: ${issues.join('; ')}`);
  return { id: body.id, source, splitFaces };
}
function gridAxis({ min, size, counts }: SnapGrid, value: number, axis: number): number {
  return Math.min(counts[axis] - 1, Math.max(0, Math.floor((value - min.getComponent(axis)) / size)));
}
function gridKey(grid: SnapGrid, x: number, y: number, z: number): number {
  return (x * grid.counts[1] + y) * grid.counts[2] + z;
}
function gridRange(grid: SnapGrid, box: Box3): number[][] {
  return [0, 1, 2].map(axis => [gridAxis(grid, box.min.getComponent(axis), axis), gridAxis(grid, box.max.getComponent(axis), axis)]);
}
const rangeCells = (range: number[][]) => range.reduce((count, [low, high]) => count * (high - low + 1), 1);
function gridCells(grid: SnapGrid, [[x0, x1], [y0, y1], [z0, z1]]: number[][], visit: (key: number) => void): void {
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) visit(gridKey(grid, x, y, z));
}
function gridCell(grid: SnapGrid, p: Vector3): SnapCell | undefined {
  return grid.cells.get(gridKey(grid, gridAxis(grid, p.x, 0), gridAxis(grid, p.y, 1), gridAxis(grid, p.z, 2)));
}
function buildTarget(mesh: EditableMeshSource, world: Matrix4, tolerance: number): SnapTarget {
  const analysis = analyze(mesh), normalMatrix = new Matrix3().getNormalMatrix(world);
  const vertices = mesh.vertices.map(vertex => new Vector3(...vertex.position).applyMatrix4(world));
  const byId = new Map(mesh.vertices.map((vertex, index) => [vertex.id, vertices[index]]));
  const bounds = (points: Vector3[], margin = tolerance) => new Box3().setFromPoints(points).expandByScalar(margin);
  const box = bounds(vertices, tolerance * Math.SQRT2), extent = box.getSize(new Vector3()), size = Math.max(tolerance * 4, Math.max(extent.x, extent.y, extent.z) / 64);
  const grid: SnapGrid = { min: box.min, size, counts: extent.toArray().map(value => Math.floor(value / size) + 1), cells: new Map() };
  const oversize: SnapCell = { vertices: [], edges: [], faces: [] }, faces: SnapFace[] = [];
  const add = <K extends keyof SnapCell>(kind: K, item: SnapCell[K][number], itemBox: Box3) => {
    const range = gridRange(grid, itemBox);
    if (rangeCells(range) > MAX_ELEMENT_CELLS) { (oversize[kind] as SnapCell[K][number][]).push(item); return; }
    gridCells(grid, range, key => {
      let cell = grid.cells.get(key);
      if (!cell) grid.cells.set(key, cell = { vertices: [], edges: [], faces: [] });
      (cell[kind] as SnapCell[K][number][]).push(item);
    });
  };
  vertices.forEach(vertex => add('vertices', vertex, bounds([vertex])));
  mesh.edges.forEach(edge => {
    const line = new Line3(byId.get(edge.vertexIds[0])!, byId.get(edge.vertexIds[1])!), edgeBox = bounds([line.start, line.end]);
    add('edges', { line, box: edgeBox }, edgeBox);
  });
  for (const face of analysis.faces) {
    const points = face.points.map(point => new Vector3(...point).applyMatrix4(world));
    const snapFace = { normal: new Vector3(...face.normal).applyMatrix3(normalMatrix).normalize(), point: points[0],
      triangles: face.triangles.map(([a, b, c]) => new Triangle(points[a], points[b], points[c])), box: bounds(points, tolerance * Math.SQRT2) };
    add('faces', snapFace, snapFace.box); faces.push(snapFace);
  }
  return { box, grid, faces, oversize };
}
/** Destination planes that a whole, parallel moving face lies within tolerance of, keyed by the face's vertex IDs. */
function pinnedPlanes(source: EditableMeshSource, world: Map<string, Vector3>, normalMatrix: Matrix3, targets: SnapTarget[], tolerance: number): Map<string, Set<SnapFace>> {
  const result = new Map<string, Set<SnapFace>>(), offset = new Vector3(), analysis = analyze(source);
  source.faces.forEach((face, f) => {
    const points = face.vertexIds.map(id => world.get(id)!), box = new Box3().setFromPoints(points);
    const normal = new Vector3(...analysis.faces[f].normal).applyMatrix3(normalMatrix).normalize(), planes = new Set<SnapFace>();
    const test = (destination: SnapFace) => {
      // Narrower than the kernel's coplanar gate, which overlaps face boxes with a size × 2e-7 margin.
      if (!planes.has(destination) && destination.box.intersectsBox(box) && Math.abs(normal.dot(destination.normal)) >= 1 - 1e-9 &&
        points.every(point => Math.abs(offset.subVectors(point, destination.point).dot(destination.normal)) <= tolerance)) planes.add(destination);
    };
    for (const target of targets) {
      if (!target.box.intersectsBox(box)) continue;
      const range = gridRange(target.grid, box);
      if (rangeCells(range) > target.faces.length) { target.faces.forEach(test); continue; }
      gridCells(target.grid, range, key => target.grid.cells.get(key)?.faces.forEach(test));
      target.oversize.faces.forEach(test);
    }
    if (planes.size) for (const id of face.vertexIds) {
      const set = result.get(id) ?? new Set<SnapFace>();
      planes.forEach(plane => set.add(plane)); result.set(id, set);
    }
  });
  return result;
}
/** Least-norm projection onto the intersection of 2–3 planes: x = p − Nᵀ(NNᵀ)⁻¹(Np − d). */
function intersectPlanes(p: Vector3, hits: PlaneHit[]): Vector3 {
  const n = [0, 1, 2].map(i => hits[i]?.face.normal), g = (i: number, j: number) => n[i] && n[j] ? n[i].dot(n[j]) : +(i === j);
  const inverse = new Matrix3().set(g(0, 0), g(0, 1), g(0, 2), g(1, 0), g(1, 1), g(1, 2), g(2, 0), g(2, 1), g(2, 2)).invert();
  const lambda = new Vector3(...[0, 1, 2].map(i => hits[i]?.offset ?? 0)).applyMatrix3(inverse).toArray();
  return hits.reduce((x, hit, i) => x.addScaledVector(hit.face.normal, -lambda[i]), p.clone());
}
function snapVertex(p: Vector3, targets: SnapTarget[], tolerance: number, pinned?: Set<SnapFace>): { to: Vector3; kind: SnapFeature } | undefined {
  const closest = new Vector3(), projected = new Vector3();
  const cells = targets.flatMap(target => target.box.containsPoint(p) ? [target.oversize, ...[gridCell(target.grid, p)].filter(cell => !!cell)] : []);
  let vertex: Vector3 | undefined, best = Infinity;
  for (const cell of cells) for (const candidate of cell.vertices) {
    const distance = candidate.distanceTo(p);
    if (distance <= tolerance && distance < best) { vertex = candidate; best = distance; }
  }
  if (vertex) return { to: vertex.clone(), kind: 'vertex' };
  let line: Line3 | undefined;
  for (const cell of cells) for (const edge of cell.edges) {
    if (!edge.box.containsPoint(p)) continue;
    const distance = edge.line.closestPointToPoint(p, true, closest).distanceTo(p);
    if (distance <= tolerance && distance < best) { line = edge.line; best = distance; }
  }
  if (line) return { to: line.closestPointToPoint(p, false, new Vector3()), kind: 'edge' };
  const hits: PlaneHit[] = [], seen = new Set<SnapFace>();
  for (const face of [...pinned ?? [], ...cells.flatMap(cell => cell.faces)]) {
    if (seen.has(face)) continue;
    seen.add(face);
    const whole = pinned?.has(face) ?? false;
    if (!whole && !face.box.containsPoint(p)) continue;
    const offset = closest.subVectors(p, face.point).dot(face.normal), distance = Math.abs(offset);
    if (distance > tolerance) continue;
    if (!whole) {
      projected.copy(p).addScaledVector(face.normal, -offset);
      if (!face.triangles.some(triangle => triangle.closestPointToPoint(projected, closest).distanceTo(projected) <= tolerance)) continue;
    }
    hits.push({ face, offset, distance });
  }
  const families: PlaneHit[] = [];
  for (const hit of hits.sort((a, b) => a.distance - b.distance)) {
    if (!families.some(family => Math.abs(family.face.normal.dot(hit.face.normal)) >= 1 - 1e-12)) families.push(hit);
  }
  if (!families.length) return undefined;
  const chosen = [families[0]], axis = new Vector3();
  for (const hit of families.slice(1)) {
    if (chosen.length === 3) break;
    const n = hit.face.normal;
    if (chosen.some(other => axis.crossVectors(n, other.face.normal).length() < 1e-3)) continue;
    // Pairwise non-parallel normals can still be coplanar, which makes NNᵀ singular.
    if (chosen.length === 2 && Math.abs(n.dot(axis.crossVectors(chosen[0].face.normal, chosen[1].face.normal).normalize())) < 1e-3) continue;
    chosen.push(hit);
  }
  for (let count = chosen.length; count >= 2; count--) {
    const used = chosen.slice(0, count), to = intersectPlanes(p, used);
    if (to.distanceTo(p) <= 2 * tolerance && used.every(({ face }) => {
      const d = face.normal.dot(face.point);
      return Math.abs(face.normal.dot(to) - d) <= 1e-12 * Math.max(1, Math.abs(d));
    })) return { to, kind: 'face' };
  }
  return { to: p.clone().addScaledVector(families[0].face.normal, -families[0].offset), kind: 'face' };
}
function pickedSnap(project: Project, { feature, source, target }: PickedSnapArgs): SnapPlan {
  assertMovingBody(project, source.objectId);
  if (source.objectId === target.objectId || subtreeIds(project, source.objectId).includes(target.objectId)) {
    throw new Error('The destination must be a different, stationary body.');
  }
  if (source.kind !== SOURCE_KINDS[feature] || !('elementId' in source)) throw new Error(`Pick a mesh ${feature} as the snap source.`);
  resolveMoveAnchor(project, source);
  const body = bakedBody(project, source.objectId);
  const vertexIds = feature === 'vertex' ? [source.elementId]
    : (feature === 'face' ? body.source.faces : body.source.edges).find(element => element.id === source.elementId)?.vertexIds;
  if (!vertexIds) throw new Error('The logical anchor is stale, unsupported, or lacks native geometry. Pick a supported point again.');
  const candidate = resolveMoveAnchor(project, target);
  let snap: (p: Vector3) => Vector3;
  if (feature === 'face') {
    if (!candidate.normal) throw new Error('Pick a planar destination face.');
    const n = new Vector3(...candidate.normal).normalize();
    let q = new Vector3(...candidate.position);
    if (target.kind === 'mesh-face-center') {
      const mesh = evaluateEditingSource(target.sourceId, project.geometrySourcesById);
      const first = mesh.faces.find(face => face.id === target.elementId)!.vertexIds[0];
      q = new Vector3(...mesh.vertices.find(vertex => vertex.id === first)!.position).applyMatrix4(worldMatrix(project, target.objectId));
    }
    snap = p => p.clone().addScaledVector(n, -p.clone().sub(q).dot(n));
  } else if (feature === 'edge') {
    if (!candidate.direction) throw new Error('Pick a straight destination edge.');
    const d = new Vector3(...candidate.direction).normalize(), c = new Vector3(...candidate.position);
    snap = p => c.clone().addScaledVector(d, p.clone().sub(c).dot(d));
  } else {
    const c = new Vector3(...candidate.position);
    snap = () => c.clone();
  }
  const positions = new Map(body.source.vertices.map(vertex => [vertex.id, vertex.position]));
  const moves = vertexIds.flatMap(vertexId => {
    const from = new Vector3(...positions.get(vertexId)!).applyMatrix4(body.world), to = snap(from);
    return from.distanceTo(to) > 0 ? [{ objectId: body.id, vertexId, from: from.toArray(), to: to.toArray(), kind: feature }] : [];
  });
  if (!moves.length) throw new Error('Already coincident; nothing to snap.');
  return { moves, updates: [updatedBody(body, moves)] };
}
function autoSnap(project: Project, { movingObjectIds, stationaryObjectIds, tolerance }: AutoSnapArgs): SnapPlan {
  const distinct = (ids: string[], label: string) => {
    if (!Array.isArray(ids) || !ids.length || ids.length > 128 || new Set(ids).size !== ids.length) throw new Error(`Select 1-128 distinct ${label} bodies.`);
  };
  distinct(movingObjectIds, 'moving'); distinct(stationaryObjectIds, 'stationary');
  if (movingObjectIds.some(id => stationaryObjectIds.includes(id))) throw new Error('A body cannot be both moving and stationary.');
  if (!(Number.isFinite(tolerance) && tolerance > 0 && tolerance <= MAX_SNAP_TOLERANCE)) {
    throw new Error(`Snap tolerance must be greater than 0 and at most ${MAX_SNAP_TOLERANCE * 1000} mm.`);
  }
  movingObjectIds.forEach(id => assertMovingBody(project, id));
  const targets = stationaryObjectIds.map(id => {
    const object = objectById(project, id);
    if (object.kind !== 'mesh' || !object.sourceId || !owns(project.geometrySourcesById, object.sourceId) ||
        project.geometrySourcesById[object.sourceId].type === 'cad' || !moveObjectVisible(project, id)) {
      throw new Error('Auto snap destinations must be mesh bodies; use Picked snap for CAD destinations.');
    }
    return buildTarget(evaluateEditingSource(object.sourceId, project.geometrySourcesById), worldMatrix(project, id), tolerance);
  });
  const moves: SnapMove[] = [], updates: SnapUpdate[] = [];
  movingObjectIds.forEach((id, index) => {
    const body = bakedBody(project, id), own: SnapMove[] = [];
    const world = new Map(body.source.vertices.map(vertex => [vertex.id, new Vector3(...vertex.position).applyMatrix4(body.world)]));
    const pinned = pinnedPlanes(body.source, world, new Matrix3().getNormalMatrix(body.world), targets, tolerance);
    for (const [vertexId, from] of world) {
      const snap = snapVertex(from, targets, tolerance, pinned.get(vertexId));
      if (snap && from.distanceTo(snap.to) > 0) own.push({ objectId: id, vertexId, from: from.toArray(), to: snap.to.toArray(), kind: snap.kind });
    }
    const update = own.length ? updatedBody(body, own) : undefined;
    if (update) updates.push(update);
    moves.push(...own);
    if (index < movingObjectIds.length - 1) targets.push(buildTarget(update?.source ?? body.source, body.world, tolerance));
  });
  return { moves, updates };
}
function computeSnap(project: Project, args: FeatureSnapArgs): SnapPlan {
  if (args?.kind === 'picked') return pickedSnap(project, args);
  if (args?.kind === 'auto') return autoSnap(project, args);
  throw new Error('Snap mode must be picked or auto.');
}
function summary({ moves, updates }: SnapPlan): PreparedFeatureSnap {
  const counts: Record<SnapFeature, number> = { face: 0, edge: 0, vertex: 0 };
  moves.forEach(move => counts[move.kind]++);
  return { moves, counts, splitFaces: updates.reduce((sum, update) => sum + update.splitFaces, 0),
    maxDisplacement: moves.reduce((max, move) => Math.max(max, new Vector3(...move.from).distanceTo(new Vector3(...move.to))), 0) };
}

/** Never mutates the project; throws the same validation errors apply would. */
export function prepareFeatureSnap(project: Project, args: FeatureSnapArgs): PreparedFeatureSnap {
  const plan = computeSnap(project, args), prepared = summary(plan);
  plans.set(prepared, { project, updates: plan.updates });
  return prepared;
}
/** Draft mutator; use one EditorStore.execute for dependency validation and undo. */
export function applyFeatureSnap(project: Project, args: FeatureSnapArgs): PreparedFeatureSnap {
  const plan = computeSnap(project, args);
  if (plan.updates.length) {
    // Stage materialization too: a later body's failure must not isolate/bake an earlier body.
    const draft = cloneDocument(project);
    for (const update of plan.updates) commitEditableSource(draft, update.id, update.source);
    project.objectsById = draft.objectsById;
    project.geometrySourcesById = draft.geometrySourcesById;
  }
  return summary(plan);
}
/** Commits a plan prepared from the store's current snapshot as one undo step, without recomputing it. */
export function applyPreparedFeatureSnap(store: EditorStore, prepared: PreparedFeatureSnap): void {
  const plan = plans.get(prepared);
  if (!plan || store.getSnapshot().project !== plan.project) {
    throw new Error('The document changed; evaluate the snap again.');
  }
  if (plan.updates.length) store.execute('Snap coincident features', draft => {
    for (const update of plan.updates) commitEditableSource(draft, update.id, update.source);
  });
  plans.delete(prepared);
}

import { Vector3, type Matrix4 } from 'three';
import { runCadJob } from '../cad/jobs';
import { cadPlaneAxes } from '../cad/plane';
import { sketchArea, sketchContours, validateCadSketch } from '../cad/sketch';
import type { CadFeature, CadSketch, CadSketchContour, SketchPoint } from '../cad/types';
import { evaluateEditingSource } from '../geometry/editing';
import { objectById } from './helpers';
import { decomposePlacement, worldMatrix } from './transforms';
import type { Project, Vec3 } from './types';
import { imageSourceFingerprint } from './placedImages';

export interface FaceSketchSnapshot {
  sketch: CadSketch;
  representation: 'exact-cad' | 'polygonal-mesh';
  objectId: string;
  sourceId: string;
  sourceFingerprint: string;
  sourceWorldMatrix: number[];
  faceIds: string[];
  units: 'meters';
  frame: 'world';
}
function exactFacePlacement(matrix: Matrix4) {
  const placement = decomposePlacement(matrix, 'mesh');
  if (matrix.determinant() <= 0 || Math.max(...placement.scale) - Math.min(...placement.scale) > 1e-8 * Math.max(...placement.scale))
    throw new Error('Exact face sketches require a positive uniform world scale; nonuniform scale/shear can distort circles. Restore scale or edit native dimensions first.');
  return placement;
}
export function sketchToFaceSplit(project: Project, objectId: string, sourceId: string, faceId: string, sketch: CadSketch): Extract<CadFeature, { kind: 'face-split' }> {
  const object = objectById(project, objectId), source = project.geometrySourcesById[object.sourceId ?? ''];
  if (source?.type !== 'cad' || source.id !== sourceId) throw new Error('The sketch source changed. Select the current CAD face and reopen its sketch.');
  const face = source.display.faces.find(f => f.id === faceId), topology = source.topology?.faces.find(f => f.id === faceId);
  if (!face?.frame || topology?.surface !== 'PLANE') throw new Error('Choose a current verified planar CAD face.');
  validateCadSketch(sketch);
  if (sketch.holes?.length || sketch.segments.some(s => s.kind !== 'line') || sketch.segments.length < 3)
    throw new Error('Split Face currently accepts one closed straight-line contour, without sketch holes. Circular-arc splitting is unsupported; use Extrude/Revolve for analytic profiles.');
  const matrix = worldMatrix(project, objectId);
  exactFacePlacement(matrix);
  const inverse = matrix.invert(), origin = new Vector3(...face.frame.center);
  const normal = new Vector3(...face.frame.normal), axes = cadPlaneAxes(face.frame.normal);
  const profile = [sketch.start, ...sketch.segments.slice(0, -1).map(s => s.end)].map(([u, v]): SketchPoint => {
    const point = new Vector3(...sketch.plane.origin).addScaledVector(new Vector3(...sketch.plane.x), u)
      .addScaledVector(new Vector3(...sketch.plane.y), v).applyMatrix4(inverse).sub(origin);
    if (Math.abs(point.dot(normal)) > 1e-9) throw new Error('The sketch must lie on the selected source face. Curved/off-plane geometry is not projected.');
    return [point.dot(new Vector3(...axes.x)), point.dot(new Vector3(...axes.y))];
  });
  return { kind: 'face-split', selectedFaceIds: [faceId], profile, closed: true };
}
export async function captureFaceSketch(project: Project, objectId: string, faceIds: string[], signal?: AbortSignal): Promise<FaceSketchSnapshot> {
  const object = objectById(project, objectId), source = project.geometrySourcesById[object.sourceId ?? ''];
  if (object.kind !== 'mesh' || !source || object.skin) throw new Error('Select an unskinned physical body and planar face(s).');
  if (!faceIds.length || faceIds.length > 128 || new Set(faceIds).size !== faceIds.length) throw new Error('Select 1-128 distinct faces from one body.');
  const matrix = worldMatrix(project, object.id);
  let sketch: CadSketch;
  if (source.type === 'cad') {
    if (faceIds.length !== 1) throw new Error('Copy one planar CAD face at a time.');
    const placement = exactFacePlacement(matrix);
    const result = await runCadJob({ id: source.topologyId, brep: source.brep, inputTopology: source.topology,
      sketchFaceId: faceIds[0], tolerance: source.tolerance, angularTolerance: source.angularTolerance }, signal, { waitForIdle: true });
    if (!result.faceSketch) throw new Error('Native worker returned no face profile.');
    sketch = result.faceSketch;
    const scale = placement.scale[0];
    sketch.plane.origin = new Vector3(...sketch.plane.origin).applyMatrix4(matrix).toArray();
    sketch.plane.x = new Vector3(...sketch.plane.x).transformDirection(matrix).toArray();
    sketch.plane.y = new Vector3(...sketch.plane.y).transformDirection(matrix).toArray();
    for (const contour of sketchContours(sketch)) {
      contour.start = contour.start.map(n => n * scale) as SketchPoint;
      contour.segments = contour.segments.map(s => ({ ...s, end: s.end.map(n => n * scale) as SketchPoint,
        ...(s.kind === 'arc' ? { via: s.via.map(n => n * scale) as SketchPoint } : {}) }));
    }
  } else {
    const mesh = evaluateEditingSource(source.id, project.geometrySourcesById);
    const vertices = new Map(mesh.vertices.map(v => [v.id, new Vector3(...v.position).applyMatrix4(matrix)]));
    const faces = faceIds.map(id => {
      const face = mesh.faces.find(f => f.id === id);
      if (!face) throw new Error('Mesh face selection is stale. Select the face again.');
      return face;
    });
    const points = faces[0].vertexIds.map(id => vertices.get(id)!);
    const normal = new Vector3();
    for (let i = 0; i < points.length; i++) normal.add(new Vector3().crossVectors(points[i], points[(i + 1) % points.length]));
    if (normal.length() < 1e-14) throw new Error('The mesh region has no reliable plane.');
    normal.normalize();
    const origin = points[0], axes = cadPlaneAxes(normal.toArray()), projectPoint = (p: Vector3): SketchPoint => {
      const d = p.clone().sub(origin);
      if (Math.abs(d.dot(normal)) > 1e-8) throw new Error('Mesh faces must share a plane within 0.00001 mm; curved regions are not flattened.');
      return [d.dot(new Vector3(...axes.x)), d.dot(new Vector3(...axes.y))];
    };
    const edges = new Map<string, { a: string; b: string; count: number }>();
    for (const face of faces) for (let i = 0; i < face.vertexIds.length; i++) {
      const a = face.vertexIds[i], b = face.vertexIds[(i + 1) % face.vertexIds.length];
      projectPoint(vertices.get(a)!);
      const key = [a, b].sort().join('\0'), old = edges.get(key);
      if (old) { old.count++; if (old.count > 2) throw new Error('Mesh region boundary is nonmanifold.'); }
      else edges.set(key, { a, b, count: 1 });
    }
    const boundary = [...edges.values()].filter(e => e.count === 1), contours: CadSketchContour[] = [];
    if (boundary.length > 64) throw new Error('Selected mesh boundary exceeds 64 edges. Simplify or select a smaller planar region.');
    while (boundary.length) {
      const first = boundary.shift()!, ids = [first.a, first.b];
      while (ids.at(-1) !== ids[0]) {
        const matches = boundary.flatMap((e, i) => e.a === ids.at(-1) || e.b === ids.at(-1) ? [i] : []);
        if (matches.length !== 1) throw new Error('Mesh boundary is open or branches; select one connected planar region.');
        const edge = boundary.splice(matches[0], 1)[0]; ids.push(edge.a === ids.at(-1) ? edge.b : edge.a);
      }
      const start = projectPoint(vertices.get(ids[0])!);
      contours.push({ start, closed: true, segments: ids.slice(1).map((id, i) =>
        ({ id: `mesh-${contours.length}-${i}`, kind: 'line', end: projectPoint(vertices.get(id)!) })) });
    }
    if (!contours.length) throw new Error('The selected mesh region has no boundary.');
    contours.sort((a, b) => Math.abs(sketchArea(b)) - Math.abs(sketchArea(a)));
    sketch = { version: 1, plane: { origin: origin.toArray() as Vec3, ...axes }, ...contours[0],
      ...(contours.length > 1 ? { holes: contours.slice(1) } : {}) };
  }
  validateCadSketch(sketch);
  return { sketch, representation: source.type === 'cad' ? 'exact-cad' : 'polygonal-mesh',
    objectId, sourceId: source.id, sourceFingerprint: imageSourceFingerprint(project, source.id),
    sourceWorldMatrix: matrix.toArray(), faceIds: [...faceIds], units: 'meters', frame: 'world' };
}

import { Box3, Vector3 } from 'three';
import { runCadJob } from '../cad/jobs';
import type { BodyMeasurement } from '../cad/analysis';
import { evaluateEditingSource } from '../geometry/editing';
import { analyze } from '../topology/validation';
import { objectById } from './helpers';
import { worldMatrix } from './transforms';
import type { Project } from './types';

export async function measureBody(project: Project, objectId: string, signal?: AbortSignal): Promise<BodyMeasurement> {
  const object = objectById(project, objectId), matrix = worldMatrix(project, objectId);
  if (object.skin) throw new Error('Skinned/operating surface measurements are unavailable. Measure an unbound rest-geometry copy.');
  if (!object.sourceId) throw new Error('Select one body, not an assembly. Assembly union area/volume is not inferred.');
  if (signal?.aborted) throw new Error('CANCELLED: measurement cancelled.');
  const source = project.geometrySourcesById[object.sourceId];
  if (source.type === 'cad') {
    const result = await runCadJob({ id: source.topologyId, brep: source.brep, inputTopology: source.topology,
      tolerance: source.tolerance, angularTolerance: source.angularTolerance, analysisMatrix: matrix.elements }, signal, { waitForIdle: true });
    if (!result.analysis) throw new Error('Native worker did not return requested engineering analysis.');
    return result.analysis;
  }
  const mesh = evaluateEditingSource(source.id, project.geometrySourcesById), analysis = analyze(mesh);
  const vertices = new Map(mesh.vertices.map(v => [v.id, new Vector3(...v.position).applyMatrix4(matrix)]));
  const points = [...vertices.values()];
  if (!points.every(p => p.toArray().every(Number.isFinite)) || !(matrix.determinant() > 0))
    throw new Error('Measurement requires finite geometry and a positive invertible world transform.');
  const reference = points[0], box = new Box3().setFromPoints(points);
  let signedVolume = 0;
  const faces = mesh.faces.map((face, i) => {
    const p = face.vertexIds.map(id => vertices.get(id)!);
    let area = 0, normal = new Vector3();
    for (const [ia, ib, ic] of analysis.faces[i].triangles) {
      const [a, b, c] = [p[ia], p[ib], p[ic]];
      const cross = b.clone().sub(a).cross(c.clone().sub(a));
      area += cross.length() / 2; normal.add(cross);
      signedVolume += a.clone().sub(reference).dot(b.clone().sub(reference).cross(c.clone().sub(reference))) / 6;
    }
    return { id: face.id, area, normal: normal.normalize().toArray() };
  });
  const closed = [...analysis.uses.values()].every(uses => uses.length === 2 &&
    uses[0].from === uses[1].to && uses[0].to === uses[1].from);
  return { method: 'mesh-approximate', bounds: { min: box.min.toArray(), max: box.max.toArray() },
    area: faces.reduce((sum, face) => sum + face.area, 0), volume: closed ? Math.abs(signedVolume) : null,
    ...(!closed ? { volumeUnavailable: 'Open shell: enclosed volume is unavailable.' } : {}), faces,
    edges: mesh.edges.map(edge => {
      const a = vertices.get(edge.vertexIds[0])!, b = vertices.get(edge.vertexIds[1])!;
      return { id: edge.id, length: a.distanceTo(b), direction: b.clone().sub(a).normalize().toArray() };
    }) };
}

export function measuredAngle(a: number[] | undefined, b: number[] | undefined): number {
  if (!a || !b || a.length !== 3 || b.length !== 3 || ![...a, ...b].every(Number.isFinite) ||
      !Math.hypot(...a) || !Math.hypot(...b)) throw new Error('Angle is unavailable: choose two straight edges or two planar face normals.');
  return new Vector3(...a).angleTo(new Vector3(...b));
}

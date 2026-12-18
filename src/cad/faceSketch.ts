import * as cad from 'replicad';
import { Vector3 } from 'three';
import type { OpenCascadeInstance } from 'replicad-opencascadejs';
import type { CadSketch, CadSketchContour, CadTopology, SketchPoint } from './types';
import { cadPlaneAxes } from './plane';
import { validateCadSketch } from './sketch';
import { planarFaceNormal } from './faceGeometry';

type Own = <T extends { delete(): void }>(value: T) => T;
export function extractCadFaceSketch(oc: OpenCascadeInstance, shape: cad.Shape3D, topology: CadTopology | undefined, faceId: string, own: Own): CadSketch {
  const faces = shape.faces; faces.forEach(own);
  const index = topology?.faces.findIndex(f => f.id === faceId) ?? -1;
  if (index < 0 || !faces[index]) throw new Error('Sketch face is stale. Select the face again.');
  const face = faces[index];
  const normal = planarFaceNormal(oc, face);
  if (!normal) throw new Error('Sketch from face requires a planar face. Curved-face projection/unrolling is unsupported.');
  const properties = own(new oc.GProp_GProps());
  oc.BRepGProp.SurfaceProperties(face.wrapped, properties, false, false);
  const center = own(properties.CentreOfMass());
  const origin: [number, number, number] = [center.X() / 1000, center.Y() / 1000, center.Z() / 1000];
  const axes = cadPlaneAxes(normal);
  const project = (point: cad.Vector): SketchPoint => {
    const p = new Vector3(...point.toTuple()).multiplyScalar(.001).sub(new Vector3(...origin));
    if (Math.abs(p.dot(new Vector3(...normal).normalize())) > 1e-8) throw new Error('Native boundary is not planar within 0.00001 mm.');
    return [p.dot(new Vector3(...axes.x)), p.dot(new Vector3(...axes.y))];
  };
  const same = (a: SketchPoint, b: SketchPoint) => Math.hypot(a[0] - b[0], a[1] - b[1]) <= 1e-9;
  const contour = (wire: cad.Wire, label: string): CadSketchContour => {
    const edges = wire.edges; edges.forEach(own);
    if (!edges.length || edges.length > 64) throw new Error('Face boundary requires 1-64 supported native edges.');
    const samples = edges.map((edge, i) => {
      if (!['LINE', 'CIRCLE'].includes(edge.geomType))
        throw new Error(`Face boundary edge ${i + 1} uses unsupported ${edge.geomType}. Only exact lines/circular arcs can be copied; no polygon sampling was performed.`);
      return { edge, points: [0, .25, .5, .75, 1].map(t => project(own(edge.pointAt(t)))) };
    });
    const first = samples[0], start = first.points[0];
    const segments: CadSketchContour['segments'] = [];
    let cursor = start;
    while (samples.length) {
      const matches = samples.flatMap((sample, i) => same(cursor, sample.points[0]) || same(cursor, sample.points[4]) ? [i] : []);
      if (!segments.length) matches.splice(0, matches.length, 0);
      if (matches.length !== 1) throw new Error('Face boundary cannot be ordered unambiguously. No profile was copied.');
      const sample = samples.splice(matches[0], 1)[0];
      const points = same(cursor, sample.points[0]) ? sample.points : [...sample.points].reverse();
      const id = `${faceId}/${label}/${segments.length}`;
      if (sample.edge.geomType === 'LINE') segments.push({ id, kind: 'line', end: points[4] });
      else if (same(points[0], points[4])) {
        segments.push({ id, kind: 'arc', via: points[1], end: points[2] },
          { id: `${id}/half`, kind: 'arc', via: points[3], end: points[4] });
      } else segments.push({ id, kind: 'arc', via: points[2], end: points[4] });
      cursor = points[4];
    }
    if (!same(cursor, start)) throw new Error('Face boundary is not a closed contour.');
    segments[segments.length - 1].end = start;
    return { start, segments, closed: true };
  };
  const outer = own(own(face.clone()).outerWire()), inner = own(face.clone()).innerWires(); inner.forEach(own);
  const sketch: CadSketch = { version: 1, plane: { origin, ...axes }, ...contour(outer, 'outer'),
    ...(inner.length ? { holes: inner.map((wire, i) => contour(wire, `hole-${i}`)) } : {}) };
  validateCadSketch(sketch);
  return sketch;
}

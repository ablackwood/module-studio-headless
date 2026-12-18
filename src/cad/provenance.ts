import * as cad from 'replicad';
import type { OpenCascadeInstance, BRepBuilderAPI_MakeShape, TopoDS_Shape } from 'replicad-opencascadejs';
import type { CadPrimitive, CadTopology } from './types';
import { Vector3 } from 'three';
import { sketchContours, sketchPointOnSegment } from './sketch';
import { extrusionDirection } from './plane';

type Own = <T extends { delete(): void }>(object: T) => T;
const sorted = (values: string[]) => [...new Set(values)].sort();
// OCCT works in mm. This tolerance is independent of display tessellation.
const epsilon = 1e-6;
function extrusionBoundary(face: cad.Face, primitive: Extract<CadPrimitive, { kind: 'extrude' }>, own: Own): number[][] {
  const origin = new Vector3(...(primitive.sketch?.plane.origin ?? [0, 0, 0]));
  const x = new Vector3(...(primitive.sketch?.plane.x ?? [1, 0, 0])), y = new Vector3(...(primitive.sketch?.plane.y ?? [0, 1, 0])), n = x.clone().cross(y);
  const project = (point: number[]) => {
    const p = new Vector3(...point).multiplyScalar(.001).sub(origin);
    return [p.dot(x), p.dot(y), p.dot(n)];
  };
  if ((primitive.endScale ?? 1) !== 1) {
    const edges = face.edges; edges.forEach(own);
    return edges.flatMap(edge => {
      const points = [.17, .5, .83].map(t => project(own(edge.pointAt(t)).toTuple()));
      return points.every(p => Math.abs(p[2]) < 1e-8) ? points : [];
    });
  }
  const direction = new Vector3(...extrusionDirection(n.toArray(), primitive, x.toArray()));
  return [[.23, .31], [.61, .47], [.82, .73]].map(([u, v]) => {
    const [a, b, height] = project(own(face.pointOnSurface(u, v)).toTuple());
    return [a - height * direction.dot(x) / direction.dot(n), b - height * direction.dot(y) / direction.dot(n), 0];
  });
}
function extrusionSide(primitive: Extract<CadPrimitive, { kind: 'extrude' }>, face: cad.Face, own: Own): string {
  if (primitive.direction !== 'symmetric' || (primitive.endScale ?? 1) === 1) return '';
  const properties = own(cad.measureShapeSurfaceProperties(face)), center = new Vector3(...properties.centerOfMass).multiplyScalar(.001);
  const origin = new Vector3(...(primitive.sketch?.plane.origin ?? [0, 0, 0]));
  const normal = new Vector3(...(primitive.sketch?.plane.x ?? [1, 0, 0])).cross(new Vector3(...(primitive.sketch?.plane.y ?? [0, 1, 0])));
  return `/half/${Math.sign(center.sub(origin).dot(normal))}`;
}
export function primitiveOrigins(faces: cad.Face[], primitive: CadPrimitive | undefined, prefix: string, own: Own): string[][] {
  return faces.map(face => {
    if (!primitive) return [`${prefix}/unresolved`];
    if (primitive.kind === 'sphere' && face.geomType === 'SPHERE') return [`${prefix}/sphere/surface`];
    if (primitive.kind === 'torus' && face.geomType === 'TORUS') return [`${prefix}/torus/surface`];
    const normal = own(face.normalAt()).toTuple();
    if ((primitive.kind === 'extrude' || primitive.kind === 'revolve') && primitive.sketch) {
      const sketch = primitive.sketch, x = new Vector3(...sketch.plane.x), y = new Vector3(...sketch.plane.y), n = x.clone().cross(y);
      const samples = [[.23, .31], [.61, .47], [.82, .73]].map(([u, v]) => {
        const p = new Vector3(...own(face.pointOnSurface(u, v)).toTuple()).multiplyScalar(.001).sub(new Vector3(...sketch.plane.origin));
        return [p.dot(x), p.dot(y), p.dot(n)];
      });
      if (primitive.kind === 'extrude' && face.geomType === 'PLANE' && Math.abs(new Vector3(...normal).dot(n)) > 1 - 1e-8) {
        return [`${prefix}/extrude/cap/${Math.sign(new Vector3(...normal).dot(n))}`];
      }
      const boundary = primitive.kind === 'extrude' && (primitive.tiltAngle || (primitive.endScale ?? 1) !== 1) ? extrusionBoundary(face, primitive, own) : samples;
      const matches = sketchContours(sketch).flatMap(contour => contour.segments.flatMap((segment, i) => boundary.length && boundary.every(([u, v, w]) =>
        sketchPointOnSegment(contour, i, [primitive.kind === 'revolve' ? Math.hypot(u, w) : u, v], 1e-8)) ? [segment.id] : []));
      if (matches.length === 1) return [`${prefix}/${primitive.kind}/entity/${matches[0]}${primitive.kind === 'extrude' ? extrusionSide(primitive, face, own) : ''}`];
      if (primitive.kind === 'revolve' && primitive.angle < 360 && face.geomType === 'PLANE') {
        const a = primitive.angle * Math.PI / 180;
        if (samples.every(([u, , w]) => Math.abs(w) < 1e-8 && u >= -1e-8)) return [`${prefix}/revolve/sweep/start`];
        if (samples.every(([u, , w]) => Math.abs(u * Math.sin(a) + w * Math.cos(a)) < 1e-8 &&
          u * Math.cos(a) - w * Math.sin(a) >= -1e-8)) return [`${prefix}/revolve/sweep/end`];
      }
      return [`${prefix}/unresolved`];
    }
    if (primitive.kind === 'box' || primitive.kind === 'cylinder') {
      if (primitive.kind === 'cylinder' && face.geomType === 'CYLINDRE') return [`${prefix}/cylinder/wall`];
      const axis = normal.findIndex(n => Math.abs(Math.abs(n) - 1) < 1e-8);
      if (face.geomType === 'PLANE' && axis >= 0) return [`${prefix}/${primitive.kind}/plane/${axis}/${Math.sign(normal[axis])}`];
    }
    if (primitive.kind === 'extrude') {
      if (face.geomType === 'PLANE' && Math.abs(Math.abs(normal[2]) - 1) < 1e-8)
        return [`${prefix}/extrude/cap/${Math.sign(normal[2])}`];
      const samples = primitive.tiltAngle || (primitive.endScale ?? 1) !== 1 ?
        extrusionBoundary(face, primitive, own).map(([x, y, z]) => [x * 1000, y * 1000, z * 1000]) :
        [[.23, .31], [.61, .47], [.82, .73]].map(([u, v]) => own(face.pointOnSurface(u, v)).toTuple());
      const matches = primitive.profile!.flatMap(([x0, y0], i) => {
        const [x1, y1] = primitive.profile![(i + 1) % primitive.profile!.length];
        const dx = (x1 - x0) * 1000, dy = (y1 - y0) * 1000, length = Math.hypot(dx, dy);
        return length > epsilon && samples.length > 0 && samples.every(([x, y]) => {
          const px = x - x0 * 1000, py = y - y0 * 1000, along = (px * dx + py * dy) / length;
          return Math.abs(px * dy - py * dx) / length < epsilon && along >= -epsilon && along <= length + epsilon;
        }) ? [i] : [];
      });
      if (matches.length === 1) return [`${prefix}/extrude/segment/${matches[0]}${extrusionSide(primitive, face, own)}`];
    }
    if (primitive.kind === 'revolve') {
      const samples = [[.23, .31], [.61, .47], [.82, .73]].map(([u, v]) => own(face.pointOnSurface(u, v)).toTuple());
      const matches: number[] = [];
      primitive.profile!.forEach(([r0, z0], i) => {
        const [r1, z1] = primitive.profile![(i + 1) % primitive.profile!.length];
        const dr = (r1 - r0) * 1000, dz = (z1 - z0) * 1000, length = Math.hypot(dr, dz);
        if (length < epsilon) return;
        if (samples.every(([x, y, z]) => {
          const pr = Math.hypot(x, y) - r0 * 1000, pz = z - z0 * 1000, along = (pr * dr + pz * dz) / length;
          // Planar sector UV rectangles include points outside their trimmed disk.
          return Math.abs(pr * dz - pz * dr) / length < epsilon &&
            (Math.abs(dz) < epsilon || along >= -epsilon && along <= length + epsilon);
        })) matches.push(i);
      });
      if (matches.length === 1) return [`${prefix}/revolve/segment/${matches[0]}`];
      if (primitive.angle < 360 && face.geomType === 'PLANE') {
        const angle = primitive.angle * Math.PI / 180;
        if (samples.every(([x, y]) => Math.abs(y) < epsilon && x >= -epsilon)) return [`${prefix}/revolve/sweep/start`];
        if (samples.every(([x, y]) => Math.abs(x * Math.sin(angle) - y * Math.cos(angle)) < epsilon &&
          x * Math.cos(angle) + y * Math.sin(angle) >= -epsilon)) return [`${prefix}/revolve/sweep/end`];
      }
    }
    return [`${prefix}/unresolved`];
  });
}

export function historyOrigins(oc: OpenCascadeInstance, builder: BRepBuilderAPI_MakeShape, output: cad.Face[],
  inputs: { faces: cad.Face[]; origins: string[][] }[], prefix: string, own: Own): string[][] {
  const origins = output.map(() => [] as string[]);
  const collect = (source: TopoDS_Shape, labels: string[]) => {
    const unchanged = output.findIndex(face => face.wrapped.IsSame(source));
    if (unchanged >= 0) origins[unchanged].push(...labels);
    for (const list of [builder.Modified(source), builder.Generated(source)]) {
      own(list);
      // Work on a copy: RemoveFirst must never mutate the builder's own history.
      const copy = own(new oc.NCollection_List_TopoDS_Shape(list));
      while (!copy.IsEmpty()) {
        const raw = own(copy.First());
        const index = output.findIndex(face => face.wrapped.IsSame(raw));
        if (index >= 0) origins[index].push(...labels);
        copy.RemoveFirst();
      }
    }
  };
  inputs.forEach(input => input.faces.forEach((face, i) => collect(face.wrapped, input.origins[i])));
  return origins.map(labels => labels.length ? sorted(labels) : [`${prefix}/unresolved`]);
}

export function describeTopology(id: string, faces: cad.Face[], edges: cad.Edge[], origins: string[][], own: Own): CadTopology {
  const faceEdges = faces.map(face => { const values = face.edges; values.forEach(own); return values; });
  const edgeFaces = edges.map(edge => sorted(faceEdges.flatMap((values, i) => values.some(value => value.isSame(edge)) ? origins[i] : [])));
  const vertices = edges.map(edge => [...cad.iterTopo(edge.wrapped, 'vertex')].map(raw => own(new cad.Vertex(raw))));
  const vertexStar = (vertex: cad.Vertex) => sorted(edges.flatMap((_, i) =>
    vertices[i].some(other => vertex.isSame(other)) ? edgeFaces[i] : []));
  const topology: CadTopology = { version: 1, faces: faces.map((face, i) => ({ id: `${id}:face:${i}`, origins: origins[i], surface: face.geomType })),
    edges: edges.map((edge, i) => ({ version: 1, edgeId: `${id}:edge:${i}`, curve: edge.geomType,
      closed: vertices[i].length === 1, reliable: false, faces: edgeFaces[i],
      vertices: vertices[i].map(vertexStar).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))) })) };
  const originCounts = new Map<string, number>(), singletonOrigins = new Set<string>(), signatures = new Map<string, number>();
  for (const face of topology.faces) {
    for (const origin of face.origins) originCounts.set(origin, (originCounts.get(origin) ?? 0) + 1);
    if (face.origins.length === 1) singletonOrigins.add(face.origins[0]);
  }
  const signature = (edge: CadTopology['edges'][number]) => JSON.stringify([edge.curve, edge.closed, edge.faces, edge.vertices]);
  for (const edge of topology.edges) signatures.set(signature(edge), (signatures.get(signature(edge)) ?? 0) + 1);
  for (const edge of topology.edges) {
    edge.reliable = edge.faces.length === 2 && edge.faces.every(origin => !origin.includes('/unresolved') &&
      originCounts.get(origin) === 1 && singletonOrigins.has(origin)) &&
      !edge.vertices.some(vertex => vertex.some(origin => origin.includes('/unresolved'))) && signatures.get(signature(edge)) === 1;
  }
  return topology;
}

import * as cad from 'replicad';
import type { OpenCascadeInstance } from 'replicad-opencascadejs';
import type { DistanceWitness } from '../geometry/measurementDistance';
import type { Vec3 } from '../model/types';
import { measurementPlacement } from './analysis';
import { CAD_LIMITS } from './validation';

export type NativeMeasurementEntity = { kind: 'point'; point: Vec3 } |
  { kind: 'body' | 'edge' | 'face'; brep: string; matrix: number[]; index?: number };
export interface NativeMinimumRequest { a: NativeMeasurementEntity; b: NativeMeasurementEntity }

export function nativeMinimumDistance(oc: OpenCascadeInstance, request: NativeMinimumRequest,
  own: <T extends { delete(): void }>(item: T) => T): DistanceWitness {
  const entity = (input: NativeMeasurementEntity) => {
    if (input.kind === 'point') {
      if (input.point.length !== 3 || !input.point.every(Number.isFinite)) throw new Error('Measurement point must be finite.');
      return own(own(new oc.BRepBuilderAPI_MakeVertex(own(new oc.gp_Pnt(...input.point.map(n => n * 1000) as Vec3)))).Vertex());
    }
    if (!input.brep || input.brep.length > CAD_LIMITS.snapshotBytes) throw new Error('Measurement snapshot exceeds the native budget.');
    const { matrix } = measurementPlacement(input.matrix), m = matrix.elements;
    const shape = own(cad.deserializeShape(input.brep));
    let selected: cad.AnyShape = shape;
    if (input.kind !== 'body') {
      const elements = input.kind === 'face' ? shape.faces : shape.edges;
      elements.forEach(own);
      if (!Number.isInteger(input.index) || !elements[input.index!]) throw new Error('Measurement entity is unavailable in the native body.');
      selected = elements[input.index!];
    }
    const trsf = own(new oc.gp_Trsf());
    trsf.SetValues(m[0], m[4], m[8], m[12] * 1000, m[1], m[5], m[9], m[13] * 1000,
      m[2], m[6], m[10], m[14] * 1000);
    return own(own(new oc.BRepBuilderAPI_Transform(selected.wrapped, trsf, true, false)).Shape());
  };
  const solver = own(new oc.BRepExtrema_DistShapeShape());
  solver.LoadS1(entity(request.a)); solver.LoadS2(entity(request.b));
  if (!solver.Perform() || !solver.IsDone() || solver.NbSolution() < 1) throw new Error('Native minimum distance could not be calculated.');
  const tuple = (point: { X(): number; Y(): number; Z(): number }): Vec3 => [point.X() / 1000, point.Y() / 1000, point.Z() / 1000];
  const result = { distance: solver.Value() / 1000,
    a: tuple(own(solver.PointOnShape1(1))), b: tuple(own(solver.PointOnShape2(1))) };
  if (![result.distance, ...result.a, ...result.b].every(Number.isFinite) || result.distance < 0)
    throw new Error('Native minimum distance is not finite.');
  return result;
}

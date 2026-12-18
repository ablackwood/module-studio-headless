import type { OpenCascadeInstance } from 'replicad-opencascadejs';
import type { Edge, Face, Shape3D } from 'replicad';
import { Matrix4, Vector3 } from 'three';
import type { Vec3 } from '../model/types';

export interface BodyMeasurement {
  method: 'native-occt' | 'mesh-approximate';
  bounds: { min: Vec3; max: Vec3 };
  area: number;
  volume: number | null;
  volumeUnavailable?: string;
  faces: { id: string; area: number; normal?: Vec3 }[];
  edges: { id: string; length: number; radius?: number; angle?: number; direction?: Vec3 }[];
}

export function measurementPlacement(values: number[]): { matrix: Matrix4; scale: number } {
  if (!Array.isArray(values) || values.length !== 16 || !values.every(Number.isFinite) ||
      values[3] !== 0 || values[7] !== 0 || values[11] !== 0 || values[15] !== 1)
    throw new Error('Measurement requires a finite affine world transform.');
  const matrix = new Matrix4().fromArray(values);
  const axes = [0, 1, 2].map(i => new Vector3().setFromMatrixColumn(matrix, i));
  const scale = axes[0].length();
  if (!(scale > 0) || matrix.determinant() <= 0 ||
      axes.some(axis => Math.abs(axis.length() - scale) > scale * 1e-8) ||
      axes.some((axis, i) => axes.some((other, j) => i !== j && Math.abs(axis.dot(other)) > scale * scale * 1e-8)))
    throw new Error('Native measurement requires a rigid/uniformly scaled world frame. Bake a supported unequal body Scale through a native action first; distorted or sheared native measurements are unavailable.');
  return { matrix, scale };
}

export function analyzeNativeBody(oc: OpenCascadeInstance, shape: Shape3D, faces: Face[], edges: Edge[],
  namespace: string, values: number[], own: <T extends { delete(): void }>(item: T) => T): BodyMeasurement {
  const { matrix, scale } = measurementPlacement(values), m = matrix.elements;
  const trsf = own(new oc.gp_Trsf());
  trsf.SetValues(m[0], m[4], m[8], m[12] * 1000, m[1], m[5], m[9], m[13] * 1000,
    m[2], m[6], m[10], m[14] * 1000);
  const transformed = own(new oc.BRepBuilderAPI_Transform(shape.wrapped, trsf, true, false));
  const world = own(transformed.Shape()), box = own(new oc.Bnd_Box());
  oc.BRepBndLib.AddOptimal(world, box, false, false);
  const properties = own(new oc.GProp_GProps());
  oc.BRepGProp.VolumeProperties(world, properties, true, false, false);
  const volume = properties.Mass() / 1e9;
  const measuredFaces = faces.map((face, i) => {
    const props = own(new oc.GProp_GProps());
    oc.BRepGProp.SurfaceProperties(face.wrapped, props, false, false);
    const normal = face.geomType === 'PLANE'
      ? new Vector3(...own(face.normalAt()).toTuple()).transformDirection(matrix).toArray() : undefined;
    return { id: `${namespace}:face:${i}`, area: props.Mass() / 1e6 * scale ** 2, ...(normal ? { normal } : {}) };
  });
  const measuredEdges = edges.map((edge, i) => {
    const props = own(new oc.GProp_GProps());
    oc.BRepGProp.LinearProperties(edge.wrapped, props, false, false);
    const length = props.Mass() / 1000 * scale;
    const direction = edge.geomType === 'LINE'
      ? new Vector3(...own(edge.endPoint).toTuple()).sub(new Vector3(...own(edge.startPoint).toTuple()))
        .transformDirection(matrix).toArray() : undefined;
    let radius: number | undefined;
    if (edge.geomType === 'CIRCLE') {
      const adaptor = own(new oc.BRepAdaptor_Curve(edge.wrapped));
      radius = own(adaptor.Circle()).Radius() / 1000 * scale;
    }
    return { id: `${namespace}:edge:${i}`, length, ...(direction ? { direction } : {}),
      ...(radius !== undefined ? { radius, angle: length / radius } : {}) };
  });
  const result: BodyMeasurement = {
    method: 'native-occt',
    bounds: { min: [box.GetXMin(), box.GetYMin(), box.GetZMin()].map(n => n / 1000) as Vec3,
      max: [box.GetXMax(), box.GetYMax(), box.GetZMax()].map(n => n / 1000) as Vec3 },
    area: measuredFaces.reduce((sum, face) => sum + face.area, 0), volume,
    faces: measuredFaces, edges: measuredEdges,
  };
  if (![result.area, volume, ...result.bounds.min, ...result.bounds.max, ...measuredEdges.map(e => e.length)].every(Number.isFinite))
    throw new Error('Native analysis did not produce finite measurements.');
  return result;
}

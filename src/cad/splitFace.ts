import * as cad from 'replicad';
import type { OpenCascadeInstance, TopoDS_Shape } from 'replicad-opencascadejs';
import type { CadFeature, CadTopology } from './types';
import type { Vec3 } from '../model/types';
import { cadPlaneAxes } from './plane';
import { historyOrigins } from './provenance';
import { planarFaceNormal } from './faceGeometry';

type Own = <T extends { delete(): void }>(value: T) => T;
type Split = Extract<CadFeature, { kind: 'face-split' }>;
const rounded = (n: number) => Math.round(n * 1e12) / 1e12 || 0;

export function splitCadFace(oc: OpenCascadeInstance, input: cad.Shape3D, feature: Split,
  topology: CadTopology, id: string, prefix: string, own: Own) {
  const faces = input.faces; faces.forEach(own);
  const index = topology.faces.findIndex(f => f.id === feature.selectedFaceIds[0]);
  if (index < 0 || !faces[index]) throw new Error('Split Face selection is stale. Select a planar face again.');
  const face = faces[index];
  const normal = planarFaceNormal(oc, face);
  if (!normal) throw new Error('Split Face currently supports planar CAD faces only.');
  const properties = own(new oc.GProp_GProps());
  oc.BRepGProp.SurfaceProperties(face.wrapped, properties, false, false);
  const center = own(properties.CentreOfMass());
  const origin = [center.X(), center.Y(), center.Z()].map(n => rounded(n / 1000)) as Vec3;
  const unit = normal.map(rounded) as Vec3, axes = cadPlaneAxes(unit);
  const plane = own(new cad.Plane(origin.map(n => n * 1000) as Vec3, axes.x, unit));
  const sketcher = new cad.Sketcher(plane).movePointerTo(feature.profile[0].map(n => n * 1000) as [number, number]);
  feature.profile.slice(1).forEach(p => sketcher.lineTo(p.map(n => n * 1000) as [number, number]));
  const sketch = own(feature.closed ? sketcher.close() : sketcher.done());
  const wire = sketch.wire;
  const common = own(new oc.BRepAlgoAPI_Common(wire.wrapped, face.wrapped));
  common.Build();
  if (common.HasErrors()) throw new Error('Could not verify the split contour against the trimmed face.');
  const measure = (shape: TopoDS_Shape, kind: 'length' | 'area' | 'volume') => {
    const props = own(new oc.GProp_GProps());
    if (kind === 'length') oc.BRepGProp.LinearProperties(shape, props, false, false);
    else if (kind === 'area') oc.BRepGProp.SurfaceProperties(shape, props, false, false);
    else oc.BRepGProp.VolumeProperties(shape, props, true, false, false);
    return props.Mass();
  };
  const contourLength = measure(wire.wrapped, 'length');
  if (Math.abs(measure(own(common.Shape()), 'length') - contourLength) > Math.max(1e-6, contourLength * 1e-9))
    throw new Error('The entire split contour must lie on the selected trimmed face. Do not cross its outer boundary or a hole.');
  const args = own(new oc.NCollection_List_TopoDS_Shape()), tools = own(new oc.NCollection_List_TopoDS_Shape());
  args.Append(input.wrapped); tools.Append(wire.wrapped);
  const builder = own(new oc.BRepAlgoAPI_Splitter());
  builder.SetArguments(args); builder.SetTools(tools); builder.SetNonDestructive(true); builder.Build();
  if (builder.HasErrors()) throw new Error('The native kernel could not split this face. Revise the contour; your body is unchanged.');
  // Do not unify same-domain faces: that would erase the authored partition.
  const output = own(cad.cast(own(builder.Shape()))) as cad.Shape3D;
  const outputFaces = output.faces; outputFaces.forEach(own);
  const modified = own(new oc.NCollection_List_TopoDS_Shape(own(builder.Modified(face.wrapped))));
  const regions = new Set<number>();
  while (!modified.IsEmpty()) {
    const raw = own(modified.First());
    const i = outputFaces.findIndex(value => value.wrapped.IsSame(raw));
    if (i >= 0) regions.add(i);
    modified.RemoveFirst();
  }
  if (regions.size !== 2 || outputFaces.length !== faces.length + 1)
    throw new Error('Split Face must create exactly two regions on one face. Use an interior closed contour or a straight boundary-to-boundary line; dangling, touching or coincident cuts are unsupported.');
  const origins = historyOrigins(oc, builder, outputFaces, [{ faces, origins: topology.faces.map(f => f.origins) }], prefix, own);
  for (let i = 0; i < faces.length; i++) if (i !== index) {
    const unchanged = outputFaces.filter((_, j) => JSON.stringify(origins[j]) === JSON.stringify(topology.faces[i].origins));
    if (unchanged.length !== 1) throw new Error('The cut changes another face ambiguously. Keep the contour on one planar face.');
  }
  let inside: cad.Face | undefined;
  if (feature.closed) inside = own(sketch.face());
  const roles = new Set<string>();
  for (const i of regions) {
    let role: string;
    if (inside) {
      const overlap = own(new oc.BRepAlgoAPI_Common(outputFaces[i].wrapped, inside.wrapped)); overlap.Build();
      if (overlap.HasErrors()) throw new Error('Could not verify closed split region identity.');
      const area = measure(outputFaces[i].wrapped, 'area'), covered = measure(own(overlap.Shape()), 'area');
      if (Math.abs(area - covered) <= Math.max(1e-8, area * 1e-9)) role = 'inside';
      else if (Math.abs(covered) <= Math.max(1e-8, area * 1e-9)) role = 'outside';
      else throw new Error('Split region crosses the contour ambiguously. Simplify the outline.');
    } else {
      const props = own(new oc.GProp_GProps());
      oc.BRepGProp.SurfaceProperties(outputFaces[i].wrapped, props, false, false);
      const point = own(props.CentreOfMass()), relative = [point.X() / 1000, point.Y() / 1000, point.Z() / 1000].map((n, k) => n - origin[k]);
      const u = relative.reduce((sum, n, k) => sum + n * axes.x[k], 0);
      const v = relative.reduce((sum, n, k) => sum + n * axes.y[k], 0);
      const [a, b] = feature.profile, side = (b[0] - a[0]) * (v - a[1]) - (b[1] - a[1]) * (u - a[0]);
      if (Math.abs(side) <= 1e-14) throw new Error('Split region has an ambiguous side. Move the cut away from a degenerate sliver.');
      role = side > 0 ? 'left' : 'right';
    }
    if (roles.has(role)) throw new Error('Split region identity is ambiguous. Revise the contour.');
    roles.add(role); origins[i] = [`${prefix}/face-split/${role}`];
  }
  const originalVolume = measure(input.wrapped, 'volume'), volume = measure(output.wrapped, 'volume');
  const originalArea = measure(input.wrapped, 'area'), area = measure(output.wrapped, 'area');
  if (Math.abs(volume - originalVolume) > Math.max(1e-6, Math.abs(originalVolume) * 1e-9) ||
    Math.abs(area - originalArea) > Math.max(1e-6, originalArea * 1e-9))
    throw new Error('Split verification changed body volume or surface area. No geometry was committed.');
  return { shape: output, origins, faceSplits: { [feature.selectedFaceIds[0]]: [...regions].map(i => `${id}:face:${i}`) } };
}

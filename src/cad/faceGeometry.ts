import type { Face } from 'replicad';
import type { OpenCascadeInstance } from 'replicad-opencascadejs';
import type { Vec3 } from '../model/types';
import { Vector3 } from 'three';

export function planarFaceNormal(oc: OpenCascadeInstance, face: Face): Vec3 | undefined {
  const type = face.geomType;
  if (type !== 'PLANE' && type !== 'BSPLINE_SURFACE') return undefined;
  const normal = face.normalAt(), point = face.pointOnSurface(.5, .5);
  try {
    const n = normal.toTuple(), p = point.toTuple(), length = Math.hypot(...n);
    if (!Number.isFinite(length) || length < 1e-12) throw new Error('The face has no reliable native normal.');
    const unit = n.map(value => value / length) as Vec3;
    if (type === 'PLANE') return unit;
    const adaptor = new oc.BRepAdaptor_Surface(face.wrapped, true);
    try {
      const surface = adaptor.BSpline();
      try {
        // Coplanar native control poles prove planarity; tessellated samples do not.
        for (let u = 1; u <= surface.NbUPoles(); u++) for (let v = 1; v <= surface.NbVPoles(); v++) {
          const pole = surface.Pole(u, v);
          try {
            if (Math.abs((pole.X() - p[0]) * unit[0] + (pole.Y() - p[1]) * unit[1] + (pole.Z() - p[2]) * unit[2]) > 1e-7)
              return undefined;
          } finally { pole.delete(); }
        }

        return unit;
      } finally { surface.delete(); }
    } finally { adaptor.delete(); }
  } finally { normal.delete(); point.delete(); }
}

export function validateFaceOffset(oc: OpenCascadeInstance, face: Face, distance: number): void {
  const type = face.geomType;
  if (!['CYLINDRE', 'SPHERE', 'TORUS'].includes(type)) return;
  const owned: { delete(): void }[] = [];
  const own = <T extends { delete(): void }>(value: T): T => { owned.push(value); return value; };
  try {
    const adaptor = own(new oc.BRepAdaptor_Surface(face.wrapped, true)), point = own(face.pointOnSurface(.5, .5));
    const p = new Vector3(...point.toTuple()), normal = new Vector3(...own(face.normalAt(point)).toTuple());
    let radius: number, majorRadius: number | undefined, radial: Vector3;
    if (type === 'CYLINDRE') {
      const cylinder = own(adaptor.Cylinder()), origin = own(cylinder.Location()), axis = own(cylinder.Axis()), direction = own(axis.Direction());
      const a = new Vector3(direction.X(), direction.Y(), direction.Z());
      radial = p.sub(new Vector3(origin.X(), origin.Y(), origin.Z()));
      radial.addScaledVector(a, -radial.dot(a)); radius = cylinder.Radius();
    } else if (type === 'SPHERE') {
      const sphere = own(adaptor.Sphere()), origin = own(sphere.Location());
      radial = p.sub(new Vector3(origin.X(), origin.Y(), origin.Z())); radius = sphere.Radius();
    } else {
      // gp_Torus is not bound; exact native isocircles expose both torus radii.
      const surface = own(oc.BRep_Tool.Surface(face.wrapped)), bounds = face.UVBounds;
      const meridian = own(surface.UIso((bounds.uMin + bounds.uMax) / 2)), outer = own(surface.VIso(0));
      const minorCurve = own(new oc.BRepAdaptor_Curve(own(own(new oc.BRepBuilderAPI_MakeEdge(meridian)).Edge())));
      const majorCurve = own(new oc.BRepAdaptor_Curve(own(own(new oc.BRepBuilderAPI_MakeEdge(outer)).Edge())));
      const minor = own(minorCurve.Circle()), center = own(minor.Location()), outerCircle = own(majorCurve.Circle());
      radius = minor.Radius(); majorRadius = outerCircle.Radius() - radius;
      radial = p.sub(new Vector3(center.X(), center.Y(), center.Z()));
    }
    const nextRadius = radius + distance * Math.sign(radial.dot(normal));
    if (nextRadius <= 1e-7 || majorRadius !== undefined && nextRadius >= majorRadius - 1e-7)
      throw new Error('Offset reaches a curvature limit and would collapse or self-intersect. Reduce the distance; the solid is unchanged.');
  } finally { owned.reverse().forEach(value => value.delete()); }
}

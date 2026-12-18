import type * as cad from 'replicad';
import type { OpenCascadeInstance } from 'replicad-opencascadejs';

type Own = <T extends { delete(): void }>(object: T) => T;
const dot = (a: number[], b: number[]) => a.reduce((sum, v, i) => sum + v * b[i], 0) / (Math.hypot(...a) * Math.hypot(...b));
/** Distance along each supporting face from the original edge to the fillet's
 * tangent line, for straight normal-section generators only. */
export function filletChamferSetback(oc: OpenCascadeInstance, edge: cad.Edge, adjacent: cad.Face[], radius: number, own: Own) {
  const supportedLine = edge.geomType === 'LINE' && adjacent.length === 2 && adjacent.every(f => f.geomType === 'PLANE');
  const supportedCircle = edge.geomType === 'CIRCLE' && adjacent.length === 2 &&
    adjacent.every(f => ['PLANE', 'CYLINDRE', 'CONE'].includes(f.geomType));
  if (!supportedLine && !supportedCircle) throw new Error('Fillet → chamfer requires two planes at a straight edge, or concentric planar/cylindrical/conical circular boundaries. Spherical, toroidal, spline and variable-curvature tangencies are unsupported; use Native/Medium/High.');
  if (supportedCircle) {
    const circle = own(own(new oc.BRepAdaptor_Curve(edge.wrapped)).Circle());
    const axis = own(circle.Axis()), direction = own(axis.Direction()), location = own(axis.Location());
    const normal = [direction.X(), direction.Y(), direction.Z()];
    for (const face of adjacent) {
      if (face.geomType === 'PLANE') {
        if (Math.abs(dot(own(face.normalAt()).toTuple(), normal)) < 1 - 1e-9)
          throw new Error('Circular fillet tangency is not an axis-normal planar section.');
      } else {
        if (face.geomType === 'CONE') throw new Error('Fillet → chamfer on conical supports is unsupported: the pinned OCCT binding leaves gp_Cone unbound, so its axis cannot be verified. Use Native/Medium/High.');
        const adaptor = own(new oc.BRepAdaptor_Surface(face.wrapped, true));
        const surface = own(adaptor.Cylinder());
        const surfaceAxis = own(surface.Axis()), d = own(surfaceAxis.Direction()), p = own(surfaceAxis.Location());
        const delta = [p.X() - location.X(), p.Y() - location.Y(), p.Z() - location.Z()];
        const along = delta.reduce((sum, v, i) => sum + v * normal[i], 0);
        if (Math.abs(dot([d.X(), d.Y(), d.Z()], normal)) < 1 - 1e-9 ||
          Math.hypot(...delta.map((v, i) => v - along * normal[i])) > 1e-6)
          throw new Error('Circular fillet supports are not concentric; their tangent distances need a separate analytic solve.');
      }
    }
  }
  const turns = [.19, .47, .81].map(t => {
    const point = own(edge.pointAt(t)).toTuple();
    const [a, b] = adjacent.map(face => own(face.normalAt(point)).toTuple());
    return Math.acos(Math.max(-1, Math.min(1, dot(a, b))));
  });
  if (turns.some(turn => Math.abs(turn - turns[0]) > 1e-8))
    throw new Error('Fillet → chamfer has a variable dihedral; no constant tangency setback is justified.');
  const setback = radius * Math.tan(turns[0] / 2);
  if (!Number.isFinite(setback) || setback <= 1e-8 || turns[0] >= Math.PI - 1e-6)
    throw new Error('This edge has no finite, reliable equal tangency setback for fillet → chamfer.');
  return setback;
}

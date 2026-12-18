import { z } from 'zod';
import { cadSketchInput, sketchContourInput } from './cadSchema';
import type { CadSketch } from '../cad/types';
import { circleContour, dimensionSketchArc, dimensionSketchCircle, dimensionSketchLine, rectangleContour, sketchCorner, trimExtendSketchLine, validateSketchEdit } from '../cad/sketchTools';
import { newId } from '../model/helpers';

export const faceSketchInput = z.object({
  objectId: z.string().min(1), faceIds: z.array(z.string().min(1)).min(1).max(128),
  requestId: z.string().min(1).max(200).optional(),
}).strict();
export const sketchSplitInput = z.object({
  objectId: z.string().min(1), sourceId: z.string().min(1), faceId: z.string().min(1), sketch: cadSketchInput,
}).strict().describe('Convert a closed straight-line world-plane sketch to a current planar CAD face-split recipe in source-local face meters. Read-only; stale source, arcs, holes and off-plane input reject. Commit with apply_brep_feature.');
const point = z.tuple([z.number().min(-10).max(10), z.number().min(-10).max(10)]);
const size = z.number().positive().max(10), index = z.number().int().min(0).max(63);
const draftContour = sketchContourInput.extend({ closed: z.boolean(), segments: z.array(sketchContourInput.shape.segments.element).max(64) }).strict();
export const sketchToolInput = z.object({
  sketch: cadSketchInput.extend({ closed: z.boolean(), segments: draftContour.shape.segments, holes: z.array(draftContour).max(16).optional() }).strict(),
  contour: z.number().int().min(-1).max(15).optional().describe('-1 outer (default); zero-based hole index.'),
  edit: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('rectangle'), from: point, to: point }).strict(),
    z.object({ kind: z.literal('circle'), center: point, radius: size }).strict(),
    z.object({ kind: z.literal('line-dimension'), entity: index, length: size, angle: z.number().finite() }).strict(),
    z.object({ kind: z.literal('arc-radius'), entity: index, radius: size }).strict(),
    z.object({ kind: z.literal('circle-radius'), radius: size }).strict(),
    z.object({ kind: z.enum(['fillet', 'chamfer']), entity: index, size }).strict(),
    z.object({ kind: z.enum(['trim', 'extend']), reference: cadSketchInput, entity: index }).strict(),
  ]),
}).strict().describe('Read-only exact draft calculation, not a scene mutation or persisted constraint. Distances meters, angle degrees. Returns edited sketch; use apply/edit_brep_feature to commit. Trim/extend affects the last open line against a selected reference entity.');
export function editSketchProfile(value: unknown): CadSketch {
  const input = sketchToolInput.parse(value), sketch: CadSketch = structuredClone(input.sketch);
  const index = input.contour ?? -1, contour = index < 0 ? sketch : sketch.holes?.[index];
  if (!contour) throw new Error('Unknown sketch contour.');
  const x = sketch.plane.x, y = sketch.plane.y;
  if (Math.abs(Math.hypot(...x) - 1) > 1e-7 || Math.abs(Math.hypot(...y) - 1) > 1e-7 ||
    Math.abs(x.reduce((sum, n, i) => sum + n * y[i], 0)) > 1e-7) throw new Error('Sketch plane axes must be orthonormal.');
  const edit = input.edit;
  let result: typeof contour;
  switch (edit.kind) {
    case 'rectangle': result = rectangleContour(edit.from, edit.to, newId()); break;
    case 'circle': result = circleContour(edit.center, edit.radius, newId()); break;
    case 'line-dimension': result = dimensionSketchLine(contour, edit.entity, edit.length, edit.angle); break;
    case 'arc-radius': result = dimensionSketchArc(contour, edit.entity, edit.radius); break;
    case 'circle-radius': result = dimensionSketchCircle(contour, edit.radius); break;
    case 'fillet': case 'chamfer': result = sketchCorner(contour, edit.entity, edit.kind, edit.size, newId()); break;
    case 'trim': case 'extend':
      if (['origin', 'x', 'y'].some(key => {
        const axis = key as keyof CadSketch['plane'];
        return edit.reference.plane[axis].some((n, i) => Math.abs(n - sketch.plane[axis][i]) > 1e-12);
      })) throw new Error('Trim/extend reference must use the same plane origin and axes as the draft.');
      result = trimExtendSketchLine(contour, edit.reference, edit.entity, edit.kind); break;
  }
  if (index < 0) Object.assign(sketch, result);
  else sketch.holes![index] = result;
  return validateSketchEdit(sketch);
}

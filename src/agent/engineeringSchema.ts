import { z } from 'zod';
import { cadSketchInput, sketchContourInput } from './cadSchema';
import { engineeringDimensionInput, engineeringInput, sketchPointReferenceInput } from '../engineering/schema';

const point = z.tuple([z.number().min(-10).max(10), z.number().min(-10).max(10)]);
const contour = sketchContourInput.extend({ closed: z.boolean(), segments: z.array(sketchContourInput.shape.segments.element).max(64) });
export const openSketchInput = cadSketchInput.extend({ closed: z.boolean(), segments: contour.shape.segments, holes: z.array(contour).max(16).optional() });
export const evaluateEngineeringInput = z.object({ text: z.string().min(1).max(512), dimension: engineeringDimensionInput }).strict();
export const editEngineeringInput = z.object({ definition: engineeringInput }).strict();
export const measureBodyInput = z.object({ objectId: z.string().min(1).max(200), requestId: z.string().min(1).max(128).optional() }).strict();
export const solveSketchInput = z.object({
  sketch: openSketchInput, requireFullyConstrained: z.boolean().optional(), drag: z.object({ point: sketchPointReferenceInput, position: point }).strict().optional(),
  requestId: z.string().min(1).max(128).optional(),
}).strict();

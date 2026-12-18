import { z } from 'zod';
import { cadSketchInput } from './cadSchema';

const point = z.tuple([z.number().min(-10).max(10), z.number().min(-10).max(10)]);
export const sketchGeometryInput = z.union([
  z.object({ kind: z.literal('exact-cad'), sketch: cadSketchInput }).strict(),
  z.object({ kind: z.literal('legacy-profile'), plane: z.enum(['XY', 'radial-Z']), profile: z.array(point).min(3).max(64) }).strict(),
  z.object({ kind: z.literal('normalized-mesh'), profile: z.array(point).min(3).max(64),
    dimensions: z.tuple([z.number().min(.00001).max(10), z.number().min(.00001).max(10), z.number().min(.00001).max(10)]) }).strict(),
]);
export const finishSketchInput = z.object({
  geometry: sketchGeometryInput, name: z.string().min(1).max(200), ownerId: z.string().min(1).max(128).nullable().optional(),
}).strict();
export const editSavedSketchInput = z.object({
  sketchId: z.string().min(1).max(128), geometry: sketchGeometryInput, name: z.string().min(1).max(200),
}).strict();

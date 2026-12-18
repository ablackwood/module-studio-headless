import { z } from 'zod';

const id = z.string().min(1).max(200).refine(value => !['__proto__', 'constructor', 'prototype'].includes(value), 'Unsafe image identity.');
const coordinate = z.number().finite().min(-1000).max(1000);
const vector = z.tuple([coordinate, coordinate, coordinate]);
const uv = z.tuple([z.number().min(0).max(1), z.number().min(0).max(1)]);
export const imagePlaneInput = z.object({ origin: vector, x: vector, y: vector }).strict().superRefine((plane, context) => {
  if (Math.abs(Math.hypot(...plane.x) - 1) > 1e-7 || Math.abs(Math.hypot(...plane.y) - 1) > 1e-7 ||
      Math.abs(plane.x.reduce((sum, value, i) => sum + value * plane.y[i], 0)) > 1e-7)
    context.addIssue({ code: 'custom', message: 'Image plane axes must be orthonormal.' });
});
export const imageFaceReferenceInput = z.object({
  objectId: id, sourceId: id, sourceFingerprint: z.string().min(1).max(100),
  faceIds: z.array(id).min(1).max(128).refine(ids => new Set(ids).size === ids.length, 'Face identities must be unique.'),
  relativeMatrix: z.array(z.number().finite()).length(16),
}).strict();
export const imagePlacementInput = z.object({
  ownerId: id.nullable(), plane: imagePlaneInput,
  size: z.tuple([z.number().min(.000001).max(1000), z.number().min(.000001).max(1000)]),
  normalOffset: z.number().min(-1000).max(1000), faceReference: imageFaceReferenceInput.optional(),
}).strict();
export const imageLabelInput = z.object({
  version: z.literal(1), kind: z.enum(['decal', 'text-label']), text: z.string().min(1).max(120).optional(),
  placement: imagePlacementInput,
}).strict();
export const canvasCalibrationInput = z.object({ a: uv, b: uv, distance: z.number().positive().max(1000) }).strict();
export const referenceCanvasInput = z.object({
  version: z.literal(1), id, name: z.string().trim().min(1).max(100), assetId: id,
  placement: imagePlacementInput, opacity: z.number().min(0).max(1), visible: z.boolean(),
  calibration: canvasCalibrationInput.optional(),
}).strict();
export type ImagePlacement = z.infer<typeof imagePlacementInput>;
export type ImageLabel = z.infer<typeof imageLabelInput>;
export type ReferenceCanvas = z.infer<typeof referenceCanvasInput>;

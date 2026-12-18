import { z } from 'zod';

const id = z.string().min(1).max(200);
const vector = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]);
const space = z.enum(['world', 'local']);
export const moveAnchorInput = z.union([
  z.object({ objectId: id, kind: z.enum(['origin', 'attachment-origin']) }).strict(),
  z.object({ objectId: id, kind: z.literal('connection-point'), elementId: id }).strict(),
  z.object({ objectId: id, sourceId: id, elementId: id, kind: z.enum([
    'mesh-vertex', 'mesh-edge-midpoint', 'mesh-face-center',
    'cad-edge-start', 'cad-edge-end', 'cad-edge-midpoint', 'cad-circle-center', 'cad-face-center',
  ]) }).strict(),
]);
const direction = z.union([
  z.object({ kind: z.literal('vector'), vector, space }).strict(),
  z.object({ kind: z.literal('two-points'), from: moveAnchorInput, to: moveAnchorInput }).strict(),
  z.object({ kind: z.enum(['edge', 'face-normal']), anchor: moveAnchorInput }).strict(),
]);
export const precisionMoveInput = z.object({
  objectIds: z.array(id).min(1).max(128),
  move: z.union([
    z.object({ kind: z.literal('offset'), offset: vector, space }).strict(),
    z.object({ kind: z.literal('distance'), distance: z.number().finite(), direction }).strict(),
    z.object({ kind: z.literal('point-to-point'), source: moveAnchorInput, target: moveAnchorInput }).strict(),
    z.object({ kind: z.enum(['align-edge', 'align-face']), source: moveAnchorInput, target: moveAnchorInput, pivot: vector,
      points: z.object({ source: moveAnchorInput, target: moveAnchorInput }).strict().optional() }).strict(),
  ]),
}).strict();
export const moveInspectionInput = z.object({
  objectId: id, offset: z.number().int().nonnegative().optional(), limit: z.number().int().min(1).max(128).optional(),
}).strict();

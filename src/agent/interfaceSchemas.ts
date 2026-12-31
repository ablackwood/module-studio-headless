import { z } from 'zod';
import type { JSONSchema } from './schema';
import { cadSketchInput } from './cadSchema';

export const revisionInput = z.number().int().nonnegative();
export const cadDetailInput = z.object({
  tolerance: z.number().min(.000001).max(.001).describe('Chord tolerance in meters.'),
  angularTolerance: z.number().min(.01).max(1).describe('Radians; independent of UI degree fields.'),
}).strict();
export const cadQualityInput = z.object({
  preset: z.enum(['native', 'ultraLow', 'low', 'medium', 'high', 'veryHigh']),
  facets: z.number().int().min(3).max(512).optional().describe('Full-circle target, not a guaranteed triangle count. Native rejects this field.'),
  chordError: z.number().min(.000001).max(.1).optional().describe('Meters; Native rejects this field.'),
}).strict();
export const exportOptionsInput = z.object({
  compression: z.enum(['none', 'meshopt']).optional().describe('Meshopt requires a compatible decoder.'),
  profile: z.enum(['preview', 'mobile', 'game', 'high', 'manufacturing']).optional(),
  optimizeMeshes: z.boolean().optional(), cadDetail: cadDetailInput.optional(),
  cadQuality: cadQualityInput.optional(), bodyQuality: z.record(z.string().min(1).max(200), cadQualityInput).optional(),
}).strict();
export const discoveryInput = z.object({
  scope: z.enum(['all', 'cad', 'mesh', 'material', 'rig', 'scene']).optional(),
  operation: z.string().min(1).max(100).optional().describe('Case-insensitive operation-name substring.'),
  includeSchemas: z.boolean().optional().describe('Default false: compact descriptions. True returns exact input/return JSON schemas.'),
}).strict();
export const cadInspectionInput = z.object({
  objectId: z.string().min(1),
  repairToken: z.string().min(1).optional().describe('Inspect private staged upstream selectors after repair-required; never current-body indices.'),
  history: z.enum(['summary', 'detailed', 'none']).optional(),
  offset: z.number().int().nonnegative().optional(),
  limit: z.number().int().min(1).max(128).optional(),
  historyOffset: z.number().int().nonnegative().optional(),
  historyLimit: z.number().int().min(1).max(16).optional(),
}).strict();
export const featureChangesInput = z.object({
  dimensions: z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]).optional(),
  radius: z.number().finite().optional(), height: z.number().finite().optional(), depth: z.number().finite().optional(),
  profile: z.array(z.tuple([z.number().finite(), z.number().finite()])).min(2).max(64).optional(),
  sketch: cadSketchInput.optional(),
  closed: z.boolean().optional(),
  angle: z.number().finite().optional(), direction: z.enum(['positive', 'negative', 'symmetric']).optional(),
  distance: z.number().finite().optional(), selectedFaceIds: z.array(z.string().min(1)).length(1).optional(),
  edgeIds: z.array(z.string().min(1)).min(1).max(128).optional(),
  scale: z.union([z.number().finite(), z.tuple([z.number().finite(), z.number().finite(), z.number().finite()])]).optional(),
  operation: z.enum(['union', 'subtract', 'intersect']).optional(),
  position: z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]).optional(),
  rotation: z.tuple([z.number().finite(), z.number().finite(), z.number().finite(), z.number().finite()]).optional(),
  toolScale: z.number().finite().optional(),
}).strict().describe('Merge into the retained recipe, preserving saved tool BREP. Kind cannot change; fields unsupported by that kind reject.');
export type CapabilityFilter = z.infer<typeof discoveryInput>;
export type CadInspectionOptions = Omit<z.infer<typeof cadInspectionInput>, 'objectId'>;
export type CadFeatureChanges = z.infer<typeof featureChangesInput>;
export const jsonSchema = (schema: z.ZodType): JSONSchema => z.toJSONSchema(schema) as JSONSchema;

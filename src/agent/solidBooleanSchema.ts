import { z } from 'zod';
import { jsonSchema } from './interfaceSchemas';
const id = z.string().min(1);
export const affineInput = z.array(z.number().finite()).length(16).describe('THREE column-major matrix elements; translations in meters. CAD reference transformM instead uses row-major.');
export const solidPrimitiveInput = z.object({
  primitive: z.enum(['box', 'roundedBox', 'cylinder', 'profile']),
  dimensions: z.tuple([z.number().positive(), z.number().positive(), z.number().positive()]),
  radius: z.number().nonnegative().optional(), segments: z.number().int().min(3).max(64).optional(),
  cornerSegments: z.number().int().min(1).max(4).optional(),
  profile: z.array(z.tuple([z.number().finite(), z.number().finite()])).min(3).max(256).optional(),
}).strict();
export const solidOptionsInput = z.object({
  operation: z.enum(['union', 'subtract', 'intersect']), keepTools: z.boolean().optional(),
  output: z.enum(['modify', 'new']).optional(), resultName: z.string().max(10000).optional(),
  generatedMaterialId: id.optional(), metersPerTile: z.number().positive().optional(),
  primitiveTool: solidPrimitiveInput.extend({ matrix: affineInput }).optional(),
}).strict();
export const solidChangesInput = z.object({
  operation: z.enum(['union', 'subtract', 'intersect']).optional(), toolObjectIds: z.array(id).min(1).max(16).optional(),
  generatedMaterialId: z.string().optional(), metersPerTile: z.number().positive().optional(),
  tools: z.array(z.object({ matrix: affineInput.optional(), primitive: solidPrimitiveInput.optional() }).strict()).min(1).max(16).optional(),
}).strict();
export const affineSchema = jsonSchema(affineInput);
export const solidPrimitiveSchema = jsonSchema(solidPrimitiveInput);
export const solidOptionsSchema = jsonSchema(solidOptionsInput);
export const solidChangesSchema = jsonSchema(solidChangesInput);
export const applySolidSchema = jsonSchema(z.object({
  targetObjectId: id, toolObjectIds: z.array(id).max(16), options: solidOptionsInput,
}).strict());
export const editSolidSchema = jsonSchema(z.object({
  resultObjectId: id, operationId: id, changes: solidChangesInput,
}).strict());

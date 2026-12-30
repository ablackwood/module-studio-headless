import { z } from 'zod';
import { expressionLimits, validParameterName } from './expression';
import { featureProperties } from './types';

const id = z.string().min(1).max(128).refine(value => !['__proto__', 'constructor', 'prototype'].includes(value), 'Unsafe entity ID.');
export const engineeringDimensionInput = z.enum(['scalar', 'length', 'angle', 'area', 'volume']);
export const engineeringExpressionInput = z.object({
  text: z.string().min(1).max(expressionLimits.characters), dimension: engineeringDimensionInput,
  value: z.number().finite(), references: z.array(z.object({ name: z.string().refine(validParameterName), id }).strict()).max(expressionLimits.parameters),
}).strict();
export const engineeringParameterInput = z.object({
  local:z.strictObject({version:z.literal(1),name:z.string().refine(validParameterName),role:z.enum(["input","derived"])}).optional(),
  version: z.literal(1), id, name: z.string().refine(validParameterName, 'Use a unique identifier, not a unit/reserved word.'),
  ownerId: id.nullable(), expression: engineeringExpressionInput,
}).strict();
export const featureBindingInput = z.object({
  plate:z.strictObject({version:z.literal(1),key:z.string().refine(validParameterName),width:engineeringExpressionInput,height:engineeringExpressionInput,
    holes:z.array(z.strictObject({key:z.string().refine(validParameterName),x:engineeringExpressionInput,y:engineeringExpressionInput,diameter:engineeringExpressionInput})).max(32)}).optional(),
  id, objectId: id, featureId: id, property: z.enum(featureProperties), expression: engineeringExpressionInput,
}).strict();
export const engineeringInput = z.object({
  version: z.literal(1),
  parametersById: z.record(id, engineeringParameterInput).refine(map => Object.keys(map).length <= expressionLimits.parameters, 'At most 128 parameters.'),
  bindings: z.array(featureBindingInput).max(expressionLimits.bindings),
}).strict();
export const sketchPointReferenceInput = z.object({ entityId: id, point: z.enum(['start', 'end', 'center']) }).strict();
const point = z.tuple([z.number().min(-10).max(10), z.number().min(-10).max(10)]);
export const sketchConstraintInput = z.union([
  z.object({ id, kind: z.literal('fixed'), point: sketchPointReferenceInput, position: point }).strict(),
  z.object({ id, kind: z.literal('coincident'), a: sketchPointReferenceInput, b: sketchPointReferenceInput }).strict(),
  z.object({ id, kind: z.enum(['horizontal', 'vertical']), entityId: id }).strict(),
  z.object({ id, kind: z.enum(['length', 'radius']), entityId: id, expression: engineeringExpressionInput }).strict(),
  z.object({ id, kind: z.literal('distance'), a: sketchPointReferenceInput, b: sketchPointReferenceInput, expression: engineeringExpressionInput }).strict(),
  z.object({ id, kind: z.literal('angle'), a: id, b: id.optional(), expression: engineeringExpressionInput }).strict(),
  z.object({ id, kind: z.enum(['parallel', 'perpendicular', 'equal', 'concentric', 'tangent']), a: id, b: id }).strict(),
]);

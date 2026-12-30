import { z } from 'zod';
import { expressionLimits, validParameterName } from './expression';

export const identifier = z.string().refine(validParameterName);
const text = z.string().trim().min(1).max(expressionLimits.characters);
export const inspectPartInput = z.strictObject({ objectId: z.string().min(1).max(128) });
export const updatePartInput = inspectPartInput.extend({
  set: z
    .record(identifier, text)
    .refine((map) => Object.keys(map).length > 0 && Object.keys(map).length <= expressionLimits.parameters),
  dryRun: z.boolean().optional(),
});
export class PartError extends Error {
  constructor(
    readonly code: string,
    readonly path: string,
    message: string,
  ) {
    super(message);
  }
}
export function literal(text: string) {
  return /^[+-]?\s*(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?(?:\s*(?:mm|cm|m|um|in|ft|rad|deg))?$/.test(text.trim());
}

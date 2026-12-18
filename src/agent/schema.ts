export type JSONSchema = { description?: string; const?: string | number | boolean } & (
  | { type: 'string'; enum?: readonly string[]; minLength?: number; maxLength?: number; pattern?: string }
  | { type: 'number'; minimum?: number; maximum?: number; exclusiveMinimum?: number }
  | { type: 'integer'; minimum?: number; maximum?: number }
  | { type: 'boolean' }
  | { type: 'null' }
  | { type: 'array'; items?: JSONSchema | false; prefixItems?: readonly JSONSchema[]; minItems?: number; maxItems?: number }
  | { type: 'object'; properties: Record<string, JSONSchema>; required?: readonly string[]; additionalProperties?: boolean | JSONSchema; maxProperties?: number }
  | { anyOf: readonly JSONSchema[] });

export const stringId: JSONSchema = { type: 'string', minLength: 1 };
export const stringValue: JSONSchema = { type: 'string' };
export const numberValue: JSONSchema = { type: 'number' };
export const booleanValue: JSONSchema = { type: 'boolean' };
export const vector3: JSONSchema = { type: 'array', items: numberValue, minItems: 3, maxItems: 3 };
export const quaternion: JSONSchema = { type: 'array', items: numberValue, minItems: 4, maxItems: 4 };
export const stringIds: JSONSchema = { type: 'array', items: stringId };
export const object = (properties: Record<string, JSONSchema>, required = Object.keys(properties)): JSONSchema =>
  ({ type: 'object', properties, required, additionalProperties: false });

/** Boundary validation for untrusted JSON tool arguments. Domain checks still run in draft mutators. */
export function assertParameters(value: unknown, schema: JSONSchema, path = 'args'): void {
  if (schema.const !== undefined && value !== schema.const) throw new Error(`${path} must be ${schema.const}.`);
  if ('anyOf' in schema) {
    if (schema.anyOf.some(option => {
      try { assertParameters(value, option, path); return true; } catch { return false; }
    })) return;
    throw new Error(`${path} does not match any supported shape.`);
  }
  if (schema.type === 'null') {
    if (value !== null) throw new Error(`${path} must be null.`);
  } else if (schema.type === 'string') {
    if (typeof value !== 'string' || (schema.minLength !== undefined && value.length < schema.minLength) ||
      (schema.maxLength !== undefined && value.length > schema.maxLength) ||
      (schema.enum && !schema.enum.includes(value)) || (schema.pattern && !new RegExp(schema.pattern).test(value))) {
      throw new Error(`${path} must be ${schema.enum ? `one of ${schema.enum.join(', ')}` : 'a valid string'}.`);
    }
  } else if (schema.type === 'number' || schema.type === 'integer') {
    if (typeof value !== 'number' || !Number.isFinite(value) || (schema.type === 'integer' && !Number.isSafeInteger(value)) ||
      (schema.minimum !== undefined && value < schema.minimum) || (schema.maximum !== undefined && value > schema.maximum)) {
      throw new Error(`${path} must be a finite ${schema.type} within the allowed range.`);
    }
    if (schema.type === 'number' && schema.exclusiveMinimum !== undefined && value <= schema.exclusiveMinimum) {
      throw new Error(`${path} must be greater than ${schema.exclusiveMinimum}.`);
    }
  } else if (schema.type === 'boolean') {
    if (typeof value !== 'boolean') throw new Error(`${path} must be a boolean.`);
  } else if (schema.type === 'array') {
    if (!Array.isArray(value) || (schema.minItems !== undefined && value.length < schema.minItems) ||
      (schema.maxItems !== undefined && value.length > schema.maxItems)) throw new Error(`${path} must be a supported array.`);
    value.forEach((item, index) => {
      const itemSchema = schema.prefixItems?.[index] ?? schema.items;
      if (!itemSchema) throw new Error(`${path}[${index}] is not supported.`);
      assertParameters(item, itemSchema, `${path}[${index}]`);
    });
  } else if (schema.type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${path} must be an object.`);
    const fields = value as Record<string, unknown>;
    if (schema.maxProperties !== undefined && Object.keys(fields).length > schema.maxProperties) throw new Error(`${path} has too many entries.`);
    for (const name of schema.required ?? []) {
      if (!Object.prototype.hasOwnProperty.call(fields, name)) throw new Error(`${path}.${name} is required.`);
    }
    for (const [name, item] of Object.entries(fields)) {
      if (['__proto__', 'prototype', 'constructor'].includes(name)) throw new Error(`${path} has an unsafe key.`);
      const property = schema.properties?.[name];
      if (!property) {
        if (!schema.additionalProperties) throw new Error(`${path}.${name} is not a supported parameter.`);
        if (typeof schema.additionalProperties === 'object') assertParameters(item, schema.additionalProperties, `${path}.${name}`);
      } else assertParameters(item, property, `${path}.${name}`);
    }
  } else throw new Error(`${path} has an unknown parameter schema.`);
}

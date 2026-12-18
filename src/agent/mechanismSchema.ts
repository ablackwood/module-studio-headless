import { numberValue, object, quaternion, stringId, vector3, type JSONSchema } from './schema';

const id: JSONSchema = { type: 'string', minLength: 1, maxLength: 100 };
const name: JSONSchema = { type: 'string', minLength: 1, maxLength: 100 };
const array = (items: JSONSchema, maxItems = 128): JSONSchema => ({ type: 'array', items, maxItems });
const refs = array(stringId);
const limits = object({ min: numberValue, max: numberValue });
export const controlValuesSchema: JSONSchema = { type: 'object', properties: {}, additionalProperties: numberValue, maxProperties: 128 };
export const bakeOptionsSchema = object({
  positionTolerance: { type: 'number', minimum: 1e-9, maximum: 1 },
  angleTolerance: { type: 'number', minimum: 1e-9, maximum: 1 },
  closureTolerance: { type: 'number', minimum: 1e-9, maximum: 1 },
  maxSamples: { type: 'integer', minimum: 2, maximum: 10000 },
  maxDepth: { type: 'integer', minimum: 1, maximum: 24 },
  maxEvaluations: { type: 'integer', minimum: 2, maximum: 100000 },
  maxTimeStep: { type: 'number', minimum: 0.001, maximum: 120 },
}, []);
const frame = object({ objectId: stringId, position: vector3, rotation: quaternion, normal: vector3 }, ['objectId', 'normal']);
export const mechanismControlSchema = object({
  id, name, unit: { type: 'string', enum: ['rad', 'm', 'unitless'] }, defaultValue: numberValue,
  semantics: { type: 'string', enum: ['bounded', 'continuous'] }, limits,
}, ['id', 'name', 'unit', 'defaultValue', 'semantics']);
export const mechanismAnchorSchema = object({ id, objectId: stringId, position: vector3 });
export const mechanismConstraintSchema: JSONSchema = { anyOf: [
  object({ id, type: { type: 'string', enum: ['cyclicJoint'] }, controlId: stringId, jointId: stringId,
    period: { type: 'number', minimum: 1e-9 }, keys: { type: 'array', minItems: 2, maxItems: 256,
      items: object({ phase: numberValue, value: numberValue, easing: { type: 'string', enum: ['linear', 'easeInOut'] } }, ['phase', 'value']) } }),
  object({ id, type: { type: 'string', enum: ['directJoint'] }, controlId: stringId, jointId: stringId,
    multiplier: numberValue, offset: numberValue, continuous: { type: 'boolean' } }, ['id', 'type', 'controlId', 'jointId']),
  object({ id, type: { type: 'string', enum: ['planarCylinder'] }, frame,
    baseAnchorId: stringId, targetAnchorId: stringId, tipAnchorId: stringId,
    swivelJointId: stringId, sliderJointId: stringId, barrelAxis: vector3,
    sliderScale: numberValue, lengthOffset: numberValue, minLength: numberValue, maxLength: numberValue,
    overlapAtZero: numberValue, overlapScale: numberValue, minOverlap: numberValue, winding: numberValue, tolerance: numberValue,
  }, ['id', 'type', 'frame', 'baseAnchorId', 'targetAnchorId', 'tipAnchorId', 'swivelJointId', 'sliderJointId', 'barrelAxis', 'minLength', 'maxLength']),
  object({ id, type: { type: 'string', enum: ['planarFourBar'] }, frame, centerAnchorId: stringId, targetAnchorId: stringId,
    rockerEndAnchorId: stringId, linkEndAnchorId: stringId, rockerJointId: stringId, linkJointId: stringId,
    rockerLength: numberValue, linkLength: numberValue, branch: { type: 'integer', minimum: -1, maximum: 1 },
    rockerWinding: numberValue, linkWinding: numberValue, tolerance: numberValue,
  }, ['id', 'type', 'frame', 'centerAnchorId', 'targetAnchorId', 'rockerEndAnchorId', 'linkEndAnchorId', 'rockerJointId', 'linkJointId', 'rockerLength', 'linkLength', 'branch']),
] };
export const mechanismPoseSchema = object({ id, name, controls: controlValuesSchema });
export const mechanismActionSchema = object({
  id, name, duration: { type: 'number', minimum: 0.001, maximum: 120 }, groupIds: refs,
  curves: array(object({ controlId: stringId, keys: array(object({
    time: { type: 'number', minimum: 0, maximum: 120 }, value: numberValue,
    easing: { type: 'string', enum: ['linear', 'easeInOut', 'step'] },
  }, ['time', 'value']), 256) })),
  endBehavior: { type: 'string', enum: ['hold', 'loop'] },
});
const profile = object({ objectId: stringId, vertices: { type: 'array', items: vector3, minItems: 3, maxItems: 256 },
  thickness: { type: 'number', minimum: 0 } }, ['objectId', 'vertices']);
export const mechanismDefinitionSchema = object({
  version: { type: 'integer', minimum: 1, maximum: 1 }, id, name, rootId: stringId,
  controls: array(mechanismControlSchema), anchors: array(mechanismAnchorSchema),
  constraints: array(mechanismConstraintSchema), groups: array(object({ id, name, controlIds: refs, jointIds: refs })),
  poses: array(mechanismPoseSchema), actions: array(mechanismActionSchema),
  clearance: array(object({ id, type: { type: 'string', enum: ['planarProfiles'] }, frame, a: profile, b: profile,
    minDistance: { type: 'number', minimum: 0 } })),
  externalJointIds: refs,
}, ['version', 'id', 'name', 'rootId', 'controls', 'anchors', 'constraints', 'groups', 'poses', 'actions', 'clearance']);

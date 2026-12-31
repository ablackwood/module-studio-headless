import type { AgentResult, AgentSession } from './api';
import type { ConnectionAddress } from '../io/contract';
import type { SceneObject } from '../model/types';
import type { EditorMethod } from './bridgeProtocol';
import type { BakeOptions, ControlValues } from '../mechanism/types';
import { assertParameters } from './schema';
import { bakeOptionsSchema, controlValuesSchema } from './mechanismSchema';
import type { SolidBooleanChanges, SolidBooleanOptions } from '../model/solidBoolean';
import { applySolidSchema, editSolidSchema, solidOptionsSchema } from './solidBooleanSchema';
import { cadInspectionInput, discoveryInput, jsonSchema } from './interfaceSchemas';

const parameterKeys: Record<EditorMethod, readonly string[]> = {
  createParametricPart:['spec','dryRun','expectedRevision','requestId'],
  inspectPartParameters:['objectId'], updatePartParameters:['objectId','set','dryRun','expectedRevision','requestId'],
  inspectEngineering: [], evaluateEngineering: ['text', 'dimension'], editEngineering: ['definition', 'expectedRevision', 'requestId'],
  solveSketch: ['sketch', 'requireFullyConstrained', 'drag', 'requestId'], measureBody: ['objectId', 'requestId'],
  inspectSketches: [], finishSketch: ['geometry', 'name', 'ownerId', 'expectedRevision', 'requestId'],
  editSavedSketch: ['sketchId', 'geometry', 'name', 'expectedRevision', 'requestId'],
  discardSketch: ['sketchId', 'expectedRevision', 'requestId'],
  modelingJob: ['action', 'plan', 'jobId', 'expectedRevision', 'approve', 'offset', 'limit'],
  expandModelingRecipe: ['kind', 'primitive', 'dimensions', 'profile', 'tabs', 'bores', 'points', 'radii', 'segments'],
  projectSummary: [], inspectScene: ['kind', 'rootId', 'offset', 'limit'],
  listCapabilities: ['scope', 'operation', 'includeSchemas'], listObjects: ['kind', 'rootId'],
  getObject: ['id'], getHierarchy: ['rootId'], listAssets: [], describeCapabilities: ['objectId'],
  getEditableMeshPreview: ['objectId', 'bakeScale'], validate: [],
  probeOperation: ['operation', 'args', 'evaluate', 'requestId'], runOperation: ['operation', 'args', 'expectedRevision', 'requestId'],
  runScript: ['steps', 'expectedRevision'], resolveAttachment: ['rootId', 'address'], previewJointPose: ['rootId', 'jointId', 'value'],
  describeMechanism: ['id'], previewMechanismPose: ['id', 'controls', 'inputPose'],
  validateMechanismEnvelope: ['id', 'controlId', 'min', 'max', 'samples'], bakeMechanismAction: ['id', 'actionId', 'options'],
  inspectSolidBody: ['objectId'], previewSolidBoolean: ['targetObjectId', 'toolObjectIds', 'options', 'requestId'],
  applySolidBoolean: ['targetObjectId', 'toolObjectIds', 'options', 'requestId', 'expectedRevision'],
  editSolidBooleanOperation: ['resultObjectId', 'operationId', 'changes', 'requestId', 'expectedRevision'],
  cancelSolidBoolean: ['requestId'], inspectCadBody: ['objectId', 'repairToken', 'history', 'offset', 'limit', 'historyOffset', 'historyLimit'],
  applyCadFeature: ['feature', 'expectedRevision', 'objectId', 'name', 'requestId'],
  editCadFeature: ['objectId', 'operationId', 'feature', 'expectedRevision', 'toolObjectId', 'requestId'],
  editCadFeatureChanges: ['objectId', 'operationId', 'changes', 'expectedRevision', 'toolObjectId', 'requestId'],
  repairCadFeature: ['objectId', 'repairToken', 'edgeIds', 'selectedFaceIds', 'expectedRevision', 'requestId'],
  applyCadBoolean: ['targetObjectId', 'toolObjectId', 'operation', 'expectedRevision', 'requestId'],
  retessellateCad: ['objectId', 'tolerance', 'angularTolerance', 'expectedRevision', 'requestId'],
  cancelOperation: ['requestId'],
  getMaterial: ['materialId'], listMaterials: ['offset', 'limit'],
  inspectMoveAnchors: ['objectId', 'offset', 'limit'],
  extractFaceSketch: ['objectId', 'faceIds', 'requestId'],
  editSketchProfile: ['sketch', 'contour', 'edit'],
  sketchToFaceSplit: ['objectId', 'sourceId', 'faceId', 'sketch'],
};

function solidOptions(value: unknown): SolidBooleanOptions {
  const options = record(value);
  assertParameters(options, solidOptionsSchema, 'options');
  if (!['union', 'subtract', 'intersect'].includes(options.operation as string)) throw new Error('Operation must be union, subtract or intersect.');
  return options as unknown as SolidBooleanOptions;
}
function toolIds(value: unknown): string[] {
  if (!Array.isArray(value)) throw new Error('toolObjectIds must be an array.');
  return value.map(value => id(value, 'toolObjectId'));
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected an argument object.');
  return value as Record<string, unknown>;
}

function id(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${label} must be a nonempty string.`);
  return value;
}

function revision(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) {
    throw new Error('Mutations require an expectedRevision from a recent scene read.');
  }
  return value as number;
}

const kinds: SceneObject['kind'][] = ['module', 'assembly', 'mesh', 'joint', 'connector', 'bone'];

export async function dispatchEditorCall(api: AgentSession, method: EditorMethod, params: unknown): Promise<AgentResult<unknown>> {
  const args = record(params);
  if (Object.keys(args).some(key => !parameterKeys[method]?.includes(key))) throw new Error(`${method}: unsupported parameter.`);
  const descriptor = api.listAsyncCapabilities().find(entry => entry.operation === method);
  if (descriptor) {
    const { expectedRevision, requestId, ...input } = args;
    return api.runOperation(method, input, revision(expectedRevision), requestId === undefined ? undefined : id(requestId, 'requestId'));
  }
  if (args.expectedRevision !== undefined && !['runOperation', 'runScript'].includes(method)) {
    const current = api.getProjectSummary();
    if (!current.ok) return current;
    if (revision(args.expectedRevision) !== current.revision) return { ok: false, code: 'STALE_REVISION', error: 'Read the current scene before preparing/delivering artifacts.', revision: current.revision };
  }
  switch (method) {
    case 'inspectPartParameters': return api.inspectPartParameters(args);
    case 'inspectEngineering': return api.inspectEngineering();
    case 'evaluateEngineering': return api.evaluateEngineering(args);
    case 'solveSketch': return api.solveSketch(args);
    case 'measureBody': return api.measureBody(args);
    case 'inspectSketches': return api.inspectSketches();
    case 'modelingJob': return api.modelingJob(args);
    case 'expandModelingRecipe': return api.expandModelingRecipe(args);
    case 'inspectScene': return api.inspectScene(args);
    case 'getMaterial': return api.getMaterial(id(args.materialId, 'materialId'));
    case 'listMaterials': return api.listMaterials(args);
    case 'inspectMoveAnchors': return api.inspectMoveAnchors(args);
    case 'extractFaceSketch': return api.extractFaceSketch(args);
    case 'editSketchProfile': return api.editSketchProfile(args);
    case 'sketchToFaceSplit': return api.sketchToFaceSplit(args);
    case 'inspectCadBody': {
      assertParameters(args, jsonSchema(cadInspectionInput));
      const { objectId, ...options } = args;
      return api.inspectCadBody(objectId as string, options);
    }
    case 'cancelOperation': return api.cancelOperation(id(args.requestId, 'requestId'));
    case 'inspectSolidBody': return api.inspectSolidBody(id(args.objectId, 'objectId'));
    case 'cancelSolidBoolean': return api.cancelSolidBoolean(id(args.requestId, 'requestId'));
    case 'previewSolidBoolean': return api.previewSolidBoolean(id(args.targetObjectId, 'targetObjectId'), toolIds(args.toolObjectIds),
      solidOptions(args.options), args.requestId === undefined ? undefined : id(args.requestId, 'requestId'));
    case 'describeMechanism': return api.describeMechanism(id(args.id, 'id'));
    case 'previewMechanismPose':
      assertParameters(args.controls ?? {}, controlValuesSchema, 'controls');
      assertParameters(args.inputPose ?? {}, controlValuesSchema, 'inputPose');
      return api.previewMechanismPose(id(args.id, 'id'), (args.controls ?? {}) as ControlValues, (args.inputPose ?? {}) as ControlValues);
    case 'validateMechanismEnvelope':
      return api.validateMechanismEnvelope(id(args.id, 'id'), id(args.controlId, 'controlId'),
        args.min as number, args.max as number, args.samples as number | undefined);
    case 'bakeMechanismAction':
      assertParameters(args.options ?? {}, bakeOptionsSchema, 'options');
      return api.bakeMechanismAction(id(args.id, 'id'), id(args.actionId, 'actionId'), (args.options ?? {}) as BakeOptions);
    case 'projectSummary': return api.getProjectSummary();
    case 'listCapabilities': {
      assertParameters(args, jsonSchema(discoveryInput));
      return api.discoverCapabilities(args);
    }
    case 'listObjects': {
      const kind = args.kind;
      if (kind !== undefined && !kinds.includes(kind as SceneObject['kind'])) throw new Error('Unknown object kind.');
      if (args.rootId !== undefined) id(args.rootId, 'rootId');
      return api.listObjects({ kind: kind as SceneObject['kind'] | undefined, rootId: args.rootId as string | undefined });
    }
    case 'getObject': return api.getObject(id(args.id, 'id'));
    case 'getHierarchy':
      return api.getHierarchy(args.rootId === undefined ? undefined : id(args.rootId, 'rootId'));
    case 'listAssets': return api.listAssets();
    case 'describeCapabilities': return api.describeCapabilities(id(args.objectId, 'objectId'));
    case 'getEditableMeshPreview': {
      if (args.bakeScale !== undefined && typeof args.bakeScale !== 'boolean') throw new Error('bakeScale must be boolean.');
      return api.getEditableMeshPreview(id(args.objectId, 'objectId'), args.bakeScale as boolean | undefined);
    }
    case 'validate': return api.validate();
    case 'probeOperation':
      if (args.evaluate !== undefined && typeof args.evaluate !== 'boolean') throw new Error('evaluate must be boolean.');
      return api.probeAsyncOperation(id(args.operation, 'operation'), args.args, args.evaluate as boolean | undefined,
        args.requestId === undefined ? undefined : id(args.requestId, 'requestId'));
    case 'runOperation':
      record(args.args);
      return api.runOperation(id(args.operation, 'operation'), args.args, revision(args.expectedRevision),
        args.requestId === undefined ? undefined : id(args.requestId, 'requestId'));
    case 'runScript':
      return api.runAgentScript(args.steps as Parameters<AgentSession['runAgentScript']>[0], revision(args.expectedRevision));
    case 'resolveAttachment': {
      const address = record(args.address);
      const checkedAddress: ConnectionAddress = {
        instanceId: id(address.instanceId, 'address.instanceId'),
        connectorId: id(address.connectorId, 'address.connectorId'),
        ...(address.pointId === undefined ? {} : { pointId: id(address.pointId, 'address.pointId') }),
      };
      return api.resolveAttachment(id(args.rootId, 'rootId'), checkedAddress);
    }
    case 'previewJointPose': {
      if (typeof args.value !== 'number' || !Number.isFinite(args.value)) throw new Error('value must be finite.');
      return api.previewJointPose(id(args.rootId, 'rootId'), id(args.jointId, 'jointId'), args.value);
    }
    default:
      throw new Error(`No registered headless handler for ${method}.`);
  }
}

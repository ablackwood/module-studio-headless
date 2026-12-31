import { createPartInput, inspectPartInput, updatePartInput, PartError } from '../engineering/partSpec';
import { preparePartCreation, inspectPart, preparePartUpdate } from '../model/partParameters';
import { assemblyScript, mechanicalRecipe, type MechanicalRecipe } from './mechanicalRecipes';
import { addContainer, addPreset, deleteObject, duplicateObject, generatePointGrid, groupObjects, makeUnique, reparentObject, ungroupObject } from '../model/commands';
import { convertToEditable, moveMeshVertices, extrudeMeshFace, bakeMeshScale, getEditableSource, setMeshFaceMaterial } from '../model/modeling';
import { addBooleanOperation, convertBooleanToEditable, setMeshProfile, updateBooleanOperation, type BooleanOperationOptions } from '../model/construction';
import { reprojectMeshUvs, setMeshEdgesHard, type UvProjectionOptions } from '../model/appearance';
import { cutMeshLoop, transformMeshLoop, type LoopTransformOptions } from '../model/loops';
import { bevelMeshEdge, bevelMeshEdges } from '../model/bevel';
import { mirrorObjectCopy, resolveMeshAnchor, SKIN_MIRROR_BLOCKED, snapObjectToAnchor, type MeshAnchor } from '../model/spatial';
import { applyPrecisionMove, listMoveCandidates, moveAnchorDiagnostics, type PrecisionMoveArgs } from '../model/precisionMove';
import { precisionMoveInput, moveInspectionInput } from './precisionMoveSchema';
import { applyFeatureSnap, type FeatureSnapArgs } from '../model/featureSnap';
import { featureSnapInput, featureSnapParameters } from './featureSnapSchema';
import { setConnectorHousingColor, updateConnectorHousing } from '../model/connectorHousing';
import { attachmentDirection, setCoolantPort, type CoolantPortOptions } from '../model/coolantPorts';
import { clearJointKeyframes, createJoint, DEFAULT_JOINT, MAX_JOINT_DURATION, MAX_JOINT_KEYFRAMES, MIN_JOINT_DURATION, setJointDuration, setJointKeyframes, setJointLimits, setJointPose, updateJoint } from '../model/joints';
import { ancestorJoints, bindCharacterSkin, bindSkin, clearSkin, MAX_SKIN_JOINTS, protectSkinBindings, rebindSkin, setSkinVertexWeights } from '../model/skinning';
import { applySkeletonPoseAsRest, clearBonePose, createBone, createHumanoidSkeleton, resetSkeletonPose, setBonePose } from '../model/bones';
import { autoWeightSkin, limitSkinInfluences, mirrorSkinWeights, paintSkinWeights, pruneSkinWeights, type PaintSkinWeightsOptions } from '../model/skinWeights';
import { setMeshFaceTintRegion, TINT_REGIONS } from '../model/tintMask';
import { MAX_MORPH_TARGET_NAME, removeMorphTarget, setMorphTarget } from '../model/morphTargets';
import { captureCharacterKeyframe, deleteCharacterClip, upsertCharacterClip } from '../model/characterClips';
import { animationNames, captureAnimationClip, deleteAnimationClip, setJointAnimation, type CaptureAnimationOptions } from '../model/animations';
import { createMaterial, cloneDocument, objectById, owns, subtreeIds, unlockedObjectById } from '../model/helpers';
import { protectConstructionDependencies, requireUniqueSource } from '../model/source-usage';
import { importComponentProject, extractComponentProject } from '../model/reuse';
import { validateProject } from '../model/document';
import { EditorStore, editorStore } from '../model/store';
import type { Asset, CharacterClip, ConnectionOrigin, ConnectorHousing, JointAnimation, JointDefinition, JointKeyframe, MaterialDefinition, MorphTarget, PointGridOptions, PresetName, Project, Quat, SceneObject, TintRegion, Transform, ValidationIssue, Vec3 } from '../model/types';
import { IMAGE_LIMITS, importImage as decodeImageFile, resizeImageAsset as downscaleImage } from '../geometry/materials';
import { generateNormalAsset as makeNormalAsset, type HeightNormalOptions } from '../geometry/normal-generation';
import { buildExportScene, disposeObjectResources, exportGlb, type ExportOptions, type ExportReport } from '../io/export';
import { createModuleInstance, resolveAttachment, type ConnectionAddress, type WorldAttachment } from '../io/contract';
import { decodeProject, encodeProject } from '../io/project';
import { loadAutosave as readAutosave, loadRecovery as readRecovery, saveAutosave as persistAutosave } from '../io/autosave';
import { assertParameters, booleanValue, numberValue, object, quaternion, stringId, stringIds, stringValue, vector3, type JSONSchema } from './schema';
import { bakeMechanismAction, compiledMechanism, createMechanism, deleteMechanism, detachMechanismJoint, mechanismById, previewMechanism, protectMechanismBindings, protectMechanismJoint, removeMechanismEntry, setMechanismAction, setMechanismAnchor, setMechanismConstraint, setMechanismControl, setMechanismDefaults, setMechanismPose, updateMechanism } from '../model/mechanisms';
import { exportMechanismPair, exportRuntimeRig as exportRigPair } from '../io/mechanismExport';
import type { BakeOptions, ControlValues, MechanismAction, MechanismAnchor, MechanismConstraint, MechanismControl, MechanismDefinition, MechanismPose } from '../mechanism/types';
import { bakeOptionsSchema, controlValuesSchema, mechanismActionSchema, mechanismAnchorSchema, mechanismConstraintSchema, mechanismControlSchema, mechanismDefinitionSchema, mechanismPoseSchema } from './mechanismSchema';
import { commitPreparedSolidBoolean, geometryProtected, inspectSolidBody as inspectBody, prepareSolidBoolean, prepareSolidBooleanEdit, solidBooleanHistory,
  type SolidBooleanChanges, type SolidBooleanOptions } from '../model/solidBoolean';
import { cancelSolidBoolean as cancelBoolean } from '../solid/jobs';
import { newId } from '../model/helpers';
import { applySolidSchema, editSolidSchema, solidChangesSchema, solidOptionsSchema } from './solidBooleanSchema';
import { CadFeatureRebuildFailed, CadRepairRequired, cadBodyBooleanFeature, cadAppearanceReason, cadEditReason, cadEdgeReason, cadFaceExtrudeReason, clearCadAppearanceDiagnostics, commitPreparedCad, inspectCadRepair, prepareCad, prepareCadHistoryEdit, prepareCadRepair, prepareCadTessellation, setCadFaceMaterial, setCadExportDetail } from '../model/cad';
import type { CadDetail } from '../cad/types';
import type { CadFeature } from '../cad/types';
import { cadFeatureSchema } from './cadSchema';
import { cadDetailInput, cadInspectionInput, discoveryInput, exportOptionsInput, featureChangesInput, jsonSchema, type CadInspectionOptions, type CadFeatureChanges, type CapabilityFilter } from './interfaceSchemas';
import { readExportOptions } from '../io/export';
import { isCadPrimitive, readCadDetail, validateCadFeature } from '../cad/validation';
import { safeFileStem } from '../io/projectFolder';
import { deliverExportArtifacts } from './exportDelivery';
import { CadExportError } from '../io/cadExport';
import { ModelingJobs } from './modelingJobs';
import { expandModelingRecipe, modelingRecipeInput, modelingPlanCost, effectiveModelingBudget, modelingJobInput, readModelingPlan } from './modelingPlan';
import { z } from 'zod';
import { editorAutosave } from '../io/editorAutosave';
import { cadPlaneAxes } from '../cad/plane';
import { cadFaceSplitReason, cadFaceOffsetReason } from '../model/cad';
import { captureFaceSketch, sketchToFaceSplit, type FaceSketchSnapshot } from '../model/faceSketch';
import { editSketchProfile, faceSketchInput, sketchSplitInput, sketchToolInput } from './sketchSchema';
import type { CadSketch } from '../cad/types';
import type { SketchGeometry } from '../model/types';
import { commitSketchEdit, discardSketch as discardSavedSketch, finishSketch as finishSavedSketch, prepareSketchEdit, sketchDependents } from '../model/sketches';
import { editSavedSketchInput, finishSketchInput } from './persistentSketchSchema';
import { bindSketchGeometry, sketchPrimitives, validateSketchDefinition } from '../model/sketchGeometry';
import { commitEngineeringEdit, engineeringDefinition, parameterEnvironment, prepareEngineeringEdit, resolveEngineering } from '../model/engineering';
import type { EngineeringDefinition } from '../engineering/types';
import { evaluateExpression } from '../engineering/expression';
import { runSketchSolve } from '../cad/constraintJobs';
import { ConstraintSolveError } from '../cad/constraintSolver';
import { measureBody as analyzeBody } from '../model/measurement';
import { editEngineeringInput, evaluateEngineeringInput, measureBodyInput, solveSketchInput } from './engineeringSchema';
import { calibrateReferenceCanvas, createImageLabel, imageReferenceStatus, removeReferenceCanvas, setReferenceCanvas } from '../model/placedImages';
import { canvasCalibrationInput, imageLabelInput, referenceCanvasInput, type ImageLabel, type ReferenceCanvas } from '../model/placedImagesSchema';

export type { JSONSchema } from './schema';

export type AgentResult<T> =
  | { ok: true; result: T; revision: number }
  | { ok: false; code: string; error: string; revision?: number; issues?: ValidationIssue[]; failedStep?: number; details?: unknown };

export interface AgentAttachment {
  address: ConnectionAddress;
  connectionType: 'electrical' | 'coolant';
  position: Vec3;
  rotation: [number, number, number, number];
  direction: Vec3;
  up: Vec3;
}
export interface HierarchyNode { object: SceneObject; children: HierarchyNode[] }
export type AgentImageSlot = 'baseColor' | 'normal';
export interface AgentImageTarget { materialId: string; slot: AgentImageSlot }
export interface AgentImageSummary { id: string; filename: string; mimeType: Asset['mimeType']; width: number; height: number }
export interface AgentSceneSummary {
  id: string;
  name: string;
  rootObjectIds: string[];
  totalObjects: number;
  truncated: boolean;
  objects: {
    id: string; name: string; kind: SceneObject['kind']; parentId: string | null; childIds: string[];
    sourceId?: string; materialId?: string; joint?: JointDefinition; skinned: boolean;
  }[];
  materials: { id: string; name: string }[];
  assets: AgentImageSummary[];
  animations: string[];
  mechanisms: { id: string; name: string; rootId: string; controlCount: number; actionCount: number }[];
}
export interface AgentObjectCapability {
  operation: string;
  targetParameter: string;
  status: 'available' | 'unavailable' | 'requires-arguments';
  requiredParameters: string[];
  reason?: string;
}
export interface CapabilityDescriptor {
  operation: string;
  description: string;
  parameters: JSONSchema;
  returns: JSONSchema;
  mutates: boolean;
  atomic: boolean;
  undoable: boolean;
  execution?: 'synchronous' | 'asynchronous';
  batchable?: boolean;
  requiredRevision?: boolean;
}
export interface AsyncAgentArguments {
  createParametricPart: ReturnType<typeof createPartInput.parse>;
  updatePartParameters: ReturnType<typeof updatePartInput.parse>;
  editEngineering: { definition: EngineeringDefinition };
  finishSketch: { geometry: SketchGeometry; name: string; ownerId?: string | null };
  editSavedSketch: { sketchId: string; geometry: SketchGeometry; name: string };
  discardSketch: { sketchId: string };
  applyCadFeature: { feature: CadFeature; objectId?: string; name?: string };
  applyCadBoolean: { targetObjectId: string; toolObjectId: string; operation: 'union' | 'subtract' | 'intersect' };
  editCadFeature: { objectId: string; operationId: string; feature: CadFeature; toolObjectId?: string };
  editCadFeatureChanges: { objectId: string; operationId: string; changes: CadFeatureChanges; toolObjectId?: string };
  repairCadFeature: { objectId: string; repairToken: string } & ({ edgeIds: string[]; selectedFaceIds?: never } | { selectedFaceIds: string[]; edgeIds?: never });
  retessellateCad: { objectId: string; tolerance: number; angularTolerance?: number };
  applySolidBoolean: { targetObjectId: string; toolObjectIds: string[]; options: SolidBooleanOptions };
  editSolidBooleanOperation: { resultObjectId: string; operationId: string; changes: SolidBooleanChanges };
  importImage: { filename: string; base64: string; target?: AgentImageTarget };
  resizeImageAsset: { assetId: string; maxDimension: number; slot: AgentImageSlot; target?: AgentImageTarget };
  generateNormalAsset: { assetId: string; options: HeightNormalOptions; materialId?: string };
}
export type AsyncAgentCommandName = keyof AsyncAgentArguments;
export interface AgentCadMutation {
  committed: true; objectId: string; sourceId: string; exportRootId?: string; volume?: number; triangles?: number;
}
export type AsyncAgentResult<K extends AsyncAgentCommandName> =
  K extends 'createParametricPart' ? Awaited<ReturnType<typeof preparePartCreation>>['report'] & {committed:boolean} :
  K extends 'updatePartParameters' ? Awaited<ReturnType<typeof preparePartUpdate>>['report'] & {committed:boolean} :
  K extends 'editEngineering' ? { committed: true; rebuiltBodies: number } :
    K extends 'importImage' | 'resizeImageAsset' | 'generateNormalAsset' ? AgentImageSummary :
    K extends 'applySolidBoolean' | 'editSolidBooleanOperation' ? unknown : AgentCadMutation;

interface Command<A, R> {
  description: string;
  parameters: JSONSchema;
  returns: JSONSchema;
  apply: (draft: Project, args: A) => R;
  /** Throws for arguments the one-object JSON schema cannot express. */
  check?: (args: unknown) => void;
}
const command = <A, R>(description: string, parameters: JSONSchema, returns: JSONSchema,
  apply: (draft: Project, args: A) => R, check?: (args: unknown) => void): Command<A, R> => ({ description, parameters, returns, apply, ...(check ? { check } : {}) });
function assertCommandArguments(entry: Command<unknown, unknown>, args: unknown, path?: string): void {
  assertParameters(args, entry.parameters, path);
  entry.check?.(args);
}

const idResult = stringId;
const voidResult: JSONSchema = { type: 'null' };
const objectResult: JSONSchema = { type: 'object', properties: {}, additionalProperties: true };
const cadCommitResult = object({ committed: { type: 'boolean', const: true }, objectId: stringId, sourceId: stringId,
  exportRootId: stringId, volume: { type: 'number', minimum: 0 }, triangles: { type: 'integer', minimum: 0 } },
['committed', 'objectId', 'sourceId']);
const positive: JSONSchema = { type: 'number', minimum: 0 };
const vector2: JSONSchema = { type: 'array', items: numberValue, minItems: 2, maxItems: 2 };
const pointGrid = object({
  rows: { type: 'integer', minimum: 1 }, columns: { type: 'integer', minimum: 1 },
  spacingX: positive, spacingY: positive, startNumber: { type: 'integer', minimum: 0 },
  ordering: { type: 'string', enum: ['row', 'column'] }, positionZ: numberValue,
  pinCount: { type: 'integer', minimum: 1 },
  axisSigns: { type: 'array', items: { type: 'integer', minimum: -1, maximum: 1 }, minItems: 2, maxItems: 2 },
}, ['rows', 'columns', 'spacingX', 'spacingY', 'startNumber', 'ordering', 'positionZ']);
const origin = object({ position: vector3, rotation: quaternion });
const transform = object({ ...('properties' in origin ? origin.properties : {}), scale: vector3 });
const anchor = object({ objectId: stringId, kind: { type: 'string', enum: ['vertex', 'face'] }, elementId: stringId });
const jointKeyframes = { type: 'array', items: object({
  time: positive, value: numberValue,
  easing: { type: 'string', enum: ['easeInOut'] },
}, ['time', 'value']),
  minItems: 2, maxItems: MAX_JOINT_KEYFRAMES } as const satisfies JSONSchema;
const jointSettings = object({
  axis: vector3, motion: { type: 'string', enum: ['rotate', 'translate'] },
  limits: object({ min: numberValue, max: numberValue }), restValue: numberValue,
  duration: { type: 'number', minimum: MIN_JOINT_DURATION, maximum: MAX_JOINT_DURATION }, keyframes: jointKeyframes,
  animations: { type: 'array', maxItems: 32, items: object({
    name: { type: 'string', minLength: 1, maxLength: 100 },
    duration: { type: 'number', minimum: MIN_JOINT_DURATION, maximum: MAX_JOINT_DURATION },
    keyframes: jointKeyframes,
  }) },
}, ['axis', 'motion', 'limits', 'restValue']);
const skinInfluences: JSONSchema = { type: 'array', items: object({
  jointId: stringId, weight: { type: 'number', minimum: 0, maximum: 1 },
}), minItems: 1, maxItems: 4 };
const housing = object({
  nominalDimensions: vector3, wallThickness: positive, clearance: positive,
  frontSign: { type: 'integer', minimum: -1, maximum: 1 },
});
const booleanOptions = object({
  operation: { type: 'string', enum: ['union', 'subtract'] },
  cutterDimensions: vector3, cutterTransform: transform, cutMaterialId: stringId,
}, ['operation', 'cutterDimensions', 'cutterTransform']);
const uvOptions = object({
  projection: { type: 'string', enum: ['planar', 'box'] }, axis: { type: 'string', enum: ['x', 'y', 'z'] },
  metersPerTile: positive, faceIds: stringIds,
}, ['projection', 'axis', 'metersPerTile']);
const loopOptions = object({ pivot: vector3, translation: vector3, rotation: quaternion, scale: positive });
const partialTransform = object({ position: vector3, rotation: quaternion, scale: vector3 }, []);
const boneTrackSchema = object({
  translation: { type: 'array', items: object({ time: positive, value: vector3 }) },
  rotation: { type: 'array', items: object({ time: positive, value: quaternion }) },
  scale: { type: 'array', items: object({ time: positive, value: vector3 }) },
}, []);
const characterClipSchema: JSONSchema = object({
  id: stringId,
  name: { type: 'string', minLength: 1, maxLength: 100 },
  skeletonRootId: stringId,
  duration: { type: 'number', minimum: 0.05, maximum: 120 },
  loop: booleanValue,
  strideMeters: positive,
  tracks: { type: 'object', properties: {}, additionalProperties: boneTrackSchema },
}, ['name', 'skeletonRootId', 'duration', 'loop', 'strideMeters', 'tracks']);

const commands = {
  createMechanism: command('Create a typed mechanism, compile ownership and solve all default rest joints atomically.', object({ definition: mechanismDefinitionSchema }),
    idResult, (draft, args: { definition: MechanismDefinition }) => createMechanism(draft, args.definition)),
  updateMechanism: command('Replace authored mechanism intent and atomically recompute coherent default rest.', object({ id: stringId, definition: mechanismDefinitionSchema }),
    voidResult, (draft, args: { id: string; definition: MechanismDefinition }) => { updateMechanism(draft, args.id, args.definition); return null; }),
  deleteMechanism: command('Explicitly detach a mechanism and retain its current joint rests and legacy animations.', object({ id: stringId }),
    voidResult, (draft, args: { id: string }) => { deleteMechanism(draft, args.id); return null; }),
  detachMechanismJoint: command('Explicitly remove the owning constraint block and output group references; remove emptied groups and their action channels/actions. Cylinder/four-bar blocks detach all outputs together; returns detached joint IDs and retains rests, controls, poses and unrelated action groups.',
    object({ id: stringId, jointId: stringId }), stringIds,
    (draft, args: { id: string; jointId: string }) => detachMechanismJoint(draft, args.id, args.jointId)),
  setMechanismDefaults: command('Solve requested operating controls and atomically commit defaults plus every owned joint rest.', object({ id: stringId, controls: controlValuesSchema }),
    voidResult, (draft, args: { id: string; controls: ControlValues }) => { setMechanismDefaults(draft, args.id, args.controls); return null; }),
  setMechanismControl: command('Add or replace a physical operating control and validate its complete mechanism.', object({ id: stringId, control: mechanismControlSchema }),
    voidResult, (draft, args: { id: string; control: MechanismControl }) => { setMechanismControl(draft, args.id, args.control); return null; }),
  setMechanismAnchor: command('Add or replace a stable object-local anchor and solve the authored default.', object({ id: stringId, anchor: mechanismAnchorSchema }),
    voidResult, (draft, args: { id: string; anchor: MechanismAnchor }) => { setMechanismAnchor(draft, args.id, args.anchor); return null; }),
  setMechanismConstraint: command('Add or replace a typed analytic constraint with ownership and dependency checks.', object({ id: stringId, constraint: mechanismConstraintSchema }),
    voidResult, (draft, args: { id: string; constraint: MechanismConstraint }) => { setMechanismConstraint(draft, args.id, args.constraint); return null; }),
  setMechanismPose: command('Add or replace a named complete operating-control pose.', object({ id: stringId, pose: mechanismPoseSchema }),
    voidResult, (draft, args: { id: string; pose: MechanismPose }) => { setMechanismPose(draft, args.id, args.pose); return null; }),
  setMechanismAction: command('Add or replace a sparse operating-control action, preserving other actions and legacy clips.', object({ id: stringId, action: mechanismActionSchema }),
    voidResult, (draft, args: { id: string; action: MechanismAction }) => { setMechanismAction(draft, args.id, args.action); return null; }),
  removeMechanismEntry: command('Remove a mechanism entry only if remaining references, ownership and defaults remain valid.', object({
    id: stringId, kind: { type: 'string', enum: ['controls', 'anchors', 'constraints', 'poses', 'actions'] }, entryId: stringId,
  }), voidResult, (draft, args: { id: string; kind: 'controls' | 'anchors' | 'constraints' | 'poses' | 'actions'; entryId: string }) => {
    removeMechanismEntry(draft, args.id, args.kind, args.entryId); return null;
  }),
  captureAnimationClip: command('Copy all or a subtree of joint curves into a named clip. Optional source clip and source time window; equal start/end captures a held pose. Original motion is preserved.', object({
    name: { type: 'string', minLength: 1, maxLength: 100 }, source: stringId, rootId: stringId,
    start: { type: 'number', minimum: 0, maximum: 120 }, end: { type: 'number', minimum: 0, maximum: 120 },
    duration: { type: 'number', minimum: MIN_JOINT_DURATION, maximum: MAX_JOINT_DURATION },
  }, ['name']), voidResult, (draft, args: CaptureAnimationOptions) => { captureAnimationClip(draft, args); return null; }),
  setJointAnimation: command('Add or replace this joint channel in a named clip. Other channels and the original motion remain unchanged.', object({
    id: stringId, animation: object({
      name: { type: 'string', minLength: 1, maxLength: 100 },
      duration: { type: 'number', minimum: MIN_JOINT_DURATION, maximum: MAX_JOINT_DURATION },
      keyframes: jointKeyframes,
    }),
  }), voidResult, (draft, args: { id: string; animation: JointAnimation }) => {
    setJointAnimation(draft, args.id, args.animation); return null;
  }),
  deleteAnimationClip: command('Remove a named clip from every joint, preserving original motion.', object({ name: stringId }),
    voidResult, (draft, args: { name: string }) => { deleteAnimationClip(draft, args.name); return null; }),
  addContainer: command('Add an empty module component or assembly container.', object({
    kind: { type: 'string', enum: ['module', 'assembly'] },
    parentId: stringId,
  }, ['kind']), idResult, (draft, args: { kind: 'module' | 'assembly'; parentId?: string }) =>
    addContainer(draft, args.kind, args.parentId)),
  addPreset: command('Add a procedural or hardware component.', object({
    preset: { type: 'string', enum: ['enclosure', 'connector', 'coolantPort', 'tab', 'fins', 'fastener', 'box', 'roundedBox', 'cylinder', 'cone', 'sphere', 'torus', 'plane', 'profile'] },
    parentId: stringId,
  }, ['preset']), idResult, (draft, args: { preset: PresetName; parentId?: string }) =>
    addPreset(draft, args.preset, args.parentId)),
  createJoint: command('Add a rigid hinge or slider beneath a parent.', object({
    parentId: stringId, settings: jointSettings,
  }), idResult, (draft, args: { parentId: string; settings: JointDefinition }) =>
    createJoint(draft, args.parentId, args.settings)),
  updateJoint: command('Change a joint axis, motion, limits, rest pose and optional timed keyframes together.', object({
    id: stringId, settings: jointSettings,
  }), voidResult, (draft, args: { id: string; settings: JointDefinition }) => {
    updateJoint(draft, args.id, args.settings); return null;
  }),
  setJointLimits: command('Change a joint range; the rest pose must remain inside it.', object({
    id: stringId, limits: object({ min: numberValue, max: numberValue }),
  }), voidResult, (draft, args: { id: string; limits: JointDefinition['limits'] }) => {
    setJointLimits(draft, args.id, args.limits); return null;
  }),
  setJointPose: command('Set the authored static rest pose of a joint.', object({
    id: stringId, value: numberValue,
  }), voidResult, (draft, args: { id: string; value: number }) => {
    setJointPose(draft, args.id, args.value); return null;
  }),
  setJointDuration: command('Set per-joint seconds (0.1–120) and proportionally retime authored keys in one undo step.', object({
    id: stringId, duration: { type: 'number', minimum: MIN_JOINT_DURATION, maximum: MAX_JOINT_DURATION },
  }), voidResult, (draft, args: { id: string; duration: number }) => {
    setJointDuration(draft, args.id, args.duration); return null;
  }),
  setJointKeyframes: command("Author joint keyframes in seconds from zero to this joint's duration; optional easeInOut per segment.", object({
    id: stringId, keyframes: jointKeyframes,
  }), voidResult, (draft, args: { id: string; keyframes: JointKeyframe[] }) => {
    setJointKeyframes(draft, args.id, args.keyframes); return null;
  }),
  clearJointKeyframes: command('Return a joint to its minimum-to-maximum sweep over its current duration.', object({ id: stringId }),
    voidResult, (draft, args: { id: string }) => { clearJointKeyframes(draft, args.id); return null; }),
  bindSkin: command('Bind an editable mesh to ordered ancestor joints and assign initial segment weights at the current pose.', object({
    objectId: stringId, jointIds: { type: 'array', items: stringId, minItems: 1, maxItems: MAX_SKIN_JOINTS },
  }), voidResult, (draft, args: { objectId: string; jointIds: string[] }) => {
    bindSkin(draft, args.objectId, args.jointIds); return null;
  }),
  rebindSkin: command('Explicitly capture new inverse bind matrices from the current joint pose.', object({ objectId: stringId }),
    voidResult, (draft, args: { objectId: string }) => { rebindSkin(draft, args.objectId); return null; }),
  setSkinVertexWeights: command('Set 1–4 normalized joint weights on one canonical vertex of a bound mesh.', object({
    objectId: stringId, vertexId: stringId, influences: skinInfluences,
  }), voidResult, (draft, args: { objectId: string; vertexId: string;
    influences: { jointId: string; weight: number }[] }) => {
    setSkinVertexWeights(draft, args.objectId, args.vertexId, args.influences); return null;
  }),
  clearSkin: command('Remove the binding and restore ordinary editable geometry.', object({ objectId: stringId }),
    voidResult, (draft, args: { objectId: string }) => { clearSkin(draft, args.objectId); return null; }),
  createBone: command('Create a 3-DOF character bone under a module, assembly, or parent bone with unique skeleton-scoped name.', object({
    parentId: stringId, name: stringValue, position: vector3, rotation: quaternion, scale: vector3, attachment: booleanValue,
  }, ['parentId', 'name']), idResult, (draft, args: { parentId: string; name: string; position?: Vec3; rotation?: Quat; scale?: Vec3; attachment?: boolean }) =>
    createBone(draft, args.parentId, args.name, args)),
  createHumanoidSkeleton: command('Create a 24-bone crowd biped skeleton (+Y up, +Z forward, feet at Y=0) with attachment sockets.', object({
    containerId: stringId,
  }), object({ rootBoneId: stringId, bonesByName: { type: 'object', properties: {}, additionalProperties: stringId } }),
    (draft, args: { containerId: string }) => createHumanoidSkeleton(draft, args.containerId)),
  setBonePose: command('Pose a bone local TRS without altering its rest/bind transform.', object({
    boneId: stringId, pose: partialTransform,
  }), voidResult, (draft, args: { boneId: string; pose: Partial<Transform> }) => {
    setBonePose(draft, args.boneId, args.pose); return null;
  }),
  clearBonePose: command('Reset a single bone back to its rest transform.', object({ boneId: stringId }),
    voidResult, (draft, args: { boneId: string }) => { clearBonePose(draft, args.boneId); return null; }),
  resetSkeletonPose: command('Reset every bone in a character skeleton to its rest transform.', object({ skeletonRootId: stringId }),
    voidResult, (draft, args: { skeletonRootId: string }) => { resetSkeletonPose(draft, args.skeletonRootId); return null; }),
  applySkeletonPoseAsRest: command('Commit posed bone TRS values into rest transforms.', object({ skeletonRootId: stringId }),
    voidResult, (draft, args: { skeletonRootId: string }) => { applySkeletonPoseAsRest(draft, args.skeletonRootId); return null; }),
  bindCharacterSkin: command('Bind a sibling editable mesh to a character skeleton root bone and compute multi-bone auto-weights.', object({
    objectId: stringId, skeletonRootId: stringId,
  }), voidResult, (draft, args: { objectId: string; skeletonRootId: string }) => {
    bindCharacterSkin(draft, args.objectId, args.skeletonRootId); return null;
  }),
  autoWeightSkin: command('Recompute automatic proximity weights across non-attachment bones.', object({
    objectId: stringId, falloff: { type: 'number', minimum: 0.1, maximum: 16 },
  }, ['objectId']), voidResult, (draft, args: { objectId: string; falloff?: number }) => {
    autoWeightSkin(draft, args.objectId, { falloff: args.falloff }); return null;
  }),
  paintSkinWeights: command('Apply a radial add, subtract, or smooth weight brush dab to a bound mesh.', object({
    objectId: stringId, boneId: stringId, mode: { type: 'string', enum: ['add', 'subtract', 'smooth'] },
    centerWorld: vector3, radiusMeters: positive, strength: { type: 'number', minimum: 0.001, maximum: 1 },
  }), { type: 'integer', minimum: 0 }, (draft, args: { objectId: string } & PaintSkinWeightsOptions) => {
    const { objectId, ...options } = args;
    return paintSkinWeights(draft, objectId, options);
  }),
  limitSkinInfluences: command('Reduce every vertex of a bound mesh to at most N (1–4) influences and renormalize.', object({
    objectId: stringId, maxInfluences: { type: 'integer', minimum: 1, maximum: 4 },
  }), voidResult, (draft, args: { objectId: string; maxInfluences: 1 | 2 | 3 | 4 }) => {
    limitSkinInfluences(draft, args.objectId, args.maxInfluences); return null;
  }),
  pruneSkinWeights: command('Zero weights below threshold on a bound mesh and renormalize.', object({
    objectId: stringId, threshold: { type: 'number', minimum: 0.0001, maximum: 0.99 },
  }), voidResult, (draft, args: { objectId: string; threshold: number }) => {
    pruneSkinWeights(draft, args.objectId, args.threshold); return null;
  }),
  mirrorSkinWeights: command('Mirror bound vertex weights across X=0 mapping left/right bone names.', object({
    objectId: stringId, direction: { type: 'string', enum: ['l-to-r', 'r-to-l'] },
  }, ['objectId']), { type: 'integer', minimum: 0 }, (draft, args: { objectId: string; direction?: 'l-to-r' | 'r-to-l' }) =>
    mirrorSkinWeights(draft, args.objectId, args.direction)),
  setMeshFaceTintRegion: command('Assign or clear crowd tint mask region (COLOR_0) on editable mesh faces.', object({
    objectId: stringId, faceIds: stringIds, region: { type: 'string', enum: [...TINT_REGIONS] },
  }, ['objectId', 'faceIds']), voidResult, (draft, args: { objectId: string; faceIds: string[]; region?: TintRegion }) => {
    setMeshFaceTintRegion(draft, args.objectId, args.faceIds, args.region); return null;
  }),
  setMorphTarget: command('Create or replace a named blend shape (glTF morph target) as sparse mesh-local vertex deltas in metres; zero deltas are dropped.', object({
    objectId: stringId, name: { type: 'string', minLength: 1, maxLength: MAX_MORPH_TARGET_NAME },
    offsets: { type: 'array', maxItems: 8192, items: object({ vertexId: stringId, delta: vector3 }, ['vertexId', 'delta']) },
  }, ['objectId', 'name', 'offsets']), voidResult, (draft, args: { objectId: string; name: string; offsets: MorphTarget['offsets'] }) => {
    setMorphTarget(draft, args.objectId, args.name, args.offsets); return null;
  }),
  removeMorphTarget: command('Remove a named blend shape from an editable mesh.', object({
    objectId: stringId, name: stringId,
  }, ['objectId', 'name']), voidResult, (draft, args: { objectId: string; name: string }) => {
    removeMorphTarget(draft, args.objectId, args.name); return null;
  }),
  upsertCharacterClip: command('Create or update a TRS character bone animation clip with loop and strideMeters metadata.', object({
    clip: characterClipSchema,
  }), idResult, (draft, args: { clip: Omit<CharacterClip, 'id'> & { id?: string } }) => upsertCharacterClip(draft, args.clip)),
  deleteCharacterClip: command('Delete a character animation clip.', object({ clipId: stringId }),
    voidResult, (draft, args: { clipId: string }) => { deleteCharacterClip(draft, args.clipId); return null; }),
  captureCharacterKeyframe: command('Capture posed TRS keyframes on one or all bones of a character clip at time t.', object({
    clipId: stringId, time: positive, boneIds: stringIds,
  }, ['clipId', 'time']), voidResult, (draft, args: { clipId: string; time: number; boneIds?: string[] }) => {
    captureCharacterKeyframe(draft, args.clipId, args.time, args.boneIds); return null;
  }),
  duplicateObject: command('Duplicate a subtree with fresh semantic IDs. Shared resources by default; independent explicitly copies geometry/materials. Parameters intentionally retain their bindings.', object({
    id: stringId, resources: { type: 'string', enum: ['shared', 'independent'] },
  }, ['id']), idResult, (draft, args: { id: string; resources?: 'shared' | 'independent' }) => {
    const id = duplicateObject(draft, args.id);
    if (args.resources === 'independent') makeUnique(draft, id);
    return id;
  }),
  deleteObject: command('Delete an object subtree.', object({ id: stringId }),
    voidResult, (draft, args: { id: string }) => { deleteObject(draft, args.id); return null; }),
  reparentObject: command('Reparent while preserving the current rest-pose world placement.', object({
    id: stringId, parentId: { anyOf: [stringId, { type: 'null' }] },
  }), voidResult, (draft, args: { id: string; parentId: string | null }) => {
    reparentObject(draft, args.id, args.parentId); return null;
  }),
  groupObjects: command('Group sibling objects in one assembly.', object({
    ids: { type: 'array', items: stringId, minItems: 1 },
  }), idResult, (draft, args: { ids: string[] }) => groupObjects(draft, args.ids)),
  ungroupObject: command('Ungroup an assembly.', object({ id: stringId }),
    voidResult, (draft, args: { id: string }) => { ungroupObject(draft, args.id); return null; }),
  makeUnique: command('Isolate explicit subtree resources: all (default), geometry only, or body material only. Material scope preserves geometry/images and face-specific finishes.', object({
    id: stringId, scope: { type: 'string', enum: ['all', 'geometry', 'material'] },
  }, ['id']), voidResult, (draft, args: { id: string; scope?: 'all' | 'geometry' | 'material' }) => { makeUnique(draft, args.id, args.scope); return null; }),
  setReferenceCanvas: command('Create/update a native-only placed reference canvas. Plane/size/offset are frame-local meters. Face references are snapshots, not associative projection. Guides never export as geometry.',
    jsonSchema(z.object({ canvas: referenceCanvasInput }).strict()), idResult,
    (draft, args: { canvas: ReferenceCanvas }) => setReferenceCanvas(draft, args.canvas)),
  calibrateReferenceCanvas: command('Calibrate a canvas with two normalized image points and known world distance in meters. Uniformly scales both image axes; one Undo step.',
    jsonSchema(z.object({ canvasId: z.string().min(1), calibration: canvasCalibrationInput }).strict()), voidResult,
    (draft, args: { canvasId: string; calibration: NonNullable<ReferenceCanvas['calibration']> }) => { calibrateReferenceCanvas(draft, args.canvasId, args.calibration); return null; }),
  removeReferenceCanvas: command('Remove a native-only reference guide without deleting its original image or model geometry.',
    object({ canvasId: stringId }), voidResult, (draft, args: { canvasId: string }) => { removeReferenceCanvas(draft, args.canvasId); return null; }),
  createImageLabel: command('Create an exportable PNG/JPEG decal/text label on an explicit plane with size and normal offset. Requires an imported asset and a non-mesh parent frame; no geometric text/emboss.',
    jsonSchema(z.object({ assetId: z.string().min(1), label: imageLabelInput }).strict()), idResult,
    (draft, args: { assetId: string; label: ImageLabel }) => createImageLabel(draft, args.assetId, args.label)),
  renameObject: command('Rename an unlocked object without changing its identity.', object({ id: stringId, name: stringValue }),
    voidResult, (draft, args: { id: string; name: string }) => {
      unlockedObjectById(draft, args.id).name = args.name; return null;
    }),
  setObjectTransform: command('Set the local transform or zero-motion joint pivot frame.', object({
    id: stringId, transform,
  }), voidResult, (draft, args: { id: string; transform: Transform }) => {
    unlockedObjectById(draft, args.id).transform = cloneDocument(args.transform); return null;
  }),
  setObjectVisibility: command('Hide or show an object in the editor; export inclusion is separate.', object({
    id: stringId, visible: booleanValue,
  }), voidResult, (draft, args: { id: string; visible: boolean }) => {
    unlockedObjectById(draft, args.id).visible = args.visible; return null;
  }),
  setExportIncluded: command('Include or exclude an object subtree in the GLB.', object({
    id: stringId, included: booleanValue,
  }), voidResult, (draft, args: { id: string; included: boolean }) => {
    unlockedObjectById(draft, args.id).exportIncluded = args.included; return null;
  }),
  createMaterial: command('Create a standard PBR material.', object({
    name: stringId, color: { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' }, metalness: { type: 'number', minimum: 0, maximum: 1 },
  }, ['name', 'color']), idResult, (draft, args: { name: string; color: string; metalness?: number }) => {
    const material = createMaterial(args.name, args.color, args.metalness);
    draft.materialsById[material.id] = material; return material.id;
  }),
  updateMaterial: command('Change PBR properties on a material shared by its users.', object({
    id: stringId,
    changes: object({
      name: stringValue, color: { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' },
      roughness: { type: 'number', minimum: 0, maximum: 1 },
      metalness: { type: 'number', minimum: 0, maximum: 1 }, flatShading: booleanValue,
      normalFlipY: booleanValue, textureRepeat: vector2, textureOffset: vector2, textureRotation: numberValue,
    }, []),
  }), voidResult, (draft, args: { id: string; changes: Pick<Partial<MaterialDefinition>,
    'name' | 'color' | 'roughness' | 'metalness' | 'flatShading' | 'normalFlipY' |
    'textureRepeat' | 'textureOffset' | 'textureRotation'> }) => {
    if (!owns(draft.materialsById, args.id)) throw new Error(`Material "${args.id}" does not exist.`);
    Object.assign(draft.materialsById[args.id], args.changes); return null;
  }),
  setMaterialTexture: command('Assign or clear a texture on an existing PBR material.', object({
    materialId: stringId, slot: { type: 'string', enum: ['baseColor', 'normal'] },
    assetId: { anyOf: [stringId, { type: 'null' }] },
  }), voidResult, (draft, args: { materialId: string; slot: AgentImageSlot; assetId: string | null }) => {
    if (!owns(draft.materialsById, args.materialId)) throw new Error(`Material "${args.materialId}" does not exist.`);
    if (args.assetId !== null && !owns(draft.assetsById, args.assetId)) throw new Error(`Asset "${args.assetId}" does not exist.`);
    const key = args.slot === 'baseColor' ? 'baseColorAssetId' : 'normalAssetId';
    if (args.assetId === null) delete draft.materialsById[args.materialId][key];
    else draft.materialsById[args.materialId][key] = args.assetId;
    return null;
  }),
  setObjectMaterial: command('Assign an existing material to an unlocked mesh.', object({
    id: stringId, materialId: stringId,
  }), voidResult, (draft, args: { id: string; materialId: string }) => {
    const target = unlockedObjectById(draft, args.id);
    if (target.kind !== 'mesh' || !owns(draft.materialsById, args.materialId)) throw new Error('Assign an existing material to a leaf mesh.');
    target.materialId = args.materialId; return null;
  }),
  setPrimitiveDimensions: command('Resize a unique primitive source in meters.', object({
    id: stringId, dimensions: vector3,
  }), voidResult, (draft, args: { id: string; dimensions: Vec3 }) => {
    const target = unlockedObjectById(draft, args.id);
    if (target.kind !== 'mesh' || !target.sourceId) throw new Error('Select a primitive mesh.');
    requireUniqueSource(draft, args.id);
    const source = draft.geometrySourcesById[target.sourceId];
    if (source.type !== 'primitive') throw new Error('This mesh is no longer a primitive source.');
    source.dimensions = [...args.dimensions]; return null;
  }),
  setConnectorDesignation: command('Change a connector designation without changing its ID.', object({
    id: stringId, designation: stringValue,
  }), voidResult, (draft, args: { id: string; designation: string }) => {
    const target = unlockedObjectById(draft, args.id);
    if (!target.connector) throw new Error('Select a connector.');
    target.connector.designation = args.designation; return null;
  }),
  setConnectionOrigin: command('Set the connector-local attachment frame.', object({
    id: stringId, origin,
  }), voidResult, (draft, args: { id: string; origin: ConnectionOrigin }) => {
    const target = unlockedObjectById(draft, args.id);
    if (!target.connector) throw new Error('Select a connector.');
    target.connector.connectionOrigin = cloneDocument(args.origin); return null;
  }),
  setCoolantPort: command('Set a coolant port identity and local hose-exit position/normal. Non-zero normals are normalized; no electrical cavities.', object({
    id: stringId, designation: stringValue, partNumber: stringValue, position: vector3, direction: vector3,
  }, ['id']), voidResult, (draft, args: CoolantPortOptions & { id: string }) => {
    setCoolantPort(draft, args.id, args); return null;
  }),
  generatePointGrid: command('Generate logical cavities, preserving matching labels and identities.', object({
    connectorObjectId: stringId, options: pointGrid,
  }), objectResult, (draft, args: { connectorObjectId: string; options: PointGridOptions }) =>
    generatePointGrid(draft, args.connectorObjectId, args.options)),
  updateConnectorHousing: command('Resize the connector managed shell without moving its origin.', object({
    connectorId: stringId, config: housing,
  }), voidResult, (draft, args: { connectorId: string; config: Omit<ConnectorHousing, 'shapeSignature'> }) => {
    updateConnectorHousing(draft, args.connectorId, args.config); return null;
  }),
  setConnectorHousingColor: command('Isolate and recolor a managed connector housing.', object({
    connectorId: stringId, color: { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' },
  }), voidResult, (draft, args: { connectorId: string; color: string }) => {
    setConnectorHousingColor(draft, args.connectorId, args.color); return null;
  }),
  convertToEditable: command('Convert a leaf primitive or bounded result into an editable mesh.', object({
    objectId: stringId,
  }), idResult, (draft, args: { objectId: string }) => convertToEditable(draft, args.objectId)),
  moveMeshVertices: command('Move selected canonical mesh vertices by a local-meter delta.', object({
    objectId: stringId, vertexIds: stringIds, delta: vector3,
  }), objectResult, (draft, args: { objectId: string; vertexIds: string[]; delta: Vec3 }) =>
    moveMeshVertices(draft, args.objectId, args.vertexIds, args.delta)),
  extrudeMeshFace: command('Extrude one supported face along its normal.', object({
    objectId: stringId, faceId: stringId, distance: numberValue,
  }), objectResult, (draft, args: { objectId: string; faceId: string; distance: number }) =>
    extrudeMeshFace(draft, args.objectId, args.faceId, args.distance)),
  bakeMeshScale: command('Bake leaf scale into an editable mesh.', object({ objectId: stringId }),
    voidResult, (draft, args: { objectId: string }) => { bakeMeshScale(draft, args.objectId); return null; }),
  setMeshFaceMaterial: command('Assign or clear a polygon face material.', object({
    objectId: stringId, faceId: stringId, materialId: stringId,
  }, ['objectId', 'faceId']), voidResult, (draft, args: { objectId: string; faceId: string; materialId?: string }) => {
    setMeshFaceMaterial(draft, args.objectId, args.faceId, args.materialId); return null;
  }),
  setCadFaceMaterial: command('Assign existing material to logical native surfaces, or omit materialId to restore body default. Copy-on-write placement; native geometry and shared materials unchanged.', object({
    objectId: stringId, faceIds: stringIds, materialId: stringId,
  }, ['objectId', 'faceIds']), voidResult, (draft, args: { objectId: string; faceIds: string[]; materialId?: string }) => {
    setCadFaceMaterial(draft, args.objectId, args.faceIds, args.materialId); return null;
  }),
  setCadExportDetail: command('Save independent per-body export detail, or omit detail to follow display. Meters/radians; does not retessellate display or change native geometry.', object({
    objectId: stringId, detail: object({ tolerance: numberValue, angularTolerance: numberValue }),
  }, ['objectId']), voidResult, (draft, args: { objectId: string; detail?: CadDetail }) => {
    setCadExportDetail(draft, args.objectId, args.detail); return null;
  }),
  clearCadAppearanceDiagnostics: command('Explicitly acknowledge lost surface finish warnings after reassignment or accepting body default. Does not choose replacement surfaces.', object({
    objectId: stringId,
  }), voidResult, (draft, args: { objectId: string }) => { clearCadAppearanceDiagnostics(draft, args.objectId); return null; }),
  addBooleanOperation: command('Add a supported retained axis-aligned box cut or union.', object({
    objectId: stringId, options: booleanOptions,
  }), idResult, (draft, args: { objectId: string; options: BooleanOperationOptions }) =>
    addBooleanOperation(draft, args.objectId, args.options)),
  updateBooleanOperation: command('Change the latest retained box operation.', object({
    objectId: stringId, options: booleanOptions,
  }), voidResult, (draft, args: { objectId: string; options: BooleanOperationOptions }) => {
    updateBooleanOperation(draft, args.objectId, args.options); return null;
  }),
  convertBooleanToEditable: command('Materialize a bounded boolean result.', object({ objectId: stringId }),
    idResult, (draft, args: { objectId: string }) => convertBooleanToEditable(draft, args.objectId)),
  setMeshProfile: command('Replace a profile outline and its dimensions.', object({
    objectId: stringId, points: { type: 'array', items: { type: 'array', items: numberValue, minItems: 2, maxItems: 2 }, minItems: 3 },
    dimensions: vector3,
  }), voidResult, (draft, args: { objectId: string; points: [number, number][]; dimensions: Vec3 }) => {
    setMeshProfile(draft, args.objectId, args.points, args.dimensions); return null;
  }),
  reprojectMeshUvs: command('Replace selected mesh corner UVs using a planar or box projection.', object({
    objectId: stringId, options: uvOptions,
  }), voidResult, (draft, args: { objectId: string; options: UvProjectionOptions }) => {
    reprojectMeshUvs(draft, args.objectId, args.options); return null;
  }),
  setMeshEdgesHard: command('Set persistent sharp or smooth flags on mesh edges.', object({
    objectId: stringId, edgeIds: stringIds, hard: booleanValue,
  }), voidResult, (draft, args: { objectId: string; edgeIds: string[]; hard: boolean }) => {
    setMeshEdgesHard(draft, args.objectId, args.edgeIds, args.hard); return null;
  }),
  precisionMove: command('Translate or align 1-128 selected objects as a rigid group. Meters; local axes use the last object frame. Align straight edges or planar faces with the smallest rotation about a world pivot, optionally matching points afterward. InspectMoveAnchors supplies exact logical snaps. No CAD rebuild.', jsonSchema(precisionMoveInput),
    object({ delta: vector3, objectIds: stringIds }), (draft, args: PrecisionMoveArgs) => {
      const result = applyPrecisionMove(draft, args);
      return { delta: result.delta, objectIds: result.placements.map(placement => placement.objectId) };
    }),
  snapCoincidentFeatures: command('Snap mesh vertices so faces become exactly coplanar, edges colinear and vertices coincident with stationary bodies. Picked: one source feature onto one destination feature. Auto: every moving-body vertex within tolerance (metres, max 0.001) snaps to the nearest stationary vertex, then edge, then face plane. Stationary bodies are never modified. Use before mesh Solid Booleans that fail with PRECISION near-coplanar errors. Picked needs feature, source, target; auto needs movingObjectIds, stationaryObjectIds, tolerance.',
    jsonSchema(featureSnapParameters), object({
      moved: { type: 'integer', minimum: 0 }, maxDisplacement: positive, splitFaces: { type: 'integer', minimum: 0 }, objectIds: stringIds,
      counts: object({ face: { type: 'integer', minimum: 0 }, edge: { type: 'integer', minimum: 0 }, vertex: { type: 'integer', minimum: 0 } }),
    }), (draft, args: FeatureSnapArgs) => {
      const { moves, counts, maxDisplacement, splitFaces } = applyFeatureSnap(draft, featureSnapInput.parse(args));
      return { moved: moves.length, counts, maxDisplacement, splitFaces, objectIds: [...new Set(moves.map(move => move.objectId))] };
    }, args => {
      if (featureSnapInput.safeParse(args).success) return;
      const picked = (args as { kind?: unknown }).kind === 'picked', kind = picked ? 'picked' : 'auto';
      const extra = (picked ? ['movingObjectIds', 'stationaryObjectIds', 'tolerance'] : ['feature', 'source', 'target']).filter(key => Object.hasOwn(args as object, key));
      throw new Error(extra.length ? `Invalid arguments: ${kind} takes no ${picked ? 'auto' : 'picked'}-only fields (${extra.join(', ')}).` :
        `Invalid arguments: ${picked ? 'picked requires feature, source, target' : 'auto requires movingObjectIds, stationaryObjectIds, tolerance'}.`);
    }),
  snapObjectToAnchor: command('Translate one object from its source mesh anchor to a target anchor.', object({
    source: anchor, target: anchor,
    axes: { type: 'array', items: booleanValue, minItems: 3, maxItems: 3 },
  }, ['source', 'target']), voidResult, (draft, args: {
    source: MeshAnchor; target: MeshAnchor; axes?: [boolean, boolean, boolean];
  }) => { snapObjectToAnchor(draft, args.source, args.target, args.axes); return null; }),
  mirrorObjectCopy: command('Mirror an unrigged subtree into a fresh-ID positive-scale copy.', object({
    objectId: stringId, axis: { type: 'string', enum: ['x', 'y', 'z'] }, offset: numberValue,
  }, ['objectId', 'axis']), idResult, (draft, args: { objectId: string; axis: 'x' | 'y' | 'z'; offset?: number }) =>
    mirrorObjectCopy(draft, args.objectId, args.axis, args.offset)),
  cutMeshLoop: command('Insert one supported complete quad-strip cut.', object({
    objectId: stringId, seedEdgeId: stringId, fraction: numberValue,
  }), objectResult, (draft, args: { objectId: string; seedEdgeId: string; fraction: number }) =>
    cutMeshLoop(draft, args.objectId, args.seedEdgeId, args.fraction)),
  transformMeshLoop: command('Transform a connected loop in its local frame.', object({
    objectId: stringId, vertexIds: stringIds, options: loopOptions,
  }), objectResult, (draft, args: { objectId: string; vertexIds: string[]; options: LoopTransformOptions }) =>
    transformMeshLoop(draft, args.objectId, args.vertexIds, args.options)),
  bevelMeshEdge: command('Bevel one convex mesh crease with equal-face-setback width.', object({
    objectId: stringId, edgeId: stringId, width: positive,
  }), objectResult, (draft, args: { objectId: string; edgeId: string; width: number }) =>
    bevelMeshEdge(draft, args.objectId, args.edgeId, args.width)),
  bevelMeshEdges: command('Atomically bevel convex mesh creases, including adjacent edges, with planar miters.', object({
    objectId: stringId, edgeIds: stringIds, width: positive,
  }), objectResult, (draft, args: { objectId: string; edgeIds: string[]; width: number }) =>
    bevelMeshEdges(draft, args.objectId, args.edgeIds, args.width)),
} satisfies Record<string, Command<never, unknown>>;

export type AgentCommandName = keyof typeof commands;
export type AgentArguments<K extends AgentCommandName> = (typeof commands)[K] extends Command<infer A, unknown> ? A : never;
export type AgentCommandResult<K extends AgentCommandName> = ReturnType<(typeof commands)[K]['apply']>;
export interface AgentStep { operation: string; args: unknown }

const objectTargets = {
  createMechanism: 'definition.rootId',
  upsertCharacterClip: 'clip.skeletonRootId',
  addContainer: 'parentId', addPreset: 'parentId', createJoint: 'parentId', updateJoint: 'id', setJointLimits: 'id', setJointPose: 'id',
  setJointDuration: 'id', setJointKeyframes: 'id', clearJointKeyframes: 'id',
  setJointAnimation: 'id',
  bindSkin: 'objectId', bindCharacterSkin: 'objectId', rebindSkin: 'objectId', setSkinVertexWeights: 'objectId', clearSkin: 'objectId',
  autoWeightSkin: 'objectId', paintSkinWeights: 'objectId', limitSkinInfluences: 'objectId', pruneSkinWeights: 'objectId', mirrorSkinWeights: 'objectId',
  setMeshFaceTintRegion: 'objectId', setMorphTarget: 'objectId', removeMorphTarget: 'objectId',
  createBone: 'parentId', createHumanoidSkeleton: 'containerId', setBonePose: 'boneId', clearBonePose: 'boneId',
  resetSkeletonPose: 'skeletonRootId', applySkeletonPoseAsRest: 'skeletonRootId',
  duplicateObject: 'id', deleteObject: 'id', reparentObject: 'id', groupObjects: 'ids',
  ungroupObject: 'id', makeUnique: 'id', renameObject: 'id', setObjectTransform: 'id',
  setObjectVisibility: 'id', setExportIncluded: 'id', setObjectMaterial: 'id',
  setPrimitiveDimensions: 'id', setConnectorDesignation: 'id', setConnectionOrigin: 'id', setCoolantPort: 'id',
  generatePointGrid: 'connectorObjectId', updateConnectorHousing: 'connectorId', setConnectorHousingColor: 'connectorId',
  convertToEditable: 'objectId', moveMeshVertices: 'objectId', extrudeMeshFace: 'objectId',
  bakeMeshScale: 'objectId', setMeshFaceMaterial: 'objectId', setCadFaceMaterial: 'objectId', setCadExportDetail: 'objectId', clearCadAppearanceDiagnostics: 'objectId', addBooleanOperation: 'objectId',
  updateBooleanOperation: 'objectId', convertBooleanToEditable: 'objectId', setMeshProfile: 'objectId',
  reprojectMeshUvs: 'objectId', setMeshEdgesHard: 'objectId', snapObjectToAnchor: 'source.objectId', precisionMove: 'objectIds',
  snapCoincidentFeatures: 'movingObjectIds OR source.objectId', mirrorObjectCopy: 'objectId', cutMeshLoop: 'objectId', transformMeshLoop: 'objectId', bevelMeshEdge: 'objectId', bevelMeshEdges: 'objectId',
} as const satisfies Partial<Record<AgentCommandName, string>>;

const parents: readonly SceneObject['kind'][] = ['module', 'assembly', 'connector', 'joint', 'bone'];
const meshes: readonly SceneObject['kind'][] = ['mesh'];
const connectors: readonly SceneObject['kind'][] = ['connector'];
const joints: readonly SceneObject['kind'][] = ['joint'];
const bones: readonly SceneObject['kind'][] = ['bone'];
const targetKinds: Partial<Record<AgentCommandName, readonly SceneObject['kind'][]>> = {
  createMechanism: ['module', 'assembly'],
  upsertCharacterClip: bones,
  createHumanoidSkeleton: ['module', 'assembly'],
  createBone: ['module', 'assembly', 'bone'],
  setBonePose: bones, clearBonePose: bones, resetSkeletonPose: bones, applySkeletonPoseAsRest: bones,
  addContainer: ['module', 'assembly'], addPreset: parents, createJoint: ['module', 'assembly', 'connector', 'joint'],
  updateJoint: joints, setJointLimits: joints, setJointPose: joints, setJointDuration: joints,
  setJointKeyframes: joints, clearJointKeyframes: joints,
  setJointAnimation: joints,
  bindSkin: meshes, bindCharacterSkin: meshes, rebindSkin: meshes, setSkinVertexWeights: meshes, clearSkin: meshes,
  autoWeightSkin: meshes, paintSkinWeights: meshes, limitSkinInfluences: meshes, pruneSkinWeights: meshes, mirrorSkinWeights: meshes,
  setMeshFaceTintRegion: meshes, setMorphTarget: meshes, removeMorphTarget: meshes,
  setObjectMaterial: meshes, setPrimitiveDimensions: meshes,
  setConnectorDesignation: connectors, setConnectionOrigin: connectors, setCoolantPort: connectors, generatePointGrid: connectors,
  updateConnectorHousing: connectors, setConnectorHousingColor: connectors,
  convertToEditable: meshes, moveMeshVertices: meshes, extrudeMeshFace: meshes,
  bakeMeshScale: meshes, setMeshFaceMaterial: meshes, setCadFaceMaterial: meshes, setCadExportDetail: meshes, clearCadAppearanceDiagnostics: meshes, addBooleanOperation: meshes,
  updateBooleanOperation: meshes, convertBooleanToEditable: meshes, setMeshProfile: meshes,
  reprojectMeshUvs: meshes, setMeshEdgesHard: meshes, snapObjectToAnchor: meshes, snapCoincidentFeatures: meshes,
  cutMeshLoop: meshes, transformMeshLoop: meshes, bevelMeshEdge: meshes, bevelMeshEdges: meshes,
};

const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);
const failure = (code: string, error: string, extras: Pick<Extract<AgentResult<never>, { ok: false }>, 'issues' | 'failedStep' | 'details'> = {}):
  Extract<AgentResult<never>, { ok: false }> => ({ ok: false, code, error, ...extras });
const success = <T>(result: T, revision: number): AgentResult<T> => ({ ok: true, result, revision });
const hasCommand = (name: string): name is AgentCommandName => Object.prototype.hasOwnProperty.call(commands, name);
const entryFor = (name: AgentCommandName): Command<unknown, unknown> =>
  commands[name] as Command<unknown, unknown>;

/** A prior step's JSON result can be addressed from a later step without committing intermediate history. */
function resolveStepReferences(value: unknown, results: unknown[], index: number): unknown {
  if (Array.isArray(value)) return value.map(item => resolveStepReferences(item, results, index));
  if (!value || typeof value !== 'object' || value instanceof Uint8Array) return value;
  const fields = value as Record<string, unknown>, keys = Object.keys(fields);
  if (keys.includes('$result')) {
    const reference = fields.$result;
    if (keys.length !== 1 || !Number.isSafeInteger(reference) || (reference as number) < 0 || (reference as number) >= index) {
      throw new Error(`Step ${index} has an invalid prior-result reference.`);
    }
    return cloneDocument(results[reference as number]);
  }
  return Object.fromEntries(keys.map(key => {
    if (['__proto__', 'prototype', 'constructor'].includes(key)) throw new Error(`Step ${index} contains an unsafe parameter key.`);
    return [key, resolveStepReferences(fields[key], results, index)];
  }));
}

function attachmentData(attachment: WorldAttachment): AgentAttachment {
  return {
    address: attachment.address, connectionType: attachment.connectionType,
    position: attachment.position.toArray(), rotation: attachment.rotation.toArray(),
    direction: attachment.direction.toArray(), up: attachment.up.toArray(),
  };
}

function validImageTarget(target: AgentImageTarget | undefined): boolean {
  return target === undefined || !!target && typeof target.materialId === 'string' &&
    target.materialId.length > 0 && (target.slot === 'baseColor' || target.slot === 'normal');
}

function imageSummary(asset: Asset): AgentImageSummary {
  const { id, filename, mimeType, width, height } = asset;
  return { id, filename, mimeType, width, height };
}

function detachedAsset(asset: Asset): Asset {
  return { ...asset, data: new Uint8Array(asset.data) };
}

function detachedProject(project: Project): Project {
  const copy = cloneDocument(project);
  for (const asset of Object.values(copy.assetsById)) asset.data = new Uint8Array(asset.data);
  return copy;
}

function capabilitySample(operation: AgentCommandName, project: Project, target: SceneObject): unknown {
  const id = target.id, source = target.sourceId ? project.geometrySourcesById[target.sourceId] : undefined;
  switch (operation) {
    case 'addPreset': return { parentId: id, preset: 'box' };
    case 'createJoint': return { parentId: id, settings: DEFAULT_JOINT };
    case 'updateJoint': return { id, settings: target.joint };
    case 'setJointLimits': return { id, limits: target.joint?.limits };
    case 'setJointPose': return { id, value: target.joint?.restValue };
    case 'clearJointKeyframes': return { id };
    case 'bindSkin': return { objectId: id, jointIds: ancestorJoints(project, id) };
    case 'renameObject': return { id, name: target.name };
    case 'setObjectTransform': return { id, transform: target.transform };
    case 'setObjectVisibility': return { id, visible: target.visible };
    case 'setExportIncluded': return { id, included: target.exportIncluded };
    case 'setObjectMaterial': return target.materialId ? { id, materialId: target.materialId } : undefined;
    case 'setPrimitiveDimensions': return {
      id, dimensions: source?.type === 'primitive' ? source.dimensions : [0.04, 0.03, 0.02],
    };
    case 'setConnectorDesignation': return { id, designation: target.connector?.designation };
    case 'setConnectionOrigin': return { id, origin: target.connector?.connectionOrigin };
    case 'setCoolantPort': return target.connector?.connectionType === 'coolant' ? {
      id, position: target.connector.connectionOrigin.position, direction: attachmentDirection(target.connector.connectionOrigin),
    } : undefined;
    case 'setConnectorHousingColor': return { connectorId: id, color: '#357bb8' };
    case 'setMeshProfile': return {
      objectId: id,
      points: source?.type === 'primitive' && source.primitive === 'profile' ? source.profile : [[0, 0], [1, 0], [0, 1]],
      dimensions: source?.type === 'primitive' ? source.dimensions : [0.04, 0.03, 0.02],
    };
    default: return undefined;
  }
}

/** A typed TypeScript facade and a JSON-command entry surface share the same command table. */
export class AgentSession {
  private readonly requests = new Map<string, AbortController>();
  private readonly exportPlans = new Map<string, {
    project: Project; revision: number; expires: number; rootId: string; requiresConfirmation: boolean;
    glbBytes: ArrayBuffer; sidecarBytes?: Uint8Array; report: ExportReport;
  }>();
  readonly modelingJobs: ModelingJobs;
  constructor(private readonly store: EditorStore = editorStore) {
    this.modelingJobs = new ModelingJobs(store, undefined,
      project => store === editorStore ? editorAutosave.flush() : persistAutosave(project), undefined, undefined,
      (rootId, revision, previousPlanId) => {
        if (previousPlanId) this.releaseExportPlan(previousPlanId);
        return this.prepareExport(rootId, { optimizeMeshes: false, cadQuality: { preset: 'native' } }, revision);
      });
  }
  modelingJob(value: unknown): AgentResult<unknown> {
    try {
      const args = modelingJobInput.parse(value), revision = this.store.getSnapshot().revision;
      switch (args.action) {
        case 'validate-plan': {
          const plan = readModelingPlan(args.plan);
          return success({ valid: true, jobId: plan.jobId, components: plan.instances.length,
            quality: plan.quality, budget: effectiveModelingBudget(plan), preflight: modelingPlanCost(plan),
            nativeKernelPreflight: 'Native features are structurally preflighted and kernel-validated at execution. Coarse mesh recipes are topology-validated/compiled during plan preflight; bytes require actual checkpoint export.' }, revision);
        }
        case 'create': return success(this.modelingJobs.create(args.plan, args.expectedRevision), revision);
        case 'inspect': return success(this.modelingJobs.summary(args.jobId, args.offset, args.limit), revision);
        case 'validate': return success(this.modelingJobs.validate(args.jobId), revision);
        default: {
          const result = this.modelingJobs.controlJob(args.jobId, args.action,
            'expectedRevision' in args ? args.expectedRevision : undefined, 'approve' in args ? args.approve : false);
          return success(result, this.store.getSnapshot().revision);
        }
      }
    } catch (error) { return failure('MODELING_JOB_REJECTED', errorText(error)); }
  }
  expandModelingRecipe(value: unknown): AgentResult<unknown> {
    try { return success(expandModelingRecipe(value), this.store.getSnapshot().revision); }
    catch (error) { return failure('MODELING_RECIPE_REJECTED', errorText(error)); }
  }
  get canEdit(): boolean { return this.store.canEdit; }
  inspectPartParameters(input:unknown):AgentResult<unknown> {
    const snapshot=this.store.getSnapshot();
    try { return success(inspectPart(snapshot.project,inspectPartInput.parse(input).objectId),snapshot.revision); }
    catch(error) { return failure('INVALID_PART',errorText(error),{details:{path:'objectId'}}); }
  }
  async createParametricPart(input:unknown,revision:number,signal?:AbortSignal):Promise<AgentResult<unknown>> {
    const snapshot=this.store.getSnapshot();
    if(snapshot.revision!==revision) return failure('STALE_REVISION','Inspect again before creating.');
    try {
      this.store.assertWritable();
      const {spec,dryRun}=createPartInput.parse(input);
      const {next,report}=await preparePartCreation(snapshot.project,spec,signal);
      if(signal?.aborted) return failure('CANCELLED','Creation cancelled.');
      if(this.store.getSnapshot().revision!==revision) return failure('STALE_REVISION','Inspect again before creating.');
      if(!dryRun) this.store.execute('Create parametric plate',draft=>Object.assign(draft,cloneDocument(next)));
      return success({...report,committed:!dryRun},this.store.getSnapshot().revision);
    } catch(error) {
      return failure(signal?.aborted?'CANCELLED':error instanceof PartError?error.code:'INVALID_PART',errorText(error),
        {details:{path:error instanceof PartError?error.path:'spec'}});
    }
  }
  async updatePartParameters(input:unknown,revision:number,signal?:AbortSignal):Promise<AgentResult<unknown>> {
    const snapshot=this.store.getSnapshot();
    if(snapshot.revision!==revision) return failure('STALE_REVISION','Inspect again before editing.');
    try {
      this.store.assertWritable();
      const {objectId,set,dryRun}=updatePartInput.parse(input);
      const {prepared,report}=await preparePartUpdate(snapshot.project,objectId,set,signal);
      if(signal?.aborted) return failure('CANCELLED','Edit cancelled.');
      if(this.store.getSnapshot().revision!==revision) return failure('STALE_REVISION','Inspect again before editing.');
      if(!dryRun) commitEngineeringEdit(this.store,prepared);
      return success({...report,committed:!dryRun},this.store.getSnapshot().revision);
    } catch(error) {
      return failure(signal?.aborted?'CANCELLED':error instanceof PartError?error.code:'INVALID_PARAMETER',errorText(error),
        {details:{objectId:(input as {objectId?:string})?.objectId,path:error instanceof PartError?error.path:'set'}});
    }
  }
  inspectEngineering(): AgentResult<EngineeringDefinition> {
    const snapshot = this.store.getSnapshot();
    return success(cloneDocument(engineeringDefinition(snapshot.project)), snapshot.revision);
  }
  evaluateEngineering(input: unknown): AgentResult<unknown> {
    const snapshot = this.store.getSnapshot();
    try {
      const { text, dimension } = evaluateEngineeringInput.parse(input);
      return success(evaluateExpression(text, dimension, parameterEnvironment(engineeringDefinition(snapshot.project))), snapshot.revision);
    } catch (error) { return failure('EXPRESSION_REJECTED', errorText(error)); }
  }
  async editEngineering(definition: EngineeringDefinition, expectedRevision: number, signal?: AbortSignal): Promise<AgentResult<{ committed: true; rebuiltBodies: number }>> {
    const snapshot = this.store.getSnapshot();
    if (!Number.isSafeInteger(expectedRevision) || snapshot.revision !== expectedRevision) return failure('STALE_REVISION', 'Read current parameters and revision before editing.');
    try {
      this.store.assertWritable();
      const input = editEngineeringInput.parse({ definition });
      const prepared = await prepareEngineeringEdit(snapshot.project, input.definition, signal);
      commitEngineeringEdit(this.store, prepared);
      return success({ committed: true, rebuiltBodies: prepared.rebuiltBodies }, this.store.getSnapshot().revision);
    } catch (error) { return failure(signal?.aborted ? 'CANCELLED' : this.store.getSnapshot().project !== snapshot.project ? 'STALE_REVISION' : 'ENGINEERING_REJECTED', errorText(error)); }
  }
  async solveSketch(input: unknown): Promise<AgentResult<unknown>> {
    const snapshot = this.store.getSnapshot();
    try {
      const { sketch, drag, requireFullyConstrained, requestId = newId() } = solveSketchInput.parse(input);
      for (const constraint of sketch.constraints ?? []) if ('expression' in constraint)
        constraint.expression = evaluateExpression(constraint.expression.text, constraint.kind === 'angle' ? 'angle' : 'length', parameterEnvironment(engineeringDefinition(snapshot.project)));
      return await this.withReadRequest<unknown>(requestId, async signal => {
        try {
          const result = await runSketchSolve(sketch, signal, drag);
          if (requireFullyConstrained && (!sketch.segments.length || result.degreesOfFreedom !== 0 || result.redundant.length || result.partiallyRedundant.length))
            return { ...failure('SKETCH_NOT_FULLY_CONSTRAINED', 'Resolve free dimensions and redundant constraints.'), details: { degreesOfFreedom: result.degreesOfFreedom, redundant: result.redundant, partiallyRedundant: result.partiallyRedundant } };
          if (this.store.getSnapshot().project !== snapshot.project) return failure('STALE_REVISION', 'Document changed during constraint solving; no geometry committed.');
          return success(result, snapshot.revision);
        } catch (error) { return { ...failure(signal.aborted ? 'CANCELLED' : 'CONSTRAINT_REJECTED', errorText(error)),
          ...(error instanceof ConstraintSolveError ? { details: { conflicts: error.conflicts } } : {}) }; }
      });
    } catch (error) { return failure('CONSTRAINT_REJECTED', errorText(error)); }
  }
  async measureBody(input: unknown): Promise<AgentResult<unknown>> {
    const snapshot = this.store.getSnapshot();
    try {
      const { objectId, requestId = newId() } = measureBodyInput.parse(input);
      return await this.withReadRequest<unknown>(requestId, async signal => {
        try {
          const result = await analyzeBody(snapshot.project, objectId, signal);
          if (this.store.getSnapshot().project !== snapshot.project) return failure('STALE_REVISION', 'Document changed during measurement; inspect and retry.');
          return success(result, snapshot.revision);
        } catch (error) { return failure(signal.aborted ? 'CANCELLED' : 'MEASUREMENT_REJECTED', errorText(error)); }
      });
    } catch (error) { return failure('MEASUREMENT_REJECTED', errorText(error)); }
  }
  inspectSketches(): AgentResult<unknown> {
    const snapshot = this.store.getSnapshot();
    return success(Object.values(snapshot.project.sketchesById).map(sketch => ({
      ...cloneDocument(sketch), dependents: sketchDependents(snapshot.project, sketch.id),
      units: 'meters', ownership: 'organizational; declared recipe frame unchanged',
    })), snapshot.revision);
  }
  async finishSketch(geometry: SketchGeometry, name: string, expectedRevision: number, ownerId: string | null = null): Promise<AgentResult<unknown>> {
    if (!Number.isSafeInteger(expectedRevision) || this.store.getSnapshot().revision !== expectedRevision) return failure('STALE_REVISION', 'Read the current project before finishing a sketch.');
    try {
      const input = finishSketchInput.parse({ geometry, name, ownerId });
      let sketchId = '';
      this.store.execute('Finish saved sketch', project => { sketchId = finishSavedSketch(project, input.geometry, input.name, input.ownerId); });
      return success({ committed: true, sketchId }, this.store.getSnapshot().revision);
    } catch (error) { return failure('SKETCH_REJECTED', errorText(error)); }
  }
  async editSavedSketch(sketchId: string, geometry: SketchGeometry, name: string, expectedRevision: number, signal?: AbortSignal): Promise<AgentResult<unknown>> {
    const snapshot = this.store.getSnapshot();
    if (!Number.isSafeInteger(expectedRevision) || snapshot.revision !== expectedRevision) return failure('STALE_REVISION', 'Read the current project before editing a sketch.');
    try {
      this.store.assertWritable();
      const input = editSavedSketchInput.parse({ sketchId, geometry, name });
      const prepared = await prepareSketchEdit(snapshot.project, input.sketchId, input.geometry, input.name, signal);
      commitSketchEdit(this.store, prepared);
      return success({ committed: true, sketchId, dependents: prepared.dependents }, this.store.getSnapshot().revision);
    } catch (error) { return failure(signal?.aborted ? 'CANCELLED' : this.store.getSnapshot().project !== snapshot.project ? 'STALE_REVISION' : 'SKETCH_REJECTED', errorText(error)); }
  }
  async discardSketch(sketchId: string, expectedRevision: number): Promise<AgentResult<unknown>> {
    if (!Number.isSafeInteger(expectedRevision) || this.store.getSnapshot().revision !== expectedRevision) return failure('STALE_REVISION', 'Read the current project before discarding a sketch.');
    try {
      this.store.execute('Discard saved sketch', project => discardSavedSketch(project, sketchId));
      return success({ committed: true, sketchId }, this.store.getSnapshot().revision);
    } catch (error) { return failure('SKETCH_REJECTED', errorText(error)); }
  }
  listInterfaceCapabilities(): CapabilityDescriptor[] {
    return [
      { operation:'inspectPartParameters', description:'Inspect local part parameters.', parameters:jsonSchema(inspectPartInput) },
      { operation: 'inspectEngineering', description: 'Read native parameter definitions, stored expressions/references/canonical values and explicit feature bindings (introduced in schema 12).', parameters: object({}) },
      { operation: 'evaluateEngineering', description: 'Read-only bounded arithmetic/unit/named-parameter evaluation. Canonical m/rad, bare mm/degrees; dimensional and undefined-name errors are explicit.', parameters: jsonSchema(evaluateEngineeringInput) },
      { operation: 'solveSketch', description: 'Read-only exact line/arc draft solve in a cancellable PlaneGCS worker. Both constraint batches, DOF/redundancy, 100 iterations/five seconds, 10 nm/1e-7 rad verification. Does not publish a draft or native change.', parameters: jsonSchema(solveSketchInput) },
      { operation: 'measureBody', description: 'Read-only rest-world bounds, area, volume and logical face/edge measurements in m/m2/m3/rad. OCCT for native bodies; mesh approximate, open volume unavailable. No geometry/history changes.', parameters: jsonSchema(measureBodyInput) },
      { operation: 'inspectSketches', description: 'Read completed persistent sketch IDs, organizational owners, exact/legacy/normalized representations and explicit feature dependencies. No unfinished browser drafts.',
        parameters: object({}) },
      { operation: 'modelingJob', description: 'Durable visible modeling jobs. New plans default budget-first coarse meshes, 1000 actual triangles and 150000 serialized bytes unless job overrides; justified CAD must reserve cost. Actual Native export/reload at component checkpoints stops over-budget work before further construction. Revision/receipt safe; no download.',
        parameters: z.toJSONSchema(modelingJobInput) as JSONSchema },
      { operation: 'expandModelingRecipe', description: 'Reusable primitive (box/cylinder/XY profile), closed stepped-revolve [radius,Z] and open tube-path (points/radii) mesh recipes with compiled triangle estimate. Default 8 sides, tube 6; budget-first <=12 sides/stations, <=16 profile points. Legacy native housing remains explicit/justified. No STEP fitting.',
        parameters: z.toJSONSchema(modelingRecipeInput) as JSONSchema },
      { operation: 'inspectScene', description: 'Compact paged scene/CAD inventory. No source payloads, BREP or skin arrays.',
        parameters: object({ rootId: stringId, kind: { type: 'string', enum: ['module', 'assembly', 'mesh', 'joint', 'connector', 'bone'] },
          offset: { type: 'integer', minimum: 0 }, limit: { type: 'integer', minimum: 1, maximum: 128 } }, []) },
      { operation: 'inspectCadBody', description: 'Compact paged logical faces/edges/provenance, units, blockers and history; use repairToken for staged upstream selectors. No BREP/tessellation.',
        parameters: jsonSchema(cadInspectionInput) },
      { operation: 'inspectMoveAnchors', description: 'Paged exact world-space mesh/native CAD/semantic anchors, straight-edge directions and planar normals. Source-bound handles, meter units; no BREP/display arrays.',
        parameters: jsonSchema(moveInspectionInput) },
      { operation: 'extractFaceSketch', description: 'Read-only world-frame snapshot of one planar CAD face (exact lines/arcs, including holes) or a connected planar mesh region (labelled polygonal). No projection, curve fitting, source mutation or associative linkage.',
        parameters: jsonSchema(faceSketchInput) },
      { operation: 'editSketchProfile', description: 'Compute exact rectangle/circle, line length/angle, arc radius, line-line fillet/chamfer or last-open-line trim/extend. Returns a draft; no scene edit. Commit via ordinary CAD feature APIs.',
        parameters: jsonSchema(sketchToolInput) },
      { operation: 'sketchToFaceSplit', description: 'Convert one closed straight-line world-plane sketch to a current source-local planar face-split recipe. Read-only; stale source, arcs, holes and off-plane inputs reject. Commit through applyCadFeature with the returned revision.',
        parameters: jsonSchema(sketchSplitInput) },
      { operation: 'getMaterial', description: 'Inspect one shared PBR finish including image IDs and mapping parameters, never image bytes.',
        parameters: object({ materialId: stringId }) },
      { operation: 'listMaterials', description: 'Page shared PBR finishes (default 64, max128), including texture slots and UV mappings, no image bytes.',
        parameters: object({ offset: { type: 'integer', minimum: 0 }, limit: { type: 'integer', minimum: 1, maximum: 128 } }, []) },
      { operation: 'prepareExport', description: 'Evaluate actual GLB/reload costs once. Returns a five-minute private reusable artifact plan, never bytes. Explicit options are independent of session UI quality.',
        parameters: object({ rootId: stringId, expectedRevision: { type: 'integer', minimum: 0 },
          options: jsonSchema(exportOptionsInput), runtimeRig: booleanValue, requestId: stringId }, ['rootId', 'expectedRevision']) },
      { operation: 'deliverExport', description: 'Deliver an evaluated plan to downloads/workspace; non-Native requires approve:true after inspecting costs. Private revision-bound plan; no worker replay or filesystem completion claim.',
        parameters: object({ planId: stringId, expectedRevision: { type: 'integer', minimum: 0 }, approve: booleanValue,
          destination: { type: 'string', enum: ['downloads', 'workspace'] } }, ['planId', 'expectedRevision']) },
      { operation: 'releaseExportPlan', description: 'Release held artifact bytes for a private plan; no scene mutation.', parameters: object({ planId: stringId }) },
      { operation: 'cancelOperation', description: 'Abort a currently live requestId; does not pre-cancel future requests or undo commits.', parameters: object({ requestId: stringId }) },
    ].map(entry => ({ ...entry, returns: objectResult, mutates: false, atomic: false, undoable: false,
      execution: ['prepareExport', 'deliverExport', 'extractFaceSketch', 'solveSketch', 'measureBody'].includes(entry.operation) ? 'asynchronous' : 'synchronous',
      batchable: false, requiredRevision: ['prepareExport', 'deliverExport'].includes(entry.operation) } as CapabilityDescriptor));
  }
  listAsyncCapabilities(): CapabilityDescriptor[] {
    return [
      { operation:'createParametricPart', description:'Create one editable native plate.', parameters:jsonSchema(createPartInput), returns:objectResult, mutates:true, atomic:true, undoable:true },
      { operation:'updatePartParameters', description:'Stage or commit local parameter changes.', parameters:jsonSchema(updatePartInput), returns:objectResult, mutates:true, atomic:true, undoable:true },
      { operation: 'editEngineering', description: 'Atomically replace parameters/feature bindings and rebuild explicit dependent sketches and native history. Cycles, invalid dimensions, locks, ambiguous retained replay, stale revisions and cancellation retain the previous document; one Undo step.',
        parameters: jsonSchema(editEngineeringInput), returns: objectResult, mutates: true, atomic: true, undoable: true },
      { operation: 'finishSketch', description: 'Finish a validated editable sketch without creating a body. Native schema 13, stable project/component ownership, one Undo step; no inferred links from identical coordinates.',
        parameters: jsonSchema(finishSketchInput), returns: objectResult, mutates: true, atomic: true, undoable: true },
      { operation: 'editSavedSketch', description: 'Edit a completed sketch and transactionally rebuild only its explicit CAD dependents. Failed/ambiguous native rebuilds change nothing; make an independent sketch copy rather than inventing boundary mappings.',
        parameters: jsonSchema(editSavedSketchInput), returns: objectResult, mutates: true, atomic: true, undoable: true },
      { operation: 'discardSketch', description: 'Explicitly discard an unused completed sketch. Used sketches reject; detach dependent profiles first. One Undo step.',
        parameters: object({ sketchId: stringId }), returns: objectResult, mutates: true, atomic: true, undoable: true },
      { operation: 'importImage', description: 'Import a bounded PNG/JPEG as a new original asset with optional material-slot binding. JSON base64 is capped at 180 KiB decoded to fit the 256 KiB transport; larger originals require human UI/direct facade. No network URLs.',
        parameters: object({ filename: stringId, base64: { type: 'string', minLength: 4, maxLength: 245760 },
          target: object({ materialId: stringId, slot: { type: 'string', enum: ['baseColor', 'normal'] } }) }, ['filename', 'base64']),
        returns: objectResult, mutates: true, atomic: true, undoable: true },
      { operation: 'resizeImageAsset', description: 'Create a resized copy from a stored image, preserving the original. Normal slot uses non-color resizing. Optional target binds only the new copy.',
        parameters: object({ assetId: stringId, maxDimension: { type: 'integer', minimum: 1, maximum: IMAGE_LIMITS.maxDimension },
          slot: { type: 'string', enum: ['baseColor', 'normal'] }, target: object({ materialId: stringId, slot: { type: 'string', enum: ['baseColor', 'normal'] } }) },
        ['assetId', 'maxDimension', 'slot']), returns: objectResult, mutates: true, atomic: true, undoable: true },
      { operation: 'generateNormalAsset', description: 'Generate a bounded normal-map copy from a stored height image. Optional materialId binds it; original remains stored.',
        parameters: object({ assetId: stringId, materialId: stringId, options: object({
          strength: { type: 'number', minimum: 0, maximum: 100 }, channel: { type: 'string', enum: ['luminance', 'alpha'] },
          boundary: { type: 'string', enum: ['clamp', 'wrap'] },
        }) }, ['assetId', 'options']), returns: objectResult, mutates: true, atomic: true, undoable: true },
      { operation: 'editCadFeatureChanges', description: 'Edit only numeric/profile/selector fields of a retained recipe, preserving its private saved tool snapshot. Kind-specific strict validation then shared native history replay/repair. Optional toolObjectId explicitly replaces a saved Boolean tool. Node-local meters, revolve degrees.',
        parameters: object({ objectId: stringId, operationId: stringId, changes: jsonSchema(featureChangesInput), toolObjectId: stringId,
          expectedRevision: { type: 'integer', minimum: 0 } }, ['objectId', 'operationId', 'changes', 'expectedRevision']),
        returns: objectResult, mutates: true, atomic: true, undoable: true },
      { operation: 'applyCadFeature', description: 'Create native primitives or apply a body feature. face-split partitions one planar selectedFaceIds face with a closed profile or straight boundary cut, using source-local meters relative to faces[].sketchPlane origin/axes; volume unchanged. face-extrude sweeps one geometrically planar face, including planar B-spline loft walls, with tilt/end scaling. face-offset moves one native face along its varying surface normals. Both use signed scene distance: positive Add/negative Cut. Scale prepared atomically; no mesh conversion.',
        parameters: object({ feature: cadFeatureSchema, objectId: stringId, name: stringValue, expectedRevision: numberValue }, ['feature', 'expectedRevision']),
        returns: objectResult, mutates: true, atomic: true, undoable: true },
      { operation: 'editCadFeature', description: 'Replay native CAD history with node-local meter recipes. Optional toolObjectId intentionally replaces a Boolean saved tool with the current native body snapshot and relative placement, preserving the tool object. Target placement Scale must be 1 and no later scale preparation is allowed for replacement capture. Unambiguous references are retained; ambiguity returns staged repair.',
        parameters: object({ objectId: stringId, operationId: stringId, feature: cadFeatureSchema, expectedRevision: numberValue, toolObjectId: stringId }, ['objectId', 'operationId', 'feature', 'expectedRevision']),
        returns: objectResult, mutates: true, atomic: true, undoable: true },
      { operation: 'repairCadFeature', description: 'Explicit replacement on the staged upstream CAD body after CAD_REFERENCE_REPAIR_REQUIRED. Supply edgeIds for edge features OR selectedFaceIds (one face) for face features, never both. face-extrude/face-split require a planar face; face-offset accepts curved faces. Tokens are snapshot-local and stale-rejected.',
        parameters: object({ objectId: stringId, repairToken: stringId, edgeIds: { type: 'array', items: stringId, minItems: 1, maxItems: 128 },
          selectedFaceIds: { type: 'array', items: stringId, minItems: 1, maxItems: 1 }, expectedRevision: numberValue }, ['objectId', 'repairToken', 'expectedRevision']),
        returns: objectResult, mutates: true, atomic: true, undoable: true },
      { operation: 'applyCadBoolean', description: 'Combine two CAD bodies using a captured native tool snapshot and supported scaled world-relative placement. Positive uniform body scale and analytic Box/circular Cylinder resizing are prepared natively; relative shear is rejected with guidance. Keeps tool and semantic identities.',
        parameters: object({ targetObjectId: stringId, toolObjectId: stringId, operation: { type: 'string', enum: ['union', 'subtract', 'intersect'] }, expectedRevision: numberValue }),
        returns: objectResult, mutates: true, atomic: true, undoable: true },
      { operation: 'retessellateCad', description: 'Change display chord tolerance (meters) and optional angular tolerance (radians; omitted preserves current, legacy default .2). Native BREP/history/references remain unchanged.',
        parameters: object({ objectId: stringId, tolerance: jsonSchema(cadDetailInput.shape.tolerance), expectedRevision: numberValue,
          angularTolerance: jsonSchema(cadDetailInput.shape.angularTolerance) }, ['objectId', 'tolerance', 'expectedRevision']),
        returns: objectResult, mutates: true, atomic: true, undoable: true },
      { operation: 'applySolidBoolean', description: 'Async preparation then one atomic solid commit. Intersect is common volume of EVERY tool; Keep Tools defaults true. Not a runScript draft command.',
        parameters: applySolidSchema, returns: objectResult, mutates: true, atomic: true, undoable: true },
      { operation: 'editSolidBooleanOperation', description: 'Async retained-feature and downstream copy-on-write rebuild; failure preserves the old chain. Not a runScript draft command.',
        parameters: editSolidSchema, returns: objectResult, mutates: true, atomic: true, undoable: true },
    ].map(entry => {
      const parameters = entry.parameters;
      if (!('type' in parameters) || parameters.type !== 'object') throw new Error('Async command needs an object schema.');
      return { ...entry, ...(entry.operation.includes('Cad') ? { returns: cadCommitResult } : {}),
        parameters: object({ ...parameters.properties, expectedRevision: { type: 'integer', minimum: 0 } },
        [...new Set([...(parameters.required ?? []), 'expectedRevision'])]),
        execution: 'asynchronous', batchable: false, requiredRevision: true } as CapabilityDescriptor;
    });
  }

  discoverCapabilities(filter: CapabilityFilter = {}): AgentResult<unknown> {
    const snapshot = this.store.getSnapshot();
    try {
      assertParameters(filter, jsonSchema(discoveryInput));
      const scopes: Record<NonNullable<CapabilityFilter['scope']>, RegExp> = {
        all: /.*/, cad: /cad|sketch|engineering|measureBody|precisionMove|MoveAnchors/i, mesh: /mesh|sketch|engineering|measureBody|solid|bevel|loop|primitive|preset|mirror|snap|boolean|precisionMove|MoveAnchors/i,
        material: /material|image|canvas|normal|appearance|uv|tint/i, rig: /mechanism|joint|skin|animation|bone|skeleton|clip|weight/i,
        scene: /object|group|preset|connector|connection|coolant|canvas|imageLabel|export|project|precisionMove|snapCoincidentFeatures|MoveAnchors/i,
      };
      const descriptors = [...this.listCapabilities(), ...this.listAsyncCapabilities(), ...this.listInterfaceCapabilities()].filter(entry =>
        scopes[filter.scope ?? 'all'].test(entry.operation) &&
        (!filter.operation || entry.operation.toLowerCase().includes(filter.operation.toLowerCase())));
      return success(filter.includeSchemas ? descriptors : descriptors.map(({ parameters: _parameters, returns: _returns, ...entry }) => entry), snapshot.revision);
    } catch (error) { return failure('INVALID_ARGUMENT', errorText(error)); }
  }

  inspectCadBody(objectId: string, options: CadInspectionOptions = {}): AgentResult<unknown> {
    const snapshot = this.store.getSnapshot(), project = snapshot.project;
    try {
      assertParameters({ objectId, ...options }, jsonSchema(cadInspectionInput));
      const object = objectById(project, objectId), source = project.geometrySourcesById[object.sourceId ?? ''];
      if (source?.type !== 'cad') throw new Error('Not a CAD body. Automatic mesh-to-CAD conversion is unsupported.');
      const offset = options.offset ?? 0, limit = options.limit ?? 64, historyOffset = options.historyOffset ?? 0;
      if (options.repairToken) {
        const staged = inspectCadRepair(project, objectId, options.repairToken);
        return success({ objectId, sourceId: source.id, repairToken: options.repairToken, featureId: staged.featureId, staged: true,
          faces: staged.display.faces.slice(offset, offset + limit).map(face => ({ ...face,
            ...(face.frame ? { sketchPlane: { origin: face.frame.center, normal: face.frame.normal, ...cadPlaneAxes(face.frame.normal) } } : {}),
            origins: staged.topology?.faces.find(f => f.id === face.id)?.origins })),
          edges: staged.display.edges.slice(offset, offset + limit).map(({ id, curve }) => ({
            id, curve, reference: staged.topology?.edges.find(e => e.edgeId === id),
          })),
          page: { offset, limit, faces: staged.display.faces.length, edges: staged.display.edges.length,
            nextOffset: offset + limit < Math.max(staged.display.faces.length, staged.display.edges.length) ? offset + limit : null },
        }, snapshot.revision);
      }
      const history = options.history === 'none' ? [] : source.history.slice(historyOffset, historyOffset + (options.historyLimit ?? 16))
        .map(({ id, feature, references, faceReferences }, pageIndex) => {
          const index = historyOffset + pageIndex;
          const recipe = feature.kind === 'boolean' && feature.tool.kind === 'brep' ? { ...feature,
            tool: { kind: 'brep', snapshotBytes: feature.tool.brep.length, note: 'Private retained tool. Edit using editCadFeatureChanges or explicitly replace toolObjectId.' } } : feature;
          return { id, feature: recipe, references, faceReferences,
            ...(options.history === 'detailed' && ('edgeIds' in feature || 'selectedFaceIds' in feature) ? {
              inputEdges: source.history[index - 1]?.topology?.edges.slice(offset, offset + limit),
              inputFaces: source.history[index - 1]?.topology?.faces.slice(offset, offset + limit),
              inputCounts: { edges: source.history[index - 1]?.topology?.edges.length ?? 0, faces: source.history[index - 1]?.topology?.faces.length ?? 0 },
            } : {}),
          };
        });
      return success(cloneDocument({
        objectId, sourceId: source.id, topologyId: source.topologyId, kernel: source.kernel,
        units: { lengths: 'meters', volume: 'meters^3', detailAngle: 'radians', revolveAngle: 'degrees' },
        volume: source.display.volume, triangles: source.display.indices.length / 3,
        tolerance: source.tolerance, angularTolerance: source.angularTolerance ?? .2, exportDetail: source.exportDetail,
        faceAppearance: source.faceAppearance ?? [], appearanceDiagnostics: source.appearanceDiagnostics ?? [],
        faces: source.display.faces.slice(offset, offset + limit).map(face => ({
          ...face, origins: source.topology?.faces.find(value => value.id === face.id)?.origins,
          ...(face.frame ? { sketchPlane: { origin: face.frame.center, normal: face.frame.normal, ...cadPlaneAxes(face.frame.normal) } } : {}),
          faceExtrudeReason: cadFaceExtrudeReason(project, objectId, [face.id]) ?? null,
          faceSplitReason: cadFaceSplitReason(project, objectId, [face.id]) ?? null,
        })),
        edges: source.display.edges.slice(offset, offset + limit).map(({ id, curve, points }) => ({
          id, curve, endpoints: [points.slice(0, 3), points.slice(-3)],
          reference: source.topology?.edges.find(edge => edge.edgeId === id),
        })),
        history,
        page: { offset, limit, faces: source.display.faces.length, edges: source.display.edges.length,
          historyOffset, history: source.history.length,
          nextOffset: offset + limit < Math.max(source.display.faces.length, source.display.edges.length) ? offset + limit : null },
        blockers: { bodyFeature: cadEditReason(project, objectId) ?? null, edgeFeature: cadEdgeReason(project, objectId) ?? null },
      }), snapshot.revision);
    } catch (error) { return this.cadFailure('CAD_INVALID', error, objectId); }
  }

  private cadFailure(code: string, error: unknown, objectId?: string, feature?: CadFeature, featureId?: string): AgentResult<never> {
    const snapshot = this.store.getSnapshot();
    const details = error instanceof CadRepairRequired ? { ...error.details, display: {
      faces: error.details.display.faces.slice(0, 64),
      edges: error.details.display.edges.slice(0, 64).map(({ id, curve }) => ({ id, curve })),
      counts: { faces: error.details.display.faces.length, edges: error.details.display.edges.length },
      note: 'Use inspectCadBody with repairToken to page staged logical selectors; no tessellation is returned.',
    } } : error instanceof CadFeatureRebuildFailed ? error.details :
      { objectId, sourceId: objectId ? snapshot.project.objectsById[objectId]?.sourceId : undefined,
        featureId, kind: feature?.kind, faceIds: feature && 'selectedFaceIds' in feature ? feature.selectedFaceIds : undefined,
        edgeIds: feature && 'edgeIds' in feature ? feature.edgeIds : undefined };
    return { ok: false, code: error instanceof CadRepairRequired || error instanceof CadFeatureRebuildFailed ? error.code :
      errorText(error).startsWith('CANCELLED') ? 'CANCELLED' : errorText(error).startsWith('STALE') ? 'STALE_REVISION' : code,
      error: errorText(error), revision: snapshot.revision, details };
  }

  async editCadFeatureChanges(objectId: string, operationId: string, changes: CadFeatureChanges, expectedRevision: number,
    toolObjectId?: string, signal?: AbortSignal): Promise<AgentResult<AgentCadMutation>> {
    try {
      assertParameters(changes, jsonSchema(featureChangesInput));
      const snapshot = this.store.getSnapshot(), object = objectById(snapshot.project, objectId);
      const source = snapshot.project.geometrySourcesById[object.sourceId ?? ''];
      const row = source?.type === 'cad' ? source.history.find(row => row.id === operationId) : undefined;
      if (!row) throw new Error('Unknown native history feature.');
      const feature = { ...row.feature, ...changes } as CadFeature;
      return await this.editCadFeature(objectId, operationId, feature, expectedRevision, toolObjectId, signal);
    } catch (error) { return this.cadFailure('CAD_EDIT_FAILED', error, objectId, undefined, operationId); }
  }
  async applyCadBoolean(targetObjectId: string, toolObjectId: string, operation: 'union' | 'subtract' | 'intersect', expectedRevision: number, signal?: AbortSignal): Promise<AgentResult<AgentCadMutation>> {
    const snapshot = this.store.getSnapshot();
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision !== snapshot.revision) return failure('STALE_REVISION', 'CAD mutations require a current expectedRevision.');
    try {
      this.store.assertWritable();
      const feature = cadBodyBooleanFeature(snapshot.project, targetObjectId, toolObjectId, operation);
      return await this.applyCadFeature(feature, expectedRevision, targetObjectId, undefined, signal);
    } catch (error) { return this.cadFailure('CAD_APPLY_FAILED', error, targetObjectId); }
  }
  async retessellateCad(objectId: string, tolerance: number, expectedRevision: number, angularTolerance?: number, signal?: AbortSignal): Promise<AgentResult<AgentCadMutation>> {
    const snapshot = this.store.getSnapshot();
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision !== snapshot.revision) return failure('STALE_REVISION', 'CAD mutations require a current expectedRevision.');
    try {
      this.store.assertWritable();
      const prepared = await prepareCadTessellation(snapshot.project, objectId, tolerance, signal, angularTolerance);
      if (signal?.aborted) throw new Error('CANCELLED: CAD preparation discarded before commit.');
      commitPreparedCad(this.store, prepared);
      return success({ committed: true, objectId, sourceId: prepared.source.id, triangles: prepared.source.display.indices.length / 3 }, this.store.getSnapshot().revision);
    } catch (error) { return this.cadFailure('CAD_APPLY_FAILED', error, objectId); }
  }
  async applyCadFeature(feature: CadFeature, expectedRevision: number, objectId?: string, name?: string, signal?: AbortSignal): Promise<AgentResult<AgentCadMutation>> {
    const snapshot = this.store.getSnapshot();
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision !== snapshot.revision) return failure('STALE_REVISION', 'CAD mutations require a current expectedRevision.');
    try {
      this.store.assertWritable(); assertParameters(feature, cadFeatureSchema, 'feature'); validateCadFeature(feature);
      const prepared = await prepareCad(snapshot.project, feature, objectId, name, undefined, signal);
      if (signal?.aborted) throw new Error('CANCELLED: CAD preparation discarded before commit.');
      const id = commitPreparedCad(this.store, prepared);
      return success({ committed: true, objectId: id, sourceId: prepared.source.id, exportRootId: prepared.exportRootId, volume: prepared.source.display.volume }, this.store.getSnapshot().revision);
    } catch (error) { return this.cadFailure('CAD_APPLY_FAILED', error, objectId, feature); }
  }
  async editCadFeature(objectId: string, operationId: string, feature: CadFeature, expectedRevision: number, toolObjectId?: string, signal?: AbortSignal): Promise<AgentResult<AgentCadMutation>> {
    const snapshot = this.store.getSnapshot();
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision !== snapshot.revision) return failure('STALE_REVISION', 'CAD mutations require a current expectedRevision.');
    try {
      this.store.assertWritable(); assertParameters(feature, cadFeatureSchema, 'feature');
      if (toolObjectId !== undefined) {
        if (feature.kind !== 'boolean') throw new Error('Tool replacement requires a Boolean feature recipe.');
        feature = cadBodyBooleanFeature(snapshot.project, objectId, toolObjectId, feature.operation, operationId);
      }
      const prepared = await prepareCadHistoryEdit(snapshot.project, objectId, operationId, feature, signal);
      if (signal?.aborted) throw new Error('CANCELLED: CAD preparation discarded before commit.');
      const id = commitPreparedCad(this.store, prepared);
      return success({ committed: true, objectId: id, sourceId: prepared.source.id }, this.store.getSnapshot().revision);
    } catch (error) { return this.cadFailure('CAD_EDIT_FAILED', error, objectId, feature, operationId); }
  }
  async repairCadFeature(objectId: string, repairToken: string, edgeIds: string[] | undefined, expectedRevision: number, selectedFaceIds?: string[], signal?: AbortSignal): Promise<AgentResult<AgentCadMutation>> {
    const snapshot = this.store.getSnapshot();
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision !== snapshot.revision) return failure('STALE_REVISION', 'CAD mutations require a current expectedRevision.');
    try {
      this.store.assertWritable();
      if ((edgeIds === undefined) === (selectedFaceIds === undefined)) throw new Error('Supply edgeIds OR selectedFaceIds, never both.');
      if (selectedFaceIds !== undefined) {
        if (!Array.isArray(selectedFaceIds) || selectedFaceIds.length !== 1 || !selectedFaceIds.every(id => typeof id === 'string' && id.includes(':face:')))
          throw new Error('Select exactly one staged planar face.');
      } else if (!Array.isArray(edgeIds) || !edgeIds.length || edgeIds.length > 128 || !edgeIds.every(id => typeof id === 'string' && id.includes(':edge:')))
        throw new Error('Select staged logical edges.');
      const prepared = await prepareCadRepair(snapshot.project, objectId, repairToken, selectedFaceIds ?? edgeIds!, signal);
      if (signal?.aborted) throw new Error('CANCELLED: CAD repair discarded before commit.');
      const id = commitPreparedCad(this.store, prepared);
      return success({ committed: true, objectId: id, sourceId: prepared.source.id }, this.store.getSnapshot().revision);
    } catch (error) { return this.cadFailure('CAD_REPAIR_FAILED', error, objectId); }
  }

  inspectSolidBody(objectId: string): AgentResult<unknown> {
    try {
      const snapshot = this.store.getSnapshot();
      return success({ ...inspectBody(snapshot.project, objectId), history: solidBooleanHistory(snapshot.project, objectId).map(source => ({
        operationId: source.id, operation: source.operation, targetLabel: source.targetLabel, tools: source.tools,
        generatedMaterialId: source.generatedMaterialId, metersPerTile: source.metersPerTile, kernel: source.kernel,
      })) }, snapshot.revision);
    } catch (error) { return failure('SOLID_INVALID', errorText(error)); }
  }

  cancelOperation(requestId: string): AgentResult<{ cancelled: boolean }> {
    const request = this.requests.get(requestId);
    request?.abort();
    return success({ cancelled: !!request }, this.store.getSnapshot().revision);
  }
  cancelPendingOperations(): void {
    for (const request of this.requests.values()) request.abort();
  }
  runAsync<K extends AsyncAgentCommandName>(operation: K, args: AsyncAgentArguments[K], expectedRevision: number, requestId?: string): Promise<AgentResult<AsyncAgentResult<K>>> {
    return this.runOperation(operation, args, expectedRevision, requestId) as Promise<AgentResult<AsyncAgentResult<K>>>;
  }

  async runOperation(operation: string, args: unknown, expectedRevision: number, requestId?: string): Promise<AgentResult<unknown>> {
    const snapshot = this.store.getSnapshot();
    if (!Number.isSafeInteger(expectedRevision)) return failure('REVISION_REQUIRED', 'Mutations require expectedRevision.');
    if (expectedRevision !== snapshot.revision) return failure('STALE_REVISION', 'Read the current scene before editing.');
    if (!args || typeof args !== 'object' || Array.isArray(args) || Object.hasOwn(args, 'expectedRevision'))
      return failure('INVALID_ARGUMENT', 'Operation args must be an object; expectedRevision belongs on the operation wrapper, not inside args.');
    if (hasCommand(operation)) return this.call(operation, args, expectedRevision);
    const interfaceDescriptor = this.listInterfaceCapabilities().find(entry => entry.operation === operation);
    if (interfaceDescriptor) {
      try {
        if (operation === 'modelingJob') {
          const input = args as Record<string, unknown>;
          return this.modelingJob({ ...input, ...(['create', 'run', 'resume'].includes(input.action as string) ? { expectedRevision } : {}) });
        }
        if (operation === 'expandModelingRecipe') return this.expandModelingRecipe(args);
        assertParameters({ ...(args as object), ...(interfaceDescriptor.requiredRevision ? { expectedRevision } : {}) }, interfaceDescriptor.parameters);
        const input = cloneDocument(args) as Record<string, unknown>;
        switch (operation) {
          case 'inspectPartParameters': return this.inspectPartParameters(input);
          case 'inspectEngineering': return this.inspectEngineering();
          case 'evaluateEngineering': return this.evaluateEngineering(input);
          case 'solveSketch': return this.solveSketch({ ...input, ...(requestId ? { requestId } : {}) });
          case 'measureBody': return this.measureBody({ ...input, ...(requestId ? { requestId } : {}) });
          case 'inspectSketches': return this.inspectSketches();
          case 'inspectScene': return this.inspectScene(input);
          case 'getMaterial': return this.getMaterial(input.materialId as string);
          case 'listMaterials': return this.listMaterials(input);
          case 'inspectMoveAnchors': return this.inspectMoveAnchors(input);
          case 'extractFaceSketch': return this.extractFaceSketch({ ...input, ...(requestId ? { requestId } : {}) });
          case 'editSketchProfile': return this.editSketchProfile(input);
          case 'sketchToFaceSplit': return this.sketchToFaceSplit(input);
          case 'inspectCadBody': {
            const { objectId, ...options } = input; return this.inspectCadBody(objectId as string, options);
          }
          case 'prepareExport': return this.prepareExport(input.rootId as string, (input.options ?? {}) as ExportOptions, expectedRevision,
            input.runtimeRig as boolean | undefined, requestId ?? input.requestId as string | undefined);
          case 'deliverExport': return this.deliverExport(input.planId as string, expectedRevision, input.approve as boolean | undefined,
            input.destination as 'downloads' | 'workspace' | undefined);
          case 'releaseExportPlan': return this.releaseExportPlan(input.planId as string);
          case 'cancelOperation': return this.cancelOperation(input.requestId as string);
        }
      } catch (error) { return failure('INVALID_ARGUMENT', errorText(error)); }
    }
    const descriptor = this.listAsyncCapabilities().find(entry => entry.operation === operation);
    if (!descriptor) return failure('UNKNOWN_OPERATION', `Unknown async operation "${operation}". Discover capabilities first.`);
    try { assertParameters({ ...(args as object), expectedRevision }, descriptor.parameters); }
    catch (error) { return failure('INVALID_ARGUMENT', errorText(error)); }
    const request = requestId ?? newId();
    if (typeof request !== 'string' || !request || this.requests.has(request)) return failure('REQUEST_ID_IN_USE', 'Use a distinct nonempty requestId for each running operation.');
    if (this.requests.size >= 4) return failure('BUSY', 'At most four agent preparations may be pending.');
    const controller = new AbortController();
    this.requests.set(request, controller);
    const input = cloneDocument(args) as Record<string, unknown>;
    try {
      this.store.assertWritable();
      let result: AgentResult<unknown>;
      switch (operation) {
        case 'createParametricPart': result=await this.createParametricPart(input,expectedRevision,controller.signal); break;
        case 'updatePartParameters': result=await this.updatePartParameters(input,expectedRevision,controller.signal); break;
        case 'editEngineering': result = await this.editEngineering(input.definition as EngineeringDefinition, expectedRevision, controller.signal); break;
        case 'finishSketch': result = await this.finishSketch(input.geometry as SketchGeometry, input.name as string, expectedRevision, input.ownerId as string | null | undefined); break;
        case 'editSavedSketch': result = await this.editSavedSketch(input.sketchId as string, input.geometry as SketchGeometry, input.name as string, expectedRevision, controller.signal); break;
        case 'discardSketch': result = await this.discardSketch(input.sketchId as string, expectedRevision); break;
        case 'applyCadFeature': result = await this.applyCadFeature(input.feature as CadFeature, expectedRevision, input.objectId as string | undefined, input.name as string | undefined, controller.signal); break;
        case 'applyCadBoolean': result = await this.applyCadBoolean(input.targetObjectId as string, input.toolObjectId as string,
          input.operation as 'union' | 'subtract' | 'intersect', expectedRevision, controller.signal); break;
        case 'retessellateCad': result = await this.retessellateCad(input.objectId as string, input.tolerance as number, expectedRevision, input.angularTolerance as number | undefined, controller.signal); break;
        case 'editCadFeature': result = await this.editCadFeature(input.objectId as string, input.operationId as string, input.feature as CadFeature,
          expectedRevision, input.toolObjectId as string | undefined, controller.signal); break;
        case 'editCadFeatureChanges': result = await this.editCadFeatureChanges(input.objectId as string, input.operationId as string,
          input.changes as CadFeatureChanges, expectedRevision, input.toolObjectId as string | undefined, controller.signal); break;
        case 'repairCadFeature': result = await this.repairCadFeature(input.objectId as string, input.repairToken as string,
          input.edgeIds as string[] | undefined, expectedRevision, input.selectedFaceIds as string[] | undefined, controller.signal); break;
        case 'applySolidBoolean': result = await this.applySolidBoolean(input.targetObjectId as string, input.toolObjectIds as string[],
          input.options as SolidBooleanOptions, expectedRevision, request, controller.signal); break;
        case 'editSolidBooleanOperation': result = await this.editSolidBooleanOperation(input.resultObjectId as string, input.operationId as string,
          input.changes as SolidBooleanChanges, expectedRevision, request, controller.signal); break;
        case 'importImage': {
          const encoded = input.base64 as string;
          if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) return failure('INVALID_ARGUMENT', 'Expected canonical PNG/JPEG base64 without a data URL prefix.');
          const bytes = Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
          result = await this.importImage({ filename: input.filename as string, bytes, target: input.target as AgentImageTarget | undefined }, expectedRevision, controller.signal); break;
        }
        case 'resizeImageAsset': result = await this.resizeImageAsset(input as unknown as Parameters<AgentSession['resizeImageAsset']>[0], expectedRevision, controller.signal); break;
        case 'generateNormalAsset': result = await this.generateNormalAsset(input as unknown as Parameters<AgentSession['generateNormalAsset']>[0], expectedRevision, controller.signal); break;
        default: return failure('UNKNOWN_OPERATION', operation);
      }
      if (!result.ok && controller.signal.aborted) return { ...result, code: 'CANCELLED', revision: this.store.getSnapshot().revision };
      return result;
    } catch (error) { return failure(controller.signal.aborted ? 'CANCELLED' : 'OPERATION_FAILED', errorText(error)); }
    finally { this.requests.delete(request); }
  }

  async probeAsyncOperation(operation: string, args: unknown, evaluate = false, requestId = newId()): Promise<AgentResult<unknown>> {
    if (hasCommand(operation)) return this.probeOperation(operation, args);
    const snapshot = this.store.getSnapshot(), descriptor = this.listAsyncCapabilities().find(entry => entry.operation === operation);
    if (!descriptor) return failure('UNKNOWN_OPERATION', `Unknown operation "${operation}".`);
    return this.withReadRequest<unknown>(requestId, async signal => { try {
      assertParameters({ ...(args as object), expectedRevision: snapshot.revision }, descriptor.parameters);
      this.store.assertWritable();
      const input = args as Record<string, unknown>;
      if (operation === 'createParametricPart') return this.createParametricPart({...input,dryRun:true},snapshot.revision,signal);
      if (operation === 'updatePartParameters') {
        const args = updatePartInput.parse(input);
        return this.updatePartParameters({...args, dryRun:true},snapshot.revision,signal);
      }
      if (operation === 'editEngineering') {
        const definition = resolveEngineering(editEngineeringInput.parse(input).definition);
        if (evaluate) {
          const prepared = await prepareEngineeringEdit(snapshot.project, definition, signal);
          if (this.store.getSnapshot().project !== snapshot.project) return failure('STALE_REVISION', 'Document changed during parameter preflight.');
          return success({ available: true, evaluated: true, rebuiltBodies: prepared.rebuiltBodies }, snapshot.revision);
        }
      }
      if (operation === 'finishSketch') {
        const parsed = finishSketchInput.parse(input), project = cloneDocument(snapshot.project);
        finishSavedSketch(project, parsed.geometry, parsed.name, parsed.ownerId);
      }
      if (operation === 'discardSketch') discardSavedSketch(cloneDocument(snapshot.project), input.sketchId as string);
      if (operation === 'editSavedSketch') {
        const parsed = editSavedSketchInput.parse(input), sketch = snapshot.project.sketchesById[parsed.sketchId];
        if (!sketch) throw new Error('Sketch no longer exists.');
        validateSketchDefinition({ ...sketch, geometry: parsed.geometry, name: parsed.name.trim() }, snapshot.project);
        if (sketch.ownerId) unlockedObjectById(snapshot.project, sketch.ownerId);
        const dependents = sketchDependents(snapshot.project, sketch.id);
        if (dependents.some(dependent => dependent.retained)) throw new Error('Sketch is captured by retained construction. Make an independent copy.');
        for (const dependent of dependents) {
          geometryProtected(snapshot.project, dependent.objectId);
          const object = objectById(snapshot.project, dependent.objectId), source = snapshot.project.geometrySourcesById[object.sourceId!];
          if (source.type !== 'cad') throw new Error('Sketch dependent is no longer CAD.');
          const row = source.history.find(row => row.id === dependent.featureId);
          if (!row) throw new Error('Sketch dependent history changed.');
          bindSketchGeometry(sketchPrimitives(row.feature)[0], parsed.geometry);
        }
        if (evaluate) {
          const prepared = await prepareSketchEdit(snapshot.project, sketch.id, parsed.geometry, parsed.name, signal);
          if (this.store.getSnapshot().project !== snapshot.project) return failure('STALE_REVISION', 'Scene changed during preflight.');
          return success({ available: true, evaluated: true, dependents: prepared.dependents }, snapshot.revision);
        }
      }
      let feature = input.feature as CadFeature | undefined, objectId = input.objectId as string | undefined;
      if (operation === 'retessellateCad') {
        const reason = cadAppearanceReason(snapshot.project, objectId!);
        if (reason) return success({ available: false, reason, objectId }, snapshot.revision);
        const object = objectById(snapshot.project, objectId!), source = snapshot.project.geometrySourcesById[object.sourceId!];
        readCadDetail({ tolerance: input.tolerance, angularTolerance: input.angularTolerance ??
          (source.type === 'cad' ? source.angularTolerance ?? .2 : .2) });
      }
      if (['editCadFeature', 'editCadFeatureChanges', 'repairCadFeature'].includes(operation)) {
        const reason = cadAppearanceReason(snapshot.project, objectId!);
        if (reason) return success({ available: false, reason, objectId }, snapshot.revision);
        const object = objectById(snapshot.project, objectId!), source = snapshot.project.geometrySourcesById[object.sourceId!];
        if (operation === 'repairCadFeature') {
          if ((input.edgeIds === undefined) === (input.selectedFaceIds === undefined)) throw new Error('Supply edgeIds OR selectedFaceIds, never both.');
          const staged = inspectCadRepair(snapshot.project, objectId!, input.repairToken as string);
          const selected = (input.selectedFaceIds ?? input.edgeIds) as string[];
          if (selected.some(id => input.selectedFaceIds ? !staged.display.faces.some(f => f.id === id && (staged.featureKind === 'face-offset' || f.frame)) :
            !staged.display.edges.some(e => e.id === id))) throw new Error('Select verified staged logical boundaries.');
        } else {
          const row = source.type === 'cad' ? source.history.find(row => row.id === input.operationId) : undefined;
          if (!row) throw new Error('Unknown native history feature.');
          feature = operation === 'editCadFeatureChanges' ? { ...row.feature, ...(input.changes as object) } as CadFeature : feature;
          assertParameters(feature, cadFeatureSchema); validateCadFeature(feature!);
          if (input.toolObjectId) cadBodyBooleanFeature(snapshot.project, objectId!, input.toolObjectId as string,
            (feature as Extract<CadFeature, { kind: 'boolean' }>).operation, input.operationId as string);
        }
      }
      if (operation === 'applyCadBoolean') {
        objectId = input.targetObjectId as string;
        feature = cadBodyBooleanFeature(snapshot.project, objectId, input.toolObjectId as string, input.operation as 'union' | 'subtract' | 'intersect');
      }
      if (feature && ['applyCadFeature', 'applyCadBoolean'].includes(operation)) {
        assertParameters(feature, cadFeatureSchema); validateCadFeature(feature);
        if (!objectId && !isCadPrimitive(feature))
          throw new Error('Create an analytic primitive before applying body features.');
        const reason = objectId ? feature.kind === 'face-extrude' ? cadFaceExtrudeReason(snapshot.project, objectId, feature.selectedFaceIds) :
          feature.kind === 'face-offset' ? cadFaceOffsetReason(snapshot.project, objectId, feature.selectedFaceIds) :
          feature.kind === 'face-split' ? cadFaceSplitReason(snapshot.project, objectId, feature.selectedFaceIds) :
          'edgeIds' in feature ? cadEdgeReason(snapshot.project, objectId) : cadEditReason(snapshot.project, objectId) : undefined;
        if (reason) return success({ available: false, reason, objectId }, snapshot.revision);
        if (objectId && 'edgeIds' in feature) {
          const object = objectById(snapshot.project, objectId), source = snapshot.project.geometrySourcesById[object.sourceId!];
          if (source.type !== 'cad' || feature.edgeIds.some(id => !source.topology?.edges.some(edge => edge.edgeId === id)))
            return success({ available: false, reason: 'Selected logical edges are stale or unverified.', objectId }, snapshot.revision);
        }
        if (evaluate && ['applyCadFeature', 'applyCadBoolean'].includes(operation)) {
          const prepared = await prepareCad(snapshot.project, feature, objectId, input.name as string | undefined, undefined, signal);
          if (this.store.getSnapshot().project !== snapshot.project) return failure('STALE_REVISION', 'Scene changed during preflight.');
          return success({ available: true, evaluated: true, volume: prepared.source.display.volume,
            triangles: prepared.source.display.indices.length / 3 }, snapshot.revision);
        }
      }
      if (['applySolidBoolean', 'editSolidBooleanOperation'].includes(operation)) {
        const targetId = (input.targetObjectId ?? input.resultObjectId) as string;
        unlockedObjectById(snapshot.project, targetId);
        const target = inspectBody(snapshot.project, targetId);
        const toolIds = (input.toolObjectIds ?? (input.changes as SolidBooleanChanges | undefined)?.toolObjectIds ?? []) as string[];
        if (toolIds.includes(targetId) || new Set(toolIds).size !== toolIds.length) throw new Error('Choose distinct tools, not the target.');
        for (const id of toolIds) if (inspectBody(snapshot.project, id).frame !== target.frame) throw new Error('Boolean tools require the same module/joint frame.');
        if (operation === 'editSolidBooleanOperation' || (input.options as SolidBooleanOptions).output !== 'new') geometryProtected(snapshot.project, targetId);
        if (operation === 'editSolidBooleanOperation' && !solidBooleanHistory(snapshot.project, targetId).some(row => row.id === input.operationId))
          throw new Error('Unknown retained Boolean history operation.');
        if (operation === 'applySolidBoolean' && !toolIds.length && !(input.options as SolidBooleanOptions).primitiveTool)
          throw new Error('Supply a tool body or explicit primitiveTool.');
        if (evaluate) {
          const prepared = operation === 'applySolidBoolean' ? await prepareSolidBoolean(snapshot.project, targetId, toolIds,
            input.options as SolidBooleanOptions, requestId, signal) : await prepareSolidBooleanEdit(snapshot.project, targetId,
              input.operationId as string, input.changes as SolidBooleanChanges, requestId, signal);
          if (this.store.getSnapshot().project !== snapshot.project) return failure('STALE_REVISION', 'Scene changed during preflight.');
          return success({ available: true, evaluated: true, status: prepared.evaluation.status,
            triangles: prepared.evaluation.triangles, volume: prepared.evaluation.volume,
            ...(prepared.evaluation.cleanup ? { cleanup: prepared.evaluation.cleanup } : {}) }, snapshot.revision);
        }
      }
      if (operation === 'resizeImageAsset' || operation === 'generateNormalAsset') {
        if (!owns(snapshot.project.assetsById, input.assetId as string)) throw new Error('Unknown image asset.');
      }
      return success({ available: true, evaluated: false,
        scope: 'Structural preflight only; native replay/kernel feasibility remains checked during execution. Repair tokens are not consumed.' }, snapshot.revision);
    } catch (error) {
      return success({ available: false, reason: errorText(error), evaluated: false }, snapshot.revision);
    } });
  }
  cancelSolidBoolean(requestId: string): AgentResult<{ cancelled: boolean }> {
    const pending = this.requests.get(requestId);
    pending?.abort();
    return success({ cancelled: cancelBoolean(requestId) || !!pending }, this.store.getSnapshot().revision);
  }
  async previewSolidBoolean(targetObjectId: string, toolObjectIds: string[], options: SolidBooleanOptions,
    requestId = newId()): Promise<AgentResult<unknown>> {
    const snapshot = this.store.getSnapshot();
    if (this.requests.has(requestId)) return failure('REQUEST_ID_IN_USE', 'Use a distinct running requestId.');
    if (this.requests.size >= 4) return failure('BUSY', 'At most four preparations may be pending.');
    const controller = new AbortController();
    this.requests.set(requestId, controller);
    try {
      assertParameters(options, solidOptionsSchema, 'options');
      const prepared = await prepareSolidBoolean(snapshot.project, targetObjectId, [...toolObjectIds], cloneDocument(options), requestId, controller.signal);
      if (controller.signal.aborted) return failure('CANCELLED', 'Solid preview cancelled.');
      if (this.store.getSnapshot().project !== snapshot.project) return failure('STALE_REVISION', 'Document changed during Boolean preparation.');
      const { mesh: _mesh, ...evaluation } = prepared.evaluation;
      return success({ requestId, ...evaluation, package: prepared.package }, snapshot.revision);
    } catch (error) { return failure(controller.signal.aborted ? 'CANCELLED' : 'SOLID_PREPARATION_FAILED', errorText(error)); }
    finally { this.requests.delete(requestId); }
  }
  async applySolidBoolean(targetObjectId: string, toolObjectIds: string[], options: SolidBooleanOptions,
    expectedRevision: number, requestId = newId(), signal?: AbortSignal): Promise<AgentResult<unknown>> {
    const snapshot = this.store.getSnapshot();
    if (!Number.isSafeInteger(expectedRevision)) return failure('REVISION_REQUIRED', 'Solid mutations require expectedRevision.');
    if (expectedRevision !== snapshot.revision) return failure('STALE_REVISION', 'Read the latest scene before applying.');
    try {
      this.store.assertWritable();
      assertParameters(options, solidOptionsSchema, 'options');
      const prepared = await prepareSolidBoolean(snapshot.project, targetObjectId, toolObjectIds, options, requestId, signal);
      if (signal?.aborted) throw new Error('CANCELLED: solid preparation discarded before commit.');
      if (this.store.getSnapshot().project !== snapshot.project) return failure('STALE_REVISION', 'Document changed during Boolean preparation.');
      if (prepared.evaluation.status === 'empty') return success({ status: 'empty', committed: false, requestId }, snapshot.revision);
      const objectId = commitPreparedSolidBoolean(this.store, prepared);
      return success({ status: objectId ? 'committed' : 'noop', committed: !!objectId, objectId, requestId,
        triangles: prepared.evaluation.triangles, volume: prepared.evaluation.volume,
        ...(prepared.evaluation.cleanup ? { cleanup: prepared.evaluation.cleanup } : {}),
        timing: { ...prepared.evaluation.timing, ...prepared.timing }, package: prepared.package }, this.store.getSnapshot().revision);
    } catch (error) { return failure('SOLID_APPLY_FAILED', errorText(error)); }
  }
  async editSolidBooleanOperation(resultObjectId: string, operationId: string, changes: SolidBooleanChanges,
    expectedRevision: number, requestId = newId(), signal?: AbortSignal): Promise<AgentResult<unknown>> {
    const snapshot = this.store.getSnapshot();
    if (!Number.isSafeInteger(expectedRevision)) return failure('REVISION_REQUIRED', 'History mutations require expectedRevision.');
    if (expectedRevision !== snapshot.revision) return failure('STALE_REVISION', 'Read the latest scene before editing.');
    try {
      this.store.assertWritable();
      assertParameters(changes, solidChangesSchema, 'changes');
      const prepared = await prepareSolidBooleanEdit(snapshot.project, resultObjectId, operationId, changes, requestId, signal);
      if (signal?.aborted) throw new Error('CANCELLED: solid preparation discarded before commit.');
      const objectId = commitPreparedSolidBoolean(this.store, prepared);
      return success({ status: 'committed', objectId, requestId, triangles: prepared.evaluation.triangles,
        ...(prepared.evaluation.cleanup ? { cleanup: prepared.evaluation.cleanup } : {}) }, this.store.getSnapshot().revision);
    } catch (error) { return failure('SOLID_EDIT_FAILED', errorText(error)); }
  }

  private async addAsset(snapshot: ReturnType<EditorStore['getSnapshot']>, label: string,
    create: () => Promise<Asset>, target?: AgentImageTarget, signal?: AbortSignal): Promise<AgentResult<AgentImageSummary>> {
    try {
      const asset = await create();
      if (signal?.aborted) return failure('CANCELLED', 'Image processing finished but cancellation discarded the asset before commit.');
      if (this.store.getSnapshot().revision !== snapshot.revision) {
        return failure('STALE_REVISION', 'The document changed during image processing; nothing was added. Retry with the latest revision.');
      }
      this.store.execute(label, draft => {
        if (owns(draft.assetsById, asset.id)) throw new Error(`Asset "${asset.id}" already exists.`);
        if (target && !owns(draft.materialsById, target.materialId)) throw new Error(`Material "${target.materialId}" does not exist.`);
        draft.assetsById[asset.id] = asset;
        if (target) {
          const key = target.slot === 'baseColor' ? 'baseColorAssetId' : 'normalAssetId';
          draft.materialsById[target.materialId][key] = asset.id;
        }
      });
      return success(imageSummary(asset), this.store.getSnapshot().revision);
    } catch (error) { return failure('COMMAND_FAILED', errorText(error)); }
  }

  listCapabilities(): CapabilityDescriptor[] {
    return Object.entries(commands).map(([operation, entry]) => ({
      operation, description: entry.description, parameters: structuredClone(entry.parameters),
      returns: structuredClone(entry.returns), mutates: true, atomic: true, undoable: true,
      execution: 'synchronous', batchable: true, requiredRevision: true,
    }));
  }

  describeCapabilities(objectId: string): AgentResult<AgentObjectCapability[]> {
    const snapshot = this.store.getSnapshot(), project = snapshot.project;
    if (!owns(project.objectsById, objectId)) return failure('UNKNOWN_OBJECT', `Object "${objectId}" does not exist.`);
    const target = project.objectsById[objectId];
    try {
      const results: AgentObjectCapability[] = (Object.entries(objectTargets) as [AgentCommandName, string][]).map(([operation, targetParameter]) => {
        const entry = entryFor(operation);
        if (!('type' in entry.parameters) || entry.parameters.type !== 'object') {
          throw new Error(`Operation "${operation}" has no object parameter schema.`);
        }
        const requiredParameters = targetParameter === 'ids' ? ['ids'] :
          targetParameter === 'source.objectId' ? ['source.kind', 'source.elementId', 'target'] :
          operation === 'snapCoincidentFeatures' ? ['kind', 'stationaryObjectIds', 'tolerance', 'feature', 'source.kind', 'source.sourceId', 'source.elementId', 'target'] :
            (entry.parameters.required ?? []).filter(name => name !== targetParameter);
        const base = { operation, targetParameter, requiredParameters };
        if (target.locked) return { ...base, status: 'unavailable' as const, reason: `"${target.name}" is locked. Unlock it first.` };
        const allowedKinds = targetKinds[operation];
        if (allowedKinds && !allowedKinds.includes(target.kind)) {
          return { ...base, status: 'unavailable' as const, reason: `Requires an object of kind ${allowedKinds.join(' or ')}.` };
        }
        if (['updateJoint', 'setJointLimits', 'setJointPose', 'setJointDuration', 'setJointKeyframes', 'clearJointKeyframes', 'setJointAnimation'].includes(operation)) {
          try { protectMechanismJoint(project, objectId); }
          catch (error) { return { ...base, status: 'unavailable' as const, reason: errorText(error) }; }
        }
        if (operation === 'mirrorObjectCopy' && subtreeIds(project, objectId).some(id => !!project.objectsById[id].joint)) {
          return { ...base, status: 'unavailable' as const, reason: 'Mirroring a jointed subtree is not supported.' };
        }
        if (operation === 'mirrorObjectCopy' && subtreeIds(project, objectId).some(id => !!project.objectsById[id].skin)) {
          return { ...base, status: 'unavailable' as const, reason: SKIN_MIRROR_BLOCKED };
        }
        if (operation === 'bindSkin' && !ancestorJoints(project, objectId).length) {
          return { ...base, status: 'unavailable' as const, reason: 'Place the editable mesh under at least one joint before binding.' };
        }
        if (['setSkinVertexWeights', 'autoWeightSkin', 'paintSkinWeights', 'limitSkinInfluences', 'pruneSkinWeights', 'mirrorSkinWeights'].includes(operation) && !target.skin) {
          return { ...base, status: 'unavailable' as const, reason: 'Bind the mesh before editing skin weights.' };
        }
        const args = capabilitySample(operation, project, target) ??
          (requiredParameters.length ? undefined : { [targetParameter]: objectId });
        if (args !== undefined) {
          const probe = this.probeOperation(operation, args);
          if (!probe.ok) throw new Error(probe.error);
          if (!probe.result.available) return { ...base, status: 'unavailable' as const, reason: probe.result.reason };
        }
        return { ...base, status: requiredParameters.length ? 'requires-arguments' as const : 'available' as const };
      });
      const cadReason = cadEditReason(project, objectId), edgeReason = cadEdgeReason(project, objectId), appearanceReason = cadAppearanceReason(project, objectId);
      for (const operation of ['applyCadFeature', 'applyCadBoolean', 'editCadFeature', 'editCadFeatureChanges', 'repairCadFeature', 'retessellateCad']) {
        const reason = operation === 'applyCadFeature' || operation === 'applyCadBoolean' ? cadReason : appearanceReason;
        results.push({ operation, targetParameter: operation === 'applyCadBoolean' ? 'targetObjectId' : 'objectId',
          status: reason ? 'unavailable' : 'requires-arguments',
          requiredParameters: operation === 'applyCadBoolean' ? ['toolObjectId', 'operation'] :
            operation === 'retessellateCad' ? ['tolerance'] : operation === 'repairCadFeature' ? ['repairToken', 'edgeIds OR selectedFaceIds'] :
              operation === 'editCadFeatureChanges' ? ['operationId', 'changes'] : operation === 'editCadFeature' ? ['operationId', 'feature'] : ['feature'],
          reason: reason ?? (operation === 'applyCadFeature' ? edgeReason : undefined) });
      }
      return success(results, snapshot.revision);
    } catch (error) { return failure('COMMAND_FAILED', errorText(error)); }
  }

  getProject(): AgentResult<Project> {
    const snapshot = this.store.getSnapshot();
    return success(detachedProject(snapshot.project), snapshot.revision);
  }

  getProjectSummary(): AgentResult<AgentSceneSummary> {
    const snapshot = this.store.getSnapshot(), project = snapshot.project;
    const objects = Object.values(project.objectsById);
    return success({
      id: project.id, name: project.name, rootObjectIds: [...project.rootObjectIds],
      totalObjects: objects.length, truncated: objects.length > 150,
      objects: objects.slice(0, 150).map(object => ({
        id: object.id, name: object.name, kind: object.kind, parentId: object.parentId,
        childIds: [...object.childIds], sourceId: object.sourceId, materialId: object.materialId,
        joint: object.joint ? cloneDocument(object.joint) : undefined, skinned: !!object.skin,
      })),
      materials: Object.values(project.materialsById).map(material => ({ id: material.id, name: material.name })),
      assets: Object.values(project.assetsById).map(imageSummary),
      animations: animationNames(project),
      mechanisms: Object.values(project.mechanismsById).slice(0, 128).map(({ id, name, rootId, controls, actions }) =>
        ({ id, name, rootId, controlCount: controls.length, actionCount: actions.length })),
    }, snapshot.revision);
  }

  inspectScene(filter: { rootId?: string; kind?: SceneObject['kind']; offset?: number; limit?: number } = {}): AgentResult<unknown> {
    const snapshot = this.store.getSnapshot();
    try {
      assertParameters(filter, object({ rootId: stringId, kind: { type: 'string', enum: ['module', 'assembly', 'mesh', 'joint', 'connector', 'bone'] },
        offset: { type: 'integer', minimum: 0 }, limit: { type: 'integer', minimum: 1, maximum: 128 } }, []));
      const project = snapshot.project, ids = filter.rootId ? subtreeIds(project, filter.rootId) : Object.keys(project.objectsById);
      const objects = ids.map(id => project.objectsById[id]).filter(object => !filter.kind || object.kind === filter.kind);
      const offset = filter.offset ?? 0, limit = filter.limit ?? 64;
      const ownerIds = new Set(ids);
      const canvases = Object.values(project.referenceCanvasesById ?? {}).filter(canvas =>
        !filter.rootId || canvas.placement.ownerId !== null && ownerIds.has(canvas.placement.ownerId));
      return success(cloneDocument({ projectId: project.id, name: project.name, rootObjectIds: project.rootObjectIds,
        total: objects.length, offset, limit, nextOffset: offset + limit < objects.length ? offset + limit : null,
        referenceCanvases: { total: canvases.length, offset, limit, nextOffset: offset + limit < canvases.length ? offset + limit : null,
          items: canvases.slice(offset, offset + limit).map(canvas => ({ ...canvas, referenceStatus: imageReferenceStatus(project, canvas.placement) })) },
        objects: objects.slice(offset, offset + limit).map(object => {
          const source = project.geometrySourcesById[object.sourceId ?? ''];
          return { id: object.id, name: object.name, kind: object.kind, parentId: object.parentId, sourceId: object.sourceId,
            representation: source?.type, materialId: object.materialId, locked: object.locked, skinned: !!object.skin,
            visible: object.visible, exportIncluded: object.exportIncluded, transform: object.transform,
            ...(object.imagePlacement ? { imagePlacement: object.imagePlacement, referenceStatus: imageReferenceStatus(project, object.imagePlacement.placement) } : {}),
            childCount: object.childIds.length, ...(source?.type === 'cad' ? { cad: { volume: source.display.volume,
              triangles: source.display.indices.length / 3, faces: source.display.faces.length, edges: source.display.edges.length,
              historySteps: source.history.length, displayDetail: { tolerance: source.tolerance, angularTolerance: source.angularTolerance ?? .2 },
              exportDetail: source.exportDetail, appearanceWarnings: source.appearanceDiagnostics?.length ?? 0 } } : {}),
          };
        }) }), snapshot.revision);
    } catch (error) { return failure('INVALID_ARGUMENT', errorText(error)); }
  }

  listAssets(): AgentResult<AgentImageSummary[]> {
    const snapshot = this.store.getSnapshot();
    return success(Object.values(snapshot.project.assetsById).map(imageSummary), snapshot.revision);
  }
  getMaterial(materialId: string): AgentResult<MaterialDefinition> {
    const snapshot = this.store.getSnapshot();
    if (!owns(snapshot.project.materialsById, materialId)) return failure('UNKNOWN_MATERIAL', `Material "${materialId}" does not exist.`);
    return success(cloneDocument(snapshot.project.materialsById[materialId]), snapshot.revision);
  }

  listMaterials(options: { offset?: number; limit?: number } = {}): AgentResult<{ materials: MaterialDefinition[]; total: number; nextOffset: number | null }> {
    const snapshot = this.store.getSnapshot();
    try {
      assertParameters(options, object({ offset: { type: 'integer', minimum: 0 }, limit: { type: 'integer', minimum: 1, maximum: 128 } }, []));
      const all = Object.values(snapshot.project.materialsById), offset = options.offset ?? 0, limit = options.limit ?? 64;
      return success({ materials: cloneDocument(all.slice(offset, offset + limit)), total: all.length,
        nextOffset: offset + limit < all.length ? offset + limit : null }, snapshot.revision);
    } catch (error) { return failure('INVALID_ARGUMENT', errorText(error)); }
  }

  getAsset(id: string): AgentResult<Asset> {
    const snapshot = this.store.getSnapshot();
    if (!owns(snapshot.project.assetsById, id)) return failure('UNKNOWN_ASSET', `Asset "${id}" does not exist.`);
    return success(detachedAsset(snapshot.project.assetsById[id]), snapshot.revision);
  }

  getObject(id: string): AgentResult<SceneObject> {
    const snapshot = this.store.getSnapshot();
    try { return success(cloneDocument(objectById(snapshot.project, id)), snapshot.revision); }
    catch (error) { return failure('UNKNOWN_OBJECT', errorText(error)); }
  }

  listObjects(filter: { kind?: SceneObject['kind']; rootId?: string } = {}): AgentResult<SceneObject[]> {
    const snapshot = this.store.getSnapshot();
    try {
      const ids = filter.rootId ? subtreeIds(snapshot.project, filter.rootId) :
        snapshot.project.rootObjectIds.flatMap(root => subtreeIds(snapshot.project, root));
      return success(ids.map(id => snapshot.project.objectsById[id]).filter(item => !filter.kind || item.kind === filter.kind)
        .map(item => cloneDocument(item)), snapshot.revision);
    } catch (error) { return failure('UNKNOWN_OBJECT', errorText(error)); }
  }

  getHierarchy(rootId?: string): AgentResult<HierarchyNode[]> {
    const snapshot = this.store.getSnapshot();
    try {
      const build = (id: string): HierarchyNode => {
        const item = objectById(snapshot.project, id);
        return { object: cloneDocument(item), children: item.childIds.map(build) };
      };
      return success((rootId ? [rootId] : snapshot.project.rootObjectIds).map(build), snapshot.revision);
    } catch (error) { return failure('UNKNOWN_OBJECT', errorText(error)); }
  }

  getEditableMeshPreview(id: string, bakeScale = false): AgentResult<ReturnType<typeof getEditableSource>> {
    const snapshot = this.store.getSnapshot();
    try { return success(cloneDocument(getEditableSource(snapshot.project, id, bakeScale)), snapshot.revision); }
    catch (error) { return failure('COMMAND_FAILED', errorText(error)); }
  }

  resolveMeshAnchor(anchor: MeshAnchor): AgentResult<Vec3> {
    const snapshot = this.store.getSnapshot();
    try { return success(resolveMeshAnchor(snapshot.project, anchor), snapshot.revision); }
    catch (error) { return failure('COMMAND_FAILED', errorText(error)); }
  }

  inspectMoveAnchors(input: unknown): AgentResult<unknown> {
    const snapshot = this.store.getSnapshot();
    try {
      const { objectId, offset = 0, limit = 64 } = moveInspectionInput.parse(input);
      const anchors = listMoveCandidates(snapshot.project, objectId);
      return success({ objectId, units: 'meters', anchors: anchors.slice(offset, offset + limit),
        total: anchors.length, offset, nextOffset: offset + limit < anchors.length ? offset + limit : null,
        diagnostics: moveAnchorDiagnostics(snapshot.project, objectId) }, snapshot.revision);
    } catch (error) { return failure('COMMAND_FAILED', errorText(error)); }
  }
  async extractFaceSketch(input: unknown): Promise<AgentResult<FaceSketchSnapshot>> {
    const snapshot = this.store.getSnapshot();
    try {
      const { objectId, faceIds, requestId = newId() } = faceSketchInput.parse(input);
      return await this.withReadRequest<FaceSketchSnapshot>(requestId, async signal => {
        try {
          const result = await captureFaceSketch(snapshot.project, objectId, faceIds, signal);
          const current = this.store.getSnapshot();
          if (current.project !== snapshot.project || current.revision !== snapshot.revision) return failure('STALE_REVISION', 'Document changed during face extraction. Inspect and retry.');
          return success(result, snapshot.revision);
        } catch (cause) { return failure(signal.aborted ? 'CANCELLED' : 'FACE_SKETCH_REJECTED', errorText(cause)); }
      });
    } catch (cause) { return failure('FACE_SKETCH_REJECTED', errorText(cause)); }
  }
  editSketchProfile(input: unknown): AgentResult<CadSketch> {
    try { return success(editSketchProfile(input), this.store.getSnapshot().revision); }
    catch (cause) { return failure('SKETCH_EDIT_REJECTED', errorText(cause)); }
  }
  sketchToFaceSplit(input: unknown): AgentResult<Extract<CadFeature, { kind: 'face-split' }>> {
    const snapshot = this.store.getSnapshot();
    try {
      const { objectId, sourceId, faceId, sketch } = sketchSplitInput.parse(input);
      return success(sketchToFaceSplit(snapshot.project, objectId, sourceId, faceId, sketch), snapshot.revision);
    } catch (cause) { return failure('SKETCH_SPLIT_REJECTED', errorText(cause)); }
  }

  validate(project?: Project): AgentResult<ValidationIssue[]> {
    const snapshot = this.store.getSnapshot();
    return success(validateProject(project ?? snapshot.project), snapshot.revision);
  }

  describeMechanism(id: string): AgentResult<unknown> {
    const snapshot = this.store.getSnapshot();
    try {
      const compiled = compiledMechanism(snapshot.project, id);
      return success({
        definition: cloneDocument(mechanismById(snapshot.project, id)),
        ownedJointIds: [...compiled.ownedJointIds], externalJointIds: [...compiled.externalJointIds],
        orderedConstraintIds: compiled.orderedConstraints.map(constraint => constraint.id),
        defaultPose: previewMechanism(snapshot.project, id),
      }, snapshot.revision);
    } catch (error) { return failure('MECHANISM_INVALID', errorText(error)); }
  }

  previewMechanismPose(id: string, controls: ControlValues = {}, inputPose: ControlValues = {}): AgentResult<unknown> {
    const snapshot = this.store.getSnapshot();
    try {
      assertParameters(controls, controlValuesSchema, 'controls');
      assertParameters(inputPose, controlValuesSchema, 'inputPose');
      const solved = previewMechanism(snapshot.project, id, controls, inputPose);
      if (!solved.ok) return failure('SOLVE_FAILED', solved.diagnostics.map(d => `${d.code}: ${d.message}`).join('; '),
        { issues: solved.diagnostics.map(d => ({ code: d.code, message: d.message, objectId: d.jointId })) });
      return success(cloneDocument(solved), snapshot.revision);
    } catch (error) { return failure('MECHANISM_INVALID', errorText(error)); }
  }

  validateMechanismEnvelope(id: string, controlId: string, min: number, max: number, samples = 33): AgentResult<unknown> {
    const snapshot = this.store.getSnapshot();
    try {
      if (!Number.isFinite(min) || !Number.isFinite(max) || min > max || !Number.isInteger(samples) || samples < 2 || samples > 256) {
        return failure('INVALID_ARGUMENT', 'Envelope requires finite increasing bounds and 2–256 samples.');
      }
      const compiled = compiledMechanism(snapshot.project, id);
      if (!compiled.definition.controls.some(control => control.id === controlId)) return failure('INVALID_ARGUMENT', 'Unknown envelope control.');
      const failures: unknown[] = [];
      let maximumResidual = 0;
      for (let index = 0; index < samples; index++) {
        const value = index === 0 ? min : index === samples - 1 ? max : min + (max - min) * index / (samples - 1);
        const solved = previewMechanism(snapshot.project, id, { [controlId]: value });
        if (!solved.ok) failures.push({ index, value, diagnostics: solved.diagnostics });
        else maximumResidual = Math.max(maximumResidual, ...Object.values(solved.residuals).map(Math.abs));
      }
      return success({ mechanismId: id, controlId, min, max, samples, scope: 'One-control samples; all other controls at authored defaults. Not a continuous or mesh collision certification.',
        valid: failures.length === 0, failures, maximumResidual }, snapshot.revision);
    } catch (error) { return failure('MECHANISM_INVALID', errorText(error)); }
  }

  call(operation: string, args: unknown, expectedRevision?: number): AgentResult<unknown> {
    if (!hasCommand(operation)) return failure('UNKNOWN_OPERATION', `Unknown agent operation "${operation}".`);
    const entry = entryFor(operation);
    try { assertCommandArguments(entry, args); }
    catch (error) { return failure('INVALID_ARGUMENT', errorText(error)); }
    if (operation.toLowerCase().includes('mechanism') && !Number.isSafeInteger(expectedRevision)) {
      return failure('REVISION_REQUIRED', 'Mechanism mutations require expectedRevision from the latest scene read.');
    }
    if (expectedRevision !== undefined && expectedRevision !== this.store.getSnapshot().revision) {
      return failure('STALE_REVISION', 'The document changed since the agent last read it. Read the new revision before editing.');
    }
    let result: unknown;
    try {
      this.store.execute(`Agent ${operation}`, draft => { result = entry.apply(draft, args); });
      return success(cloneDocument(result), this.store.getSnapshot().revision);
    } catch (error) { return failure('COMMAND_FAILED', errorText(error)); }
  }

  run<K extends AgentCommandName>(operation: K, args: AgentArguments<K>, expectedRevision?: number):
  AgentResult<AgentCommandResult<K>> {
    return this.call(operation, args, expectedRevision) as AgentResult<AgentCommandResult<K>>;
  }

  probeOperation(operation: string, args: unknown): AgentResult<{ available: boolean; reason?: string }> {
    if (!hasCommand(operation)) return failure('UNKNOWN_OPERATION', `Unknown agent operation "${operation}".`);
    const entry = entryFor(operation);
    try { assertCommandArguments(entry, args); }
    catch (error) { return failure('INVALID_ARGUMENT', errorText(error)); }
    const snapshot = this.store.getSnapshot(), draft = cloneDocument(snapshot.project);
    try {
      entry.apply(draft, args);
      const issues = validateProject(draft);
      if (issues.length) return success({ available: false, reason: issues.map(issue => issue.message).join('; ') }, snapshot.revision);
      protectConstructionDependencies(snapshot.project, draft);
      protectSkinBindings(snapshot.project, draft);
      protectMechanismBindings(snapshot.project, draft);
      return success({ available: true }, snapshot.revision);
    } catch (error) {
      return success({ available: false, reason: errorText(error) }, snapshot.revision);
    }
  }

  runAssembly(recipe: MechanicalRecipe, duration: number, revision: number, parentId?: string, replaceRoot?: string) {
    // Only schema-bounded, internally generated commands can exceed the public script limit.
    const script = assemblyScript(mechanicalRecipe.parse(recipe), duration, parentId);
    // Root + rename, 24 joints x 3, 96 parts x (5 + one material).
    return { script, result: this.executeSteps(script.steps, revision, 650, replaceRoot) };
  }

  runAgentScript(steps: readonly AgentStep[], expectedRevision?: number) {
    return this.executeSteps(steps, expectedRevision, 64);
  }

  private executeSteps(steps: readonly AgentStep[], expectedRevision: number | undefined, limit: number, replaceRoot?: string):
  AgentResult<{ appliedSteps: number; results: unknown[] }> {
    if (!Array.isArray(steps) || !steps.length) return failure('INVALID_ARGUMENT', 'An agent script needs at least one step.');
    if (steps.length > limit) return failure('INVALID_ARGUMENT', 'An agent script supports at most ' + limit + ' steps.');
    if (steps.some(step => typeof step?.operation === 'string' && step.operation.toLowerCase().includes('mechanism')) && !Number.isSafeInteger(expectedRevision)) {
      return failure('REVISION_REQUIRED', 'Scripts containing mechanism mutations require expectedRevision.');
    }
    if (expectedRevision !== undefined && expectedRevision !== this.store.getSnapshot().revision) {
      return failure('STALE_REVISION', 'The document changed since the agent last read it. Read the new revision before editing.');
    }
    const results: unknown[] = [];
    let failedStep = 0;
    try {
      this.store.execute('Agent script', draft => {
        steps.forEach((step, index) => {
          failedStep = index;
          if (index === 0 && replaceRoot) {
            // Reuse the root result slot. All descendant edits share the same undo transaction.
            const root = draft.objectsById[replaceRoot];
            if (step.operation !== 'addContainer' || root?.kind !== 'module') throw Error('Invalid rebuild root');
            for (const child of [...root.childIds]) deleteObject(draft, child);
            results.push(replaceRoot);
            return;
          }
          if (!step || typeof step.operation !== 'string' || !hasCommand(step.operation)) {
            throw new Error(`Unknown agent operation at step ${index}.`);
          }
          const args = resolveStepReferences(step.args, results, index);
          const entry = entryFor(step.operation);
          assertCommandArguments(entry, args, `steps[${index}].args`);
          results.push(entry.apply(draft, args));
        });
      });
      return success({ appliedSteps: steps.length, results: cloneDocument(results) }, this.store.getSnapshot().revision);
    } catch (error) { return failure('STEP_FAILED', errorText(error), { failedStep }); }
  }

  importComponent(component: Project, parentId?: string, expectedRevision?: number): AgentResult<string[]> {
    if (expectedRevision !== undefined && expectedRevision !== this.store.getSnapshot().revision) {
      return failure('STALE_REVISION', 'The document changed since the agent last read it. Read the new revision before editing.');
    }
    let ids: string[] = [];
    try {
      this.store.execute('Agent import component', draft => { ids = importComponentProject(draft, component, parentId); });
      return success(ids, this.store.getSnapshot().revision);
    } catch (error) { return failure('COMMAND_FAILED', errorText(error)); }
  }

  extractComponent(rootId: string): AgentResult<Project> {
    const snapshot = this.store.getSnapshot();
    try { return success(detachedProject(extractComponentProject(snapshot.project, rootId)), snapshot.revision); }
    catch (error) { return failure('COMMAND_FAILED', errorText(error)); }
  }

  replaceProject(project: Project, expectedRevision?: number): AgentResult<null> {
    if (expectedRevision !== undefined && expectedRevision !== this.store.getSnapshot().revision) {
      return failure('STALE_REVISION', 'The document changed since the agent last read it. Read the new revision before editing.');
    }
    try { this.store.replaceProject(project); return success(null, this.store.getSnapshot().revision); }
    catch (error) { return failure('COMMAND_FAILED', errorText(error)); }
  }

  async resolveAttachment(rootId: string, address: ConnectionAddress): Promise<AgentResult<AgentAttachment>> {
    const snapshot = this.store.getSnapshot();
    try {
      const scene = await buildExportScene(snapshot.project, rootId);
      try {
        const instance = createModuleInstance(scene, address.instanceId);
        const result = attachmentData(resolveAttachment(instance, address));
        if (this.store.getSnapshot().revision !== snapshot.revision) return failure('STALE_REVISION', 'The document changed while resolving its attachment.');
        return success(result, snapshot.revision);
      } finally { disposeObjectResources(scene); }
    } catch (error) { return failure('COMMAND_FAILED', errorText(error)); }
  }

  async previewJointPose(rootId: string, jointId: string, value: number):
  Promise<AgentResult<AgentAttachment[]>> {
    const snapshot = this.store.getSnapshot(), draft = cloneDocument(snapshot.project);
    try {
      setJointPose(draft, jointId, value);
      const scene = await buildExportScene(draft, rootId);
      try {
        const instance = createModuleInstance(scene, 'preview');
        const results: AgentAttachment[] = [];
        for (const connector of instance.definition.connectors.values()) {
          const node = draft.objectsById[connector.metadata.objectId];
          let ancestor = node?.parentId;
          while (ancestor && ancestor !== jointId) ancestor = draft.objectsById[ancestor]?.parentId;
          if (ancestor !== jointId) continue;
          for (const pointId of [undefined, ...connector.metadata.connectionPoints.map(point => point.pointId)]) {
            results.push(attachmentData(resolveAttachment(instance, {
              instanceId: 'preview', connectorId: connector.metadata.connectorId, pointId,
            })));
          }
        }
        if (this.store.getSnapshot().revision !== snapshot.revision) return failure('STALE_REVISION', 'The document changed while previewing the joint.');
        return success(results, snapshot.revision);
      } finally { disposeObjectResources(scene); }
    } catch (error) { return failure('COMMAND_FAILED', errorText(error)); }
  }

  private async withReadRequest<T>(requestId: string, work: (signal: AbortSignal) => Promise<AgentResult<T>>): Promise<AgentResult<T>> {
    if (this.requests.has(requestId)) return failure('REQUEST_ID_IN_USE', 'Use a distinct running requestId.');
    if (this.requests.size >= 4) return failure('BUSY', 'At most four preparations may be pending.');
    const controller = new AbortController();
    this.requests.set(requestId, controller);
    try {
      const result = await work(controller.signal);
      return controller.signal.aborted ? failure('CANCELLED', 'Preparation cancelled; no artifacts were delivered or committed.') : result;
    } finally { this.requests.delete(requestId); }
  }
  private exportFailure(error: unknown, rootId: string): AgentResult<never> {
    return { ok: false, code: error instanceof CadExportError ? error.code : errorText(error).startsWith('CANCELLED') ? 'CANCELLED' : 'EXPORT_FAILED',
      error: errorText(error), revision: this.store.getSnapshot().revision,
      details: { rootId, nativeUnchanged: true, ...(error instanceof CadExportError ? error.details : {}) } };
  }

  async exportGlb(rootId: string, options: ExportOptions = {}, requestId = newId()): Promise<AgentResult<{ bytes: ArrayBuffer; report: ExportReport }>> {
    const snapshot = this.store.getSnapshot();
    return this.withReadRequest(requestId, async signal => { try {
      const result = await exportGlb(snapshot.project, rootId, options, signal);
      if (this.store.getSnapshot().revision !== snapshot.revision) return failure('STALE_REVISION', 'The document changed during export; retry against the new revision.');
      return success(result, snapshot.revision);
    } catch (error) { return this.exportFailure(error, rootId); } });
  }

  private pruneExportPlans(): void {
    const snapshot = this.store.getSnapshot();
    for (const [id, plan] of this.exportPlans) {
      if (plan.expires <= Date.now() || plan.project !== snapshot.project || plan.revision !== snapshot.revision) this.exportPlans.delete(id);
    }
  }

  async prepareExport(rootId: string, options: ExportOptions, expectedRevision: number, runtimeRig = false,
    requestId = newId()): Promise<AgentResult<{ planId: string; report: ExportReport; requiresConfirmation: boolean;
      artifacts: { filename: string; byteLength: number }[]; expiresInSeconds: number }>> {
    const snapshot = this.store.getSnapshot();
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision !== snapshot.revision) return failure('STALE_REVISION', 'Export preparation requires the current expectedRevision.');
    if (this.requests.has(requestId)) return failure('REQUEST_ID_IN_USE', 'Use a distinct requestId.');
    if (this.requests.size >= 4) return failure('BUSY', 'At most four agent preparations may be pending.');
    const controller = new AbortController();
    this.requests.set(requestId, controller);
    try {
      const resolved = readExportOptions(options), object = objectById(snapshot.project, rootId);
      const pair = runtimeRig ? await exportRigPair(snapshot.project, rootId, resolved, controller.signal) : undefined;
      const glb = pair ? { bytes: pair.glbBytes, report: pair.report } : await exportGlb(snapshot.project, rootId, resolved, controller.signal);
      if (controller.signal.aborted) return failure('CANCELLED', 'Export preparation cancelled.');
      if (this.store.getSnapshot().project !== snapshot.project || this.store.getSnapshot().revision !== snapshot.revision)
        return failure('STALE_REVISION', 'The document changed during evaluation; no export plan was retained.');
      this.pruneExportPlans();
      if (this.exportPlans.size >= 2) this.exportPlans.delete(this.exportPlans.keys().next().value!);
      const heldBytes = [...this.exportPlans.values()].reduce((sum, plan) => sum + plan.glbBytes.byteLength + (plan.sidecarBytes?.byteLength ?? 0), 0);
      if (heldBytes + glb.bytes.byteLength + (pair?.sidecarBytes.byteLength ?? 0) > 128 * 1024 * 1024)
        return failure('EXPORT_PLAN_BUDGET', 'Retained export plans exceed 128 MiB. Release an old plan or choose coarser quality.');
      const planId = newId(), requiresConfirmation = !!resolved.cadDetail ||
        !!resolved.cadQuality && resolved.cadQuality.preset !== 'native' || !!resolved.bodyQuality && Object.keys(resolved.bodyQuality).length > 0;
      this.exportPlans.set(planId, { project: snapshot.project, revision: snapshot.revision, expires: Date.now() + 300_000,
        rootId, requiresConfirmation, glbBytes: glb.bytes, sidecarBytes: pair?.sidecarBytes, report: cloneDocument(glb.report) });
      const stem = safeFileStem(object.name);
      return success({ planId, report: cloneDocument(glb.report), requiresConfirmation, expiresInSeconds: 300,
        artifacts: [{ filename: `${stem}.glb`, byteLength: glb.bytes.byteLength },
          ...(pair ? [{ filename: `${stem}.mechanism.json`, byteLength: pair.sidecarBytes.byteLength }] : [])] }, snapshot.revision);
    } catch (error) { return controller.signal.aborted ? failure('CANCELLED', errorText(error)) : this.exportFailure(error, rootId); }
    finally { this.requests.delete(requestId); }
  }

  getExportPlanArtifacts(planId: string, expectedRevision: number, approve = false):
    AgentResult<{ rootId: string; glbBytes: ArrayBuffer; sidecarBytes?: Uint8Array; report: ExportReport }> {
    const snapshot = this.store.getSnapshot(), plan = this.exportPlans.get(planId);
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision !== snapshot.revision || plan &&
      (plan.project !== snapshot.project || plan.revision !== snapshot.revision)) {
      this.exportPlans.delete(planId);
      return failure('STALE_REVISION', 'Re-evaluate this plan against the current scene; no artifacts were delivered.');
    }
    if (!plan || plan.expires <= Date.now()) {
      this.exportPlans.delete(planId);
      return failure('EXPORT_PLAN_EXPIRED', 'Unknown/expired export plan; prepare again. Plans are private to this editor session.');
    }
    if (plan.requiresConfirmation && approve !== true) return failure('EXPORT_CONFIRMATION_REQUIRED',
      'Read the measured plan report and explicitly approve:true to deliver this non-Native export.');
    return success({ rootId: plan.rootId, glbBytes: plan.glbBytes.slice(0), sidecarBytes: plan.sidecarBytes?.slice(),
      report: cloneDocument(plan.report) }, snapshot.revision);
  }

  releaseExportPlan(planId: string): AgentResult<{ released: boolean }> {
    return success({ released: this.exportPlans.delete(planId) }, this.store.getSnapshot().revision);
  }

  async deliverExport(planId: string, expectedRevision: number, approve = false, destination: 'downloads' | 'workspace' = 'downloads'): Promise<AgentResult<unknown>> {
    if (typeof approve !== 'boolean' || !['downloads', 'workspace'].includes(destination)) return failure('INVALID_ARGUMENT', 'approve must be boolean; destination is downloads or workspace.');
    const artifacts = this.getExportPlanArtifacts(planId, expectedRevision, approve);
    if (!artifacts.ok) return artifacts;
    const object = this.getObject(artifacts.result.rootId);
    if (!object.ok) return object;
    return deliverExportArtifacts(object.result.name, artifacts.revision, artifacts.result, destination);
  }

  bakeMechanismAction(id: string, actionId: string, options: BakeOptions = {}): AgentResult<unknown> {
    const snapshot = this.store.getSnapshot();
    try {
      assertParameters(options, bakeOptionsSchema, 'options');
      const result = bakeMechanismAction(snapshot.project, id, actionId, options);
      if (!result.ok) return failure('BAKE_FAILED', result.diagnostics.map(d => `${d.code}: ${d.message}`).join('; '),
        { issues: result.diagnostics.map(d => ({ code: d.code, message: d.message, objectId: d.jointId })) });
      return success(cloneDocument(result.bake), snapshot.revision);
    } catch (error) { return failure('BAKE_FAILED', errorText(error)); }
  }

  async exportRuntimeRig(rootId: string, options: ExportOptions = {}, requestId = newId()): Promise<AgentResult<Awaited<ReturnType<typeof exportMechanismPair<ExportReport>>>>> {
    const snapshot = this.store.getSnapshot();
    return this.withReadRequest(requestId, async signal => { try {
      const result = await exportRigPair(snapshot.project, rootId, options, signal);
      if (this.store.getSnapshot().revision !== snapshot.revision) return failure('STALE_REVISION', 'The document changed during paired export; retry.');
      return success(result, snapshot.revision);
    } catch (error) { return this.exportFailure(error, rootId); } });
  }

  async encodeProject(): Promise<AgentResult<Uint8Array>> {
    const snapshot = this.store.getSnapshot();
    try {
      const bytes = await encodeProject(snapshot.project);
      if (this.store.getSnapshot().revision !== snapshot.revision) return failure('STALE_REVISION', 'The document changed during project encoding; retry.');
      return success(bytes, snapshot.revision);
    } catch (error) { return failure('COMMAND_FAILED', errorText(error)); }
  }

  async decodeProject(bytes: Uint8Array): Promise<AgentResult<Project>> {
    try { return success(await decodeProject(bytes), this.store.getSnapshot().revision); }
    catch (error) { return failure('COMMAND_FAILED', errorText(error)); }
  }

  async importImage(input: { filename: string; bytes: Uint8Array; target?: AgentImageTarget },
    expectedRevision?: number, signal?: AbortSignal): Promise<AgentResult<AgentImageSummary>> {
    if (!input || typeof input.filename !== 'string' || !input.filename.trim() ||
      !(input.bytes instanceof Uint8Array) || input.bytes.length === 0 ||
      input.bytes.length > IMAGE_LIMITS.maxBytes || !validImageTarget(input.target)) {
      return failure('INVALID_ARGUMENT', 'Import requires a named PNG/JPEG of at most 8 MiB and an optional valid material target.');
    }
    const snapshot = this.store.getSnapshot();
    if (expectedRevision !== undefined && expectedRevision !== snapshot.revision) {
      return failure('STALE_REVISION', 'The document changed since the agent last read it. Retry with the latest revision.');
    }
    const bytes = new Uint8Array(input.bytes);
    const target = input.target ? { ...input.target } : undefined;
    return this.addAsset(snapshot, 'Agent import image', () =>
      decodeImageFile(new File([bytes], input.filename)), target, signal);
  }

  async resizeImageAsset(input: { assetId: string; maxDimension: number; slot: AgentImageSlot; target?: AgentImageTarget },
    expectedRevision?: number, signal?: AbortSignal): Promise<AgentResult<AgentImageSummary>> {
    if (!input || typeof input.assetId !== 'string' || !input.assetId ||
      !Number.isSafeInteger(input.maxDimension) || input.maxDimension < 1 ||
      input.maxDimension > IMAGE_LIMITS.maxDimension ||
      (input.slot !== 'baseColor' && input.slot !== 'normal') ||
      !validImageTarget(input.target) || (input.target && input.target.slot !== input.slot)) {
      return failure('INVALID_ARGUMENT', 'Resize requires an asset ID, pixel limit, matching material slot and optional valid target.');
    }
    const snapshot = this.store.getSnapshot();
    if (expectedRevision !== undefined && expectedRevision !== snapshot.revision) {
      return failure('STALE_REVISION', 'The document changed since the agent last read it. Retry with the latest revision.');
    }
    if (!owns(snapshot.project.assetsById, input.assetId)) return failure('UNKNOWN_ASSET', `Asset "${input.assetId}" does not exist.`);
    const source = snapshot.project.assetsById[input.assetId];
    const target = input.target ? { ...input.target } : undefined;
    return this.addAsset(snapshot, 'Agent downscale image', () =>
      downscaleImage(source, input.maxDimension, input.slot === 'normal'), target, signal);
  }

  async generateNormalAsset(input: { assetId: string; options: HeightNormalOptions; materialId?: string },
    expectedRevision?: number, signal?: AbortSignal): Promise<AgentResult<AgentImageSummary>> {
    const options = object({
      strength: { type: 'number', minimum: 0, maximum: 100 },
      channel: { type: 'string', enum: ['luminance', 'alpha'] },
      boundary: { type: 'string', enum: ['clamp', 'wrap'] },
    });
    try {
      if (!input || typeof input.assetId !== 'string' || !input.assetId ||
        (input.materialId !== undefined && (typeof input.materialId !== 'string' || !input.materialId))) {
        throw new Error('Normal generation requires an asset ID and optional material ID.');
      }
      assertParameters(input.options, options);
    } catch (error) { return failure('INVALID_ARGUMENT', errorText(error)); }
    const snapshot = this.store.getSnapshot();
    if (expectedRevision !== undefined && expectedRevision !== snapshot.revision) {
      return failure('STALE_REVISION', 'The document changed since the agent last read it. Retry with the latest revision.');
    }
    if (!owns(snapshot.project.assetsById, input.assetId)) return failure('UNKNOWN_ASSET', `Asset "${input.assetId}" does not exist.`);
    const source = snapshot.project.assetsById[input.assetId];
    return this.addAsset(snapshot, 'Agent generate normal map', () =>
      makeNormalAsset(source, input.options), input.materialId ? { materialId: input.materialId, slot: 'normal' } : undefined, signal);
  }

  async saveAutosave(expectedRevision?: number): Promise<AgentResult<null>> {
    const snapshot = this.store.getSnapshot();
    if (expectedRevision !== undefined && expectedRevision !== snapshot.revision) {
      return failure('STALE_REVISION', 'The document changed since the agent last read it. Retry with the latest revision.');
    }
    try {
      this.store.assertWritable();
      await persistAutosave(snapshot.project);
      if (this.store.getSnapshot().revision !== snapshot.revision) {
        return failure('STALE_REVISION', 'The snapshot was saved, but the document changed during storage. Save the new revision too.');
      }
      return success(null, snapshot.revision);
    } catch (error) { return failure('COMMAND_FAILED', errorText(error)); }
  }

  async loadAutosave(expectedRevision?: number): Promise<AgentResult<Project | null>> {
    const revision = this.store.getSnapshot().revision;
    if (expectedRevision !== undefined && expectedRevision !== revision) {
      return failure('STALE_REVISION', 'The document changed since the agent last read it. Retry with the latest revision.');
    }
    try {
      const result = await readAutosave();
      if (this.store.getSnapshot().revision !== revision) return failure('STALE_REVISION', 'The document changed while reading autosave.');
      return success(result, revision);
    } catch (error) { return failure('COMMAND_FAILED', errorText(error)); }
  }

  async loadRecovery(expectedRevision?: number): Promise<AgentResult<Project | null>> {
    const revision = this.store.getSnapshot().revision;
    if (expectedRevision !== undefined && expectedRevision !== revision) {
      return failure('STALE_REVISION', 'The document changed since the agent last read it. Retry with the latest revision.');
    }
    try {
      const result = await readRecovery();
      if (this.store.getSnapshot().revision !== revision) return failure('STALE_REVISION', 'The document changed while reading recovery.');
      return success(result, revision);
    } catch (error) { return failure('COMMAND_FAILED', errorText(error)); }
  }
}

export const agentApi = new AgentSession();

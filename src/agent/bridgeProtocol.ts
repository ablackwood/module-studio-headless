export const MAX_EDITOR_RESULT_BYTES = 6 * 1024 * 1024;

export const editorMethods = [
  'modelingJob', 'expandModelingRecipe',
  'projectSummary', 'listCapabilities', 'listObjects', 'getObject', 'getHierarchy',
  'listAssets', 'describeCapabilities', 'getEditableMeshPreview', 'validate',
  'probeOperation', 'runOperation', 'runScript', 'resolveAttachment',
  'previewJointPose',
  'describeMechanism', 'previewMechanismPose', 'validateMechanismEnvelope', 'bakeMechanismAction',
  'inspectSolidBody', 'previewSolidBoolean', 'applySolidBoolean', 'editSolidBooleanOperation', 'cancelSolidBoolean',
  'inspectCadBody', 'applyCadFeature', 'editCadFeature', 'editCadFeatureChanges', 'repairCadFeature', 'applyCadBoolean', 'retessellateCad',
  'inspectScene', 'cancelOperation',
  'getMaterial', 'listMaterials', 'inspectMoveAnchors',
  'extractFaceSketch', 'editSketchProfile', 'sketchToFaceSplit',
  'inspectSketches', 'finishSketch', 'editSavedSketch', 'discardSketch',
  'createParametricPart', 'inspectPartParameters', 'updatePartParameters', 'inspectEngineering', 'evaluateEngineering', 'editEngineering', 'solveSketch', 'measureBody',
] as const;
export type EditorMethod = typeof editorMethods[number];

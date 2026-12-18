import type { MechanismDefinition } from '../mechanism/types';
export type Vec3 = [number, number, number];
export type Quat = [number, number, number, number];
export interface Transform { position: Vec3; rotation: Quat; scale: Vec3 }
export interface ConnectionOrigin { position: Vec3; rotation: Quat }
export interface ConnectionPoint extends ConnectionOrigin {
  pointId: string;
  cavityLabel: string;
  physicalObjectId?: string;
}
export interface ConnectorMetadata {
  connectorId: string;
  connectionType?: 'electrical' | 'coolant';
  designation: string;
  partNumber?: string;
  cavityCount?: number;
  connectionOrigin: ConnectionOrigin;
  connectionPoints: ConnectionPoint[];
}
export interface ModuleMetadata {
  moduleDefinitionId: string;
  manufacturer?: string;
  partNumber?: string;
  description?: string;
}
export interface JointKeyframe { time: number; value: number; easing?: 'easeInOut' }
export interface JointAnimation {
  name: string;
  duration: number;
  keyframes: JointKeyframe[];
}
export interface JointDefinition {
  axis: Vec3;
  motion: 'rotate' | 'translate';
  limits: { min: number; max: number };
  restValue: number;
  duration?: number;
  keyframes?: JointKeyframe[];
  animations?: JointAnimation[];
}
export type TintRegion = 'skin' | 'top' | 'trousers' | 'hi-vis' | 'hair';
export interface BoneDefinition {
  /** Authored posed local TRS when posing outside a clip; rest/bind local TRS lives on SceneObject.transform. */
  pose?: Transform;
  /** True for leaf attachment sockets (e.g. attach-hand-r) skipped by automatic weighting. */
  attachment?: boolean;
}
export interface BoneTranslationKey { time: number; value: Vec3 }
export interface BoneRotationKey { time: number; value: Quat }
export interface BoneScaleKey { time: number; value: Vec3 }
export interface BoneTrack {
  translation?: BoneTranslationKey[];
  rotation?: BoneRotationKey[];
  scale?: BoneScaleKey[];
}
export interface CharacterClip {
  id: string;
  name: string;
  skeletonRootId: string;
  duration: number;
  loop: boolean;
  strideMeters: number;
  tracks: Record<string, BoneTrack>;
}
export interface SkinVertex {
  vertexId: string;
  joints: [number, number, number, number];
  weights: [number, number, number, number];
}
/** Mesh-local glTF inverse bind matrices and per-placement canonical vertex weights. */
export interface SkinBinding {
  /** Root bone ID when bound to a branching character skeleton; omitted for legacy ancestor-joint skins. */
  skeletonRootId?: string;
  jointIds: string[];
  inverseBindMatrices: number[][];
  vertices: SkinVertex[];
}
export interface SceneObject {
  id: string;
  name: string;
  kind: 'module' | 'assembly' | 'mesh' | 'connector' | 'joint' | 'bone';
  parentId: string | null;
  childIds: string[];
  transform: Transform;
  sourceId?: string;
  materialId?: string;
  visible: boolean;
  locked: boolean;
  exportIncluded: boolean;
  module?: ModuleMetadata;
  connector?: ConnectorMetadata;
  joint?: JointDefinition;
  bone?: BoneDefinition;
  /** Native authoring only; exported through glTF skins, not node extras. */
  skin?: SkinBinding;
  /** Native authoring only; never part of semantic export extras. */
  pointGrid?: PointGridOptions;
  connectorHousing?: ConnectorHousing;
  imagePlacement?: import('./placedImagesSchema').ImageLabel;
}
export interface ConnectorHousing {
  nominalDimensions: Vec3;
  wallThickness: number;
  clearance: number;
  frontSign: 1 | -1;
  shapeSignature: string;
}
export interface PrimitiveSource {
  id: string;
  type: 'primitive';
  /** cone: dimensions are [bottom diameter, height, top diameter]; equal diameters give a round cylinder. */
  primitive: 'box' | 'roundedBox' | 'cylinder' | 'cone' | 'sphere' | 'torus' | 'plane' | 'profile';
  dimensions: Vec3;
  radius?: number;
  segments?: number;
  cornerSegments?: number;
  profile?: [number, number][];
}
/** Named blend shape: sparse mesh-local position deltas keyed by canonical vertex ID. */
export interface MorphTarget {
  name: string;
  offsets: { vertexId: string; delta: Vec3 }[];
}
export interface EditableMeshSource {
  id: string;
  type: 'editableMesh';
  capacity?: 'solidBoolean-v1' | 'character-v1';
  vertices: { id: string; position: Vec3 }[];
  faces: { id: string; vertexIds: string[]; materialId?: string; tintRegion?: TintRegion; uvs?: [number, number][]; normals?: Vec3[] }[];
  edges: { id: string; vertexIds: [string, string]; hard: boolean }[];
  morphTargets?: MorphTarget[];
}
export interface BooleanSource {
  id: string;
  type: 'boolean';
  operation: 'union' | 'subtract';
  baseSourceId: string;
  cutterSourceId: string;
  cutterTransform: Transform;
  cutMaterialId?: string;
}
export interface SolidBooleanSource {
  id: string;
  type: 'solidBoolean';
  version: 1;
  operation: 'union' | 'subtract' | 'intersect';
  targetSourceId: string;
  targetMaterialId?: string;
  targetLabel: string;
  tools: { sourceId: string; matrix: number[]; materialId?: string; label: string }[];
  generatedMaterialId?: string;
  metersPerTile: number;
  materialSnapshots: Record<string, string>;
  kernel: 'manifold-3d@3.5.4';
  policy: 1 | 2;
  inputFingerprint: string;
  resultFingerprint: string;
  evaluated: EditableMeshSource;
}
export type GeometrySource = PrimitiveSource | EditableMeshSource | BooleanSource | SolidBooleanSource | import('../cad/types').CadSource;
export interface MaterialDefinition {
  id: string;
  name: string;
  color: string;
  roughness: number;
  metalness: number;
  baseColorAssetId?: string;
  normalAssetId?: string;
  normalFlipY?: boolean;
  textureRepeat: [number, number];
  textureOffset: [number, number];
  textureRotation: number;
  flatShading: boolean;
  alphaMode?: 'blend';
}
export interface Asset {
  id: string;
  filename: string;
  mimeType: 'image/png' | 'image/jpeg';
  data: Uint8Array;
  width: number;
  height: number;
}
export interface ReferenceImage { assetId: string; opacity: number; scale: number }
export type SketchGeometry =
  | { kind: 'exact-cad'; sketch: import('../cad/types').CadSketch }
  | { kind: 'legacy-profile'; plane: 'XY' | 'radial-Z'; profile: [number, number][] }
  | { kind: 'normalized-mesh'; profile: [number, number][]; dimensions: Vec3 };
export interface SketchDefinition {
  version: 1;
  id: string;
  name: string;
  /** Organizational owner; geometry remains in its declared recipe frame. */
  ownerId: string | null;
  geometry: SketchGeometry;
}
export interface Project {
  schemaVersion: 15;
  id: string;
  name: string;
  rootObjectIds: string[];
  objectsById: Record<string, SceneObject>;
  geometrySourcesById: Record<string, GeometrySource>;
  materialsById: Record<string, MaterialDefinition>;
  assetsById: Record<string, Asset>;
  mechanismsById: Record<string, MechanismDefinition>;
  sketchesById: Record<string, SketchDefinition>;
  characterClipsById?: Record<string, CharacterClip>;
  engineering?: import('../engineering/types').EngineeringDefinition;
  referenceImage?: ReferenceImage;
  referenceCanvasesById?: Record<string, import('./placedImagesSchema').ReferenceCanvas>;
  /** Native-only reconciliation markers, committed atomically with job geometry. */
  modelingJobs?: Record<string, {
    planHash: string; rootId: string; fingerprint: string;
    receipts: Record<string, { objectId: string; sourceId?: string }>;
  }>;
}
export interface ValidationIssue { code: string; message: string; objectId?: string }
export type PresetName = 'enclosure' | 'connector' | 'coolantPort' | 'tab' | 'fins' | 'fastener' | 'box' | 'roundedBox' | 'cylinder' | 'cone' | 'sphere' | 'torus' | 'plane' | 'profile';
export interface PointGridOptions {
  rows: number; columns: number; spacingX: number; spacingY: number;
  startNumber: number; ordering: 'row' | 'column'; positionZ: number;
  /** When supplied, columns = ceil(pinCount / rows); the final row/column may be partial. */
  pinCount?: number;
  axisSigns?: [1 | -1, 1 | -1];
}

import type { Quat, Vec3 } from '../model/types';
import type { CadExportQuality } from './exportQuality';

export type SketchPoint = [number, number];
export interface CadSketchContour {
  start: SketchPoint;
  segments: ({ id: string; kind: 'line'; end: SketchPoint } |
    { id: string; kind: 'arc'; via: SketchPoint; end: SketchPoint })[];
  closed: boolean;
}
export interface CadSketch extends CadSketchContour {
  version: 1;
  constraints?: import('../engineering/types').SketchConstraint[];
  plane: { origin: Vec3; x: Vec3; y: Vec3 };
  holes?: CadSketchContour[];
}
type CadProfile = ({ profile: SketchPoint[]; sketch?: never } | { sketch: CadSketch; profile?: never }) & { sketchId?: string };
export interface CadExtrusionOptions {
  tiltAngle?: number;
  tiltDirection?: number;
  endScale?: number;
}
export type CadPrimitive =
  | { kind: 'loft'; sections: { z: number; points: SketchPoint[] }[] }
  | { kind: 'sweep'; points: SketchPoint[]; path: Vec3[] }
  | { kind: 'box'; dimensions: Vec3 }
  | { kind: 'cylinder'; radius: number; height: number }
  | { kind: 'sphere'; radius: number }
  | { kind: 'torus'; majorRadius: number; minorRadius: number }
  | ({ kind: 'extrude'; depth: number; direction?: 'positive' | 'negative' | 'symmetric' } & CadProfile & CadExtrusionOptions)
  | ({ kind: 'revolve'; angle: number } & CadProfile);
export type CadFeature = CadPrimitive
  | ({ kind: 'face-extrude'; selectedFaceIds: string[]; distance: number } & CadExtrusionOptions)
  | { kind: 'face-offset'; selectedFaceIds: string[]; distance: number }
  | { kind: 'face-split'; selectedFaceIds: string[]; profile: [number, number][]; closed: boolean }
  | { kind: 'transform'; scale: number }
  | { kind: 'resize'; shape: 'box' | 'cylinder'; scale: Vec3 }
  | { kind: 'boolean'; operation: 'union' | 'subtract' | 'intersect'; tool: CadPrimitive | { kind: 'brep'; brep: string; topology?: CadTopology }; position: Vec3; rotation?: Quat; toolScale?: number }
  | { kind: 'fillet'; radius: number; edgeIds: string[] }
  | { kind: 'chamfer'; radius: number; edgeIds: string[] };
export interface CadDisplay {
  positions: number[];
  normals: number[];
  /** Face-local kernel parameters, normalized to each face's bounds; seams are duplicated. */
  uvs?: number[];
  indices: number[];
  triangleFaceIds: string[];
  faces: { id: string; surface: string; frame?: { center: Vec3; normal: Vec3 }; offsetFrame?: { center: Vec3; normal: Vec3 } }[];
  edges: { id: string; curve: string; points: number[];
    anchors?: { start?: Vec3; end?: Vec3; midpoint?: Vec3; center?: Vec3 } }[];
  volume: number;
}
export interface CadDetail { tolerance: number; angularTolerance: number }
export interface CadFaceAppearance {
  faceId: string;
  materialId: string;
  origins: string[];
  surface: string;
}
export interface CadSource {
  recipe?: import('../engineering/recipe').Recipe;
  id: string;
  type: 'cad';
  version: 1;
  kernel: 'replicad-occt@1.1.0';
  topologyId: string;
  brep: string;
  tolerance: number;
  angularTolerance?: number;
  exportDetail?: CadDetail;
  faceAppearance?: CadFaceAppearance[];
  appearanceDiagnostics?: { faceId: string; materialId: string; reason: string }[];
  display: CadDisplay;
  topology?: CadTopology;
  history: { id: string; feature: CadFeature; brep: string; topology?: CadTopology; references?: CadEdgeReference[]; faceReferences?: CadFaceReference[] }[];
}
export interface CadFaceReference {
  version: 1;
  faceId: string;
  surface: string;
  origins: string[];
  outwardNormal?: Vec3;
}
export interface CadEdgeReference {
  version: 1;
  edgeId: string;
  curve: string;
  closed: boolean;
  reliable: boolean;
  faces: string[];
  vertices: string[][];
}
export interface CadTopology {
  version: 1;
  faces: { id: string; origins: string[]; surface: string }[];
  edges: CadEdgeReference[];
}
export interface CadJob {
  id: string;
  minimumDistance?: import('./minimumDistance').NativeMinimumRequest;
  analysisMatrix?: number[];
  sketchFaceId?: string;
  feature?: CadFeature;
  brep?: string;
  inputId?: string;
  operationId?: string;
  inputTopology?: CadTopology;
  verifyHistory?: CadSource['history'];
  expectedBrep?: string;
  exportSampling?: CadExportQuality;
  exportOnly?: boolean;
  replaceFilletWithChamfer?: boolean;
  exportVariant?: { history: CadSource['history']; preset: 'ultraLow' | 'low' };
  tolerance: number;
  angularTolerance?: number;
}
export interface CadResult {
  minimumDistance?: import('../geometry/measurementDistance').DistanceWitness;
  analysis?: import('./analysis').BodyMeasurement;
  faceSketch?: CadSketch;
  brep: string; display: CadDisplay; topology?: CadTopology; edgeMap?: Record<string, string>; faceMap?: Record<string, string>;
  faceSplits?: Record<string, string[]>;
  exportInfo?: {
    tolerance: number; angularTolerance: number; targetFacets?: number;
    redundantTriangles: { triangle: number; faceId: string }[];
    roundFaces: { faceId: string; radius: number; angularStations: number; fullCircleFacets?: number; analyticChordDeviation?: number }[];
    features?: { featureId: string; action: 'suppressed' | 'fillet-to-chamfer'; setbacks?: number[] }[];
  };
}

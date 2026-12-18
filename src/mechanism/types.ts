/** Pure engine contract. Metres, radians, seconds; quaternions are [x,y,z,w]. */
export type Vec3 = [number, number, number];
export type Quat = [number, number, number, number];
export interface Transform { position: Vec3; rotation: Quat; scale: Vec3 }
export interface RigJoint {
  motion: 'rotate' | 'translate';
  axis: Vec3;
  restValue: number;
  limits: { min: number; max: number };
}
/** transform is the zero-motion placement, NOT the exported posed local TRS. */
export interface RigObject { id: string; parentId: string | null; transform: Transform; joint?: RigJoint }
export interface RigDefinition { objects: Record<string, RigObject> }
export type JointValues = Readonly<Record<string, number>>;
export type ControlValues = Readonly<Record<string, number>>;
export interface MechanismControl {
  id: string; name: string; unit: 'rad' | 'm' | 'unitless';
  defaultValue: number;
  semantics: 'bounded' | 'continuous';
  limits?: { min: number; max: number };
}
export interface MechanismAnchor { id: string; objectId: string; position: Vec3 }
export interface PlanarFrame {
  objectId: string;
  /** Optional local frame relative to object; defaults to identity. */
  position?: Vec3; rotation?: Quat;
  /** Local unit normal; all hinge axes must be parallel to this normal. */
  normal: Vec3;
}
export interface DirectJointConstraint {
  id: string; type: 'directJoint'; controlId: string; jointId: string;
  multiplier?: number; offset?: number;
  /** Rotation only: bypass scalar limits while retaining unwrapped phase. */
  continuous?: boolean;
}
export interface CyclicJointConstraint {
  id: string; type: 'cyclicJoint'; controlId: string; jointId: string;
  period: number;
  /** One calibrated cycle; endpoints may exchange identical repeated parts. */
  keys: { phase: number; value: number; easing?: 'linear' | 'easeInOut' }[];
}
export interface PlanarCylinderConstraint {
  id: string; type: 'planarCylinder'; frame: PlanarFrame;
  baseAnchorId: string; targetAnchorId: string; tipAnchorId: string;
  swivelJointId: string; sliderJointId: string;
  /** Barrel's zero-motion local unit direction. */
  barrelAxis: Vec3;
  /** Physical pin distance = slider * sliderScale + lengthOffset. */
  sliderScale?: number; lengthOffset?: number;
  minLength: number; maxLength: number;
  /** Optional physical overlap = overlapAtZero - slider * overlapScale. */
  overlapAtZero?: number; overlapScale?: number; minOverlap?: number;
  /** Fixed representation center, not previous-frame branch tracking. */
  winding?: number;
  tolerance?: number;
}
export interface PlanarFourBarConstraint {
  id: string; type: 'planarFourBar'; frame: PlanarFrame;
  centerAnchorId: string; targetAnchorId: string;
  rockerEndAnchorId: string; linkEndAnchorId: string;
  rockerJointId: string; linkJointId: string;
  rockerLength: number; linkLength: number;
  branch: 1 | -1;
  /** Centers for fixed angle representations, radians. */
  rockerWinding?: number; linkWinding?: number;
  tolerance?: number;
}
export type MechanismConstraint = DirectJointConstraint | CyclicJointConstraint | PlanarCylinderConstraint | PlanarFourBarConstraint;
export interface MechanismGroup { id: string; name: string; controlIds: string[]; jointIds: string[] }
export interface MechanismPose { id: string; name: string; controls: Record<string, number> }
export interface ControlKey { time: number; value: number; easing?: 'linear' | 'easeInOut' | 'step' }
export interface ControlCurve { controlId: string; keys: ControlKey[] }
export interface MechanismAction {
  id: string; name: string; duration: number; groupIds: string[];
  curves: ControlCurve[]; endBehavior: 'hold' | 'loop';
}
/** Exact separation of explicitly authored planar polygon proxies, not mesh/AABB certification. */
export interface PlanarProfile {
  objectId: string; vertices: Vec3[];
  /** Symmetric extrusion along declared plane normal, in owning object's metres. */
  thickness?: number;
}
export interface PlanarClearanceRule {
  id: string; type: 'planarProfiles'; frame: PlanarFrame;
  a: PlanarProfile; b: PlanarProfile; minDistance: number;
  /** Deliberately omit bearing geometry from proxies; no whole-object exemptions. */
}
export type MechanismClearance = PlanarClearanceRule;
export interface MechanismDefinition {
  version: 1; id: string; name: string; rootId: string;
  controls: MechanismControl[]; anchors: MechanismAnchor[];
  constraints: MechanismConstraint[]; groups: MechanismGroup[];
  poses: MechanismPose[]; actions: MechanismAction[]; clearance: MechanismClearance[];
  /** Only these unowned joints can be supplied through inputPose. Others use rig rest. */
  externalJointIds?: string[];
}
export type DiagnosticCode =
  | 'INVALID_SHAPE' | 'UNSUPPORTED_VERSION' | 'MISSING_BINDING' | 'DUPLICATE_WRITER'
  | 'DEPENDENCY_CYCLE' | 'UNSUPPORTED_FRAME' | 'OUT_OF_PLANE' | 'ZERO_LENGTH'
  | 'UNREACHABLE_LINKAGE' | 'SINGULAR_LINKAGE' | 'STROKE_LIMIT' | 'JOINT_LIMIT'
  | 'CONTROL_LIMIT' | 'UNKNOWN_CONTROL' | 'EXTERNAL_INPUT' | 'CLEARANCE_FAILED'
  | 'BAKE_BUDGET_EXCEEDED' | 'ACTION_CONFLICT' | 'INVALID_ACTION';
export interface MechanismDiagnostic {
  code: DiagnosticCode; message: string; mechanismId?: string;
  constraintId?: string; jointId?: string; controlId?: string;
  actionId?: string; time?: number;
}
export interface CompiledMechanism {
  readonly definition: MechanismDefinition; readonly rig: RigDefinition;
  readonly orderedConstraints: readonly MechanismConstraint[];
  readonly constraintDependencies: ReadonlyMap<string, readonly string[]>;
  readonly ownedJointIds: readonly string[];
  readonly externalJointIds: readonly string[];
  readonly continuousJointIds: readonly string[];
}
export type CompileResult =
  | { ok: true; mechanism: CompiledMechanism; diagnostics: MechanismDiagnostic[] }
  | { ok: false; diagnostics: MechanismDiagnostic[] };
export type DecodeResult<T> = { ok: true; value: T } | { ok: false; diagnostics: MechanismDiagnostic[] };
export type SolveResult =
  | { ok: true; jointValues: Record<string, number>; controls: Record<string, number>;
      diagnostics: MechanismDiagnostic[];
      /** Nonnegative cylinder/fourbar closure errors in declared frame metres. */
      residuals: Record<string, number>;
      /** Actual proxy separation distances in declared frame metres, keyed by clearance rule. */
      clearanceDistances: Record<string, number> }
  | { ok: false; diagnostics: MechanismDiagnostic[] };
export interface BakeOptions {
  positionTolerance?: number; angleTolerance?: number; closureTolerance?: number;
  maxSamples?: number; maxDepth?: number; maxEvaluations?: number; maxTimeStep?: number;
}
export interface BakedJointChannel {
  jointId: string; times: number[]; values: number[];
  /**
   * LINEAR for continuous actions. Any authored jump makes the group STEP:
   * all followers jump coherently; simultaneous continuous motion is adaptively
   * sampled as held poses, including exact pre-jump limits, within finite budgets.
   */
  interpolation?: 'LINEAR' | 'STEP';
}
export interface BakedAction {
  actionId: string; name: string; duration: number; groupIds: string[];
  channels: BakedJointChannel[]; sampleCount: number; evaluationCount: number;
  tolerances: { position: number; angle: number; closure: number };
}
export type BakeResult = { ok: true; bake: BakedAction; diagnostics: MechanismDiagnostic[] }
  | { ok: false; diagnostics: MechanismDiagnostic[] };

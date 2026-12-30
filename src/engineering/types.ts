export type EngineeringDimension = 'scalar' | 'length' | 'angle' | 'area' | 'volume';
export interface EngineeringExpression {
  text: string;
  dimension: EngineeringDimension;
  value: number;
  references: { name: string; id: string }[];
}
export interface EngineeringParameter {
  local?: { version:1; name:string; role:"input"|"derived" };
  version: 1;
  id: string;
  name: string;
  ownerId: string | null;
  expression: EngineeringExpression;
}
export const featureProperties = ['dimensions.x', 'dimensions.y', 'dimensions.z', 'radius', 'height', 'depth', 'angle', 'distance', 'tool.radius', 'tool.height', 'tool.depth', 'tool.angle'] as const;
export type FeatureProperty = typeof featureProperties[number];
export interface FeatureExpressionBinding {
  plate?: PlateBinding;
  id: string;
  objectId: string;
  featureId: string;
  property: FeatureProperty;
  expression: EngineeringExpression;
}
export interface EngineeringDefinition {
  version: 1;
  parametersById: Record<string, EngineeringParameter>;
  bindings: FeatureExpressionBinding[];
}
export interface SketchPointReference { entityId: string; point: 'start' | 'end' | 'center' }
export type SketchConstraint = { id: string } & (
  | { kind: 'fixed'; point: SketchPointReference; position: [number, number] }
  | { kind: 'coincident'; a: SketchPointReference; b: SketchPointReference }
  | { kind: 'horizontal' | 'vertical'; entityId: string }
  | { kind: 'length' | 'radius'; entityId: string; expression: EngineeringExpression }
  | { kind: 'distance'; a: SketchPointReference; b: SketchPointReference; expression: EngineeringExpression }
  | { kind: 'angle'; a: string; b?: string; expression: EngineeringExpression }
  | { kind: 'parallel' | 'perpendicular' | 'equal' | 'concentric' | 'tangent'; a: string; b: string }
);
export interface PlateBinding {
  version:1;
  key:string;
  width:EngineeringExpression;
  height:EngineeringExpression;
  holes:{key:string;x:EngineeringExpression;y:EngineeringExpression;diameter:EngineeringExpression}[];
}

import type { CadFeature, CadPrimitive } from '../cad/types';
import { validateCadProfile } from '../cad/profile';
import { validateCadSketch } from '../cad/sketch';
import type { Project, SketchDefinition, SketchGeometry } from './types';

export function sketchSignature(value: unknown): string {
  return JSON.stringify(value, (_key, item) => item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
}
export function validateSketchGeometry(value: unknown): asserts value is SketchGeometry {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Sketch geometry must be an object.');
  const geometry = value as SketchGeometry;
  if (geometry.kind === 'exact-cad') validateCadSketch(geometry.sketch);
  else if (geometry.kind === 'legacy-profile') {
    if (!['XY', 'radial-Z'].includes(geometry.plane)) throw new Error('Legacy profiles require their original XY or radial-Z recipe plane.');
    validateCadProfile(geometry.profile, geometry.plane === 'radial-Z');
  } else if (geometry.kind === 'normalized-mesh') {
    validateCadProfile(geometry.profile);
    if (!Array.isArray(geometry.dimensions) || geometry.dimensions.length !== 3 ||
      !geometry.dimensions.every(n => Number.isFinite(n) && n >= .00001 && n <= 10)) throw new Error('Normalized mesh dimensions must be 0.01-10000 mm.');
  } else throw new Error('Unsupported persistent sketch representation.');
}
export function validateSketchDefinition(value: unknown, project: Pick<Project, 'objectsById'>): asserts value is SketchDefinition {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Sketch definition must be an object.');
  const sketch = value as SketchDefinition;
  if (sketch.version !== 1 || typeof sketch.id !== 'string' || !sketch.id || sketch.id.length > 128 ||
    typeof sketch.name !== 'string' || !sketch.name.trim() || sketch.name.length > 200) throw new Error('Sketch requires version 1, a stable ID and a name of 1-200 characters.');
  if (sketch.ownerId !== null && (typeof sketch.ownerId !== 'string' || !Object.hasOwn(project.objectsById, sketch.ownerId) ||
    !['module', 'assembly'].includes(project.objectsById[sketch.ownerId]?.kind))) throw new Error('Sketch owner must be the project (null), a component or an assembly.');
  validateSketchGeometry(sketch.geometry);
}
export function sketchPrimitives(feature: CadFeature): Extract<CadPrimitive, { kind: 'extrude' | 'revolve' }>[] {
  const primitive = feature.kind === 'boolean' ? feature.tool : feature;
  return primitive.kind === 'extrude' || primitive.kind === 'revolve' ? [primitive] : [];
}
export function bindSketchGeometry(primitive: Extract<CadPrimitive, { kind: 'extrude' | 'revolve' }>, geometry: SketchGeometry): Extract<CadPrimitive, { kind: 'extrude' | 'revolve' }> {
  const { profile: _profile, sketch: _sketch, ...operation } = primitive;
  if (geometry.kind === 'exact-cad') {
    validateCadSketch(geometry.sketch, primitive.kind === 'revolve');
    return { ...operation, sketch: structuredClone(geometry.sketch) };
  }
  if (geometry.kind === 'normalized-mesh') throw new Error('A normalized mesh profile cannot become exact CAD. Use its mesh profile editor.');
  if (geometry.plane !== (primitive.kind === 'extrude' ? 'XY' : 'radial-Z')) throw new Error('Preserve the legacy recipe plane; conversion between XY and radial-Z profiles is not implicit.');
  return { ...operation, profile: structuredClone(geometry.profile) };
}
export function assertSketchBindings(project: Pick<Project, 'sketchesById'>, feature: CadFeature): void {
  for (const primitive of sketchPrimitives(feature)) {
    if (primitive.sketchId === undefined) continue;
    if (typeof primitive.sketchId !== 'string' || !Object.hasOwn(project.sketchesById, primitive.sketchId)) throw new Error('Feature references a missing persistent sketch.');
    const geometry = project.sketchesById[primitive.sketchId].geometry;
    const resolved = bindSketchGeometry(primitive, geometry);
    if (sketchSignature(resolved.sketch) !== sketchSignature(primitive.sketch) ||
      sketchSignature(resolved.profile) !== sketchSignature(primitive.profile)) throw new Error(`Sketch ${primitive.sketchId} changed: rebuild its explicit dependents together, or make an independent copy.`);
  }
}

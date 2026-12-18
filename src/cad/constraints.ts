import { sketchConstraintInput } from '../engineering/schema';
import type { SketchConstraint, SketchPointReference } from '../engineering/types';
import type { CadSketch, SketchPoint } from './types';
import { sketchArc, sketchContours } from './sketch';

export const constraintLimits = { constraints: 128, entities: 64, iterations: 100, timeoutMs: 5000,
  linearTolerance: 1e-8, angularTolerance: 1e-7 };
export interface ConstraintEntity {
  id: string; kind: 'line' | 'arc'; start: SketchPoint; end: SketchPoint;
  startKey: string; endKey: string; arc?: ReturnType<typeof sketchArc>;
}
export function constraintEntities(sketch: CadSketch): Map<string, ConstraintEntity> {
  const result = new Map<string, ConstraintEntity>();
  const contours = sketchContours(sketch);
  if (contours.reduce((n, c) => n + c.segments.length, 0) > constraintLimits.entities) throw new Error('Solver supports at most 64 total line/arc entities.');
  for (const contour of contours) for (const [i, segment] of contour.segments.entries()) {
    if (result.has(segment.id)) throw new Error('Constraint geometry requires unique stable entity IDs.');
    const start = i ? contour.segments[i - 1].end : contour.start;
    result.set(segment.id, { id: segment.id, kind: segment.kind, start, end: segment.end,
      startKey: i ? `p:${contour.segments[i - 1].id}` : `s:${contour.segments[0].id}`,
      endKey: contour.closed && i === contour.segments.length - 1 ? `s:${contour.segments[0].id}` : `p:${segment.id}`,
      ...(segment.kind === 'arc' ? { arc: sketchArc(start, segment.via, segment.end) } : {}) });
  }
  return result;
}
export function constraintEntity(entities: Map<string, ConstraintEntity>, id: string, kind?: 'line' | 'arc'): ConstraintEntity {
  const entity = entities.get(id);
  if (!entity || kind && entity.kind !== kind) throw new Error(`Constraint entity ${id} is missing or is not a ${kind ?? 'supported curve'}. Remove or repair its constraints before changing entity topology.`);
  return entity;
}
export function constraintPoint(entities: Map<string, ConstraintEntity>, ref: SketchPointReference): { key: string; point: SketchPoint } {
  const entity = constraintEntity(entities, ref.entityId);
  if (ref.point === 'start') return { key: entity.startKey, point: entity.start };
  if (ref.point === 'end') return { key: entity.endKey, point: entity.end };
  if (ref.point === 'center' && entity.arc) return { key: `c:${entity.id}`, point: entity.arc.center };
  throw new Error('Only circular arcs have a constraint center.');
}
const vector = (entity: ConstraintEntity): SketchPoint => [entity.end[0] - entity.start[0], entity.end[1] - entity.start[1]];
const length = (entity: ConstraintEntity) => Math.hypot(...vector(entity));
const unit = (v: SketchPoint): SketchPoint => {
  const size = Math.hypot(...v);
  if (!(size > 1e-10)) throw new Error('Constraint curve is degenerate.');
  return [v[0] / size, v[1] / size];
};
export const normalizedAngle = (n: number) => Math.atan2(Math.sin(n), Math.cos(n));
export function tangentPoint(sketch: CadSketch, entities: Map<string, ConstraintEntity>, a: string, b: string): SketchPointReference {
  const links = new Map<string, string>();
  const root = (key: string): string => { while (links.has(key)) key = links.get(key)!; return key; };
  for (const constraint of sketch.constraints ?? []) if (constraint.kind === 'coincident') {
    const first = root(constraintPoint(entities, constraint.a).key), second = root(constraintPoint(entities, constraint.b).key);
    if (first !== second) links.set(first, second);
  }
  for (const first of ['start', 'end'] as const) for (const second of ['start', 'end'] as const) {
    const one = { entityId: a, point: first }, two = { entityId: b, point: second };
    if (root(constraintPoint(entities, one).key) === root(constraintPoint(entities, two).key)) return one;
  }
  throw new Error('Tangent requires a shared endpoint or explicitly coincident endpoints; infinite supporting-circle tangency is not treated as trimmed-arc tangency.');
}
export function curveTangent(entity: ConstraintEntity, point: SketchPoint): SketchPoint {
  return unit(entity.arc ? [-(point[1] - entity.arc.center[1]), point[0] - entity.arc.center[0]] : vector(entity));
}
export function constraintError(sketch: CadSketch, constraint: SketchConstraint, entities = constraintEntities(sketch)): number {
  const linear = (...values: number[]) => Math.max(...values.map(Math.abs)) / constraintLimits.linearTolerance;
  const angular = (value: number) => Math.abs(value) / constraintLimits.angularTolerance;
  const distance = (a: SketchPoint, b: SketchPoint) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const line = (id: string) => constraintEntity(entities, id, 'line');
  const arc = (id: string) => constraintEntity(entities, id, 'arc').arc!;
  if ('expression' in constraint) {
    const expected = constraint.kind === 'angle' ? 'angle' : 'length';
    if (constraint.expression.dimension !== expected || !Number.isFinite(constraint.expression.value) ||
        expected === 'length' && !(constraint.expression.value > 0) ||
        expected === 'angle' && Math.abs(constraint.expression.value) > Math.PI * 2)
      throw new Error(`Constraint ${constraint.id} needs a finite ${expected} dimension${expected === 'length' ? ' greater than zero' : ' within +/-360 degrees'}.`);
  }
  if (constraint.kind === 'fixed') return linear(distance(constraintPoint(entities, constraint.point).point, constraint.position));
  if (constraint.kind === 'coincident') return linear(distance(constraintPoint(entities, constraint.a).point, constraintPoint(entities, constraint.b).point));
  if (constraint.kind === 'horizontal' || constraint.kind === 'vertical') return linear(vector(line(constraint.entityId))[constraint.kind === 'horizontal' ? 1 : 0]);
  if (constraint.kind === 'length') return linear(length(line(constraint.entityId)) - constraint.expression.value);
  if (constraint.kind === 'radius') return linear(arc(constraint.entityId).radius - constraint.expression.value);
  if (constraint.kind === 'distance') return linear(distance(constraintPoint(entities, constraint.a).point, constraintPoint(entities, constraint.b).point) - constraint.expression.value);
  if (constraint.kind === 'angle') {
    const a = unit(vector(line(constraint.a))), b: SketchPoint = constraint.b ? unit(vector(line(constraint.b))) : [1, 0];
    const actual = constraint.b ? Math.atan2(a[0] * b[1] - a[1] * b[0], a[0] * b[0] + a[1] * b[1]) : Math.atan2(a[1], a[0]);
    return angular(normalizedAngle(actual - constraint.expression.value));
  }
  if (constraint.kind === 'concentric') return linear(distance(arc(constraint.a).center, arc(constraint.b).center));
  if (constraint.kind === 'equal') {
    const a = constraintEntity(entities, constraint.a), b = constraintEntity(entities, constraint.b);
    if (a.kind !== b.kind) throw new Error('Equal requires two lines (length) or two circular arcs (radius), not mixed curves.');
    return linear((a.arc?.radius ?? length(a)) - (b.arc?.radius ?? length(b)));
  }
  if (constraint.kind === 'tangent') {
    const a = constraintEntity(entities, constraint.a), b = constraintEntity(entities, constraint.b);
    if (a.kind === 'line' && b.kind === 'line') throw new Error('Use parallel for two lines; tangent supports a line/arc or two arcs at a declared common endpoint.');
    const point = constraintPoint(entities, tangentPoint(sketch, entities, a.id, b.id)).point;
    const av = curveTangent(a, point), bv = curveTangent(b, point);
    return angular(av[0] * bv[1] - av[1] * bv[0]);
  }
  if (constraint.kind === 'parallel' || constraint.kind === 'perpendicular') {
    const a = unit(vector(line(constraint.a))), b = unit(vector(line(constraint.b)));
    return angular(constraint.kind === 'parallel' ? a[0] * b[1] - a[1] * b[0] : a[0] * b[0] + a[1] * b[1]);
  }
  throw new Error('Unsupported constraint.');
}
export function validateSketchConstraints(sketch: CadSketch, solved = true): void {
  if (sketch.constraints === undefined) return;
  if (!Array.isArray(sketch.constraints) || sketch.constraints.length > constraintLimits.constraints) throw new Error('Sketch supports at most 128 persistent constraints.');
  const entities = constraintEntities(sketch), ids = new Set<string>();
  for (const value of sketch.constraints) {
    const constraint = sketchConstraintInput.parse(value);
    if (ids.has(constraint.id)) throw new Error('Persistent constraint IDs must be unique.');
    ids.add(constraint.id);
    const error = constraintError(sketch, constraint, entities);
    if (!Number.isFinite(error) || solved && error > 1) throw new Error(`Constraint ${constraint.id} (${constraint.kind}) is not satisfied within 10 nm / 1e-7 rad. Solve the private sketch before committing.`);
  }
}

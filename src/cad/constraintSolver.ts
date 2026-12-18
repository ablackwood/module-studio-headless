import { GcsWrapper, SolveStatus, type ModuleStatic, type SketchPrimitive } from '@salusoft89/planegcs';
import type { SketchPointReference } from '../engineering/types';
import type { CadSketch, SketchPoint } from './types';
import { sketchContours, validateCadSketch } from './sketch';
import { constraintEntities, constraintEntity, constraintError, constraintLimits, constraintPoint, curveTangent, tangentPoint, validateSketchConstraints } from './constraints';

export interface SketchSolveResult {
  sketch: CadSketch;
  degreesOfFreedom: number;
  redundant: string[];
  partiallyRedundant: string[];
}
export interface SketchDragTarget { point: SketchPointReference; position: SketchPoint }
export class ConstraintSolveError extends Error {
  constructor(message: string, readonly conflicts: string[]) { super(message); }
}
export function solveSketchConstraints(module: ModuleStatic, input: CadSketch, drag?: SketchDragTarget): SketchSolveResult {
  const sketch = structuredClone(input);
  validateSketchConstraints(sketch, false);
  const entities = constraintEntities(sketch);
  if (!entities.size) return { sketch, degreesOfFreedom: 0, redundant: [], partiallyRedundant: [] };
  const points = new Map<string, SketchPoint>(), primitives: SketchPrimitive[] = [];
  const diagnosticIds = new Map<string, string>();
  const curve = (id: string) => `e:${id}`;
  for (const entity of entities.values()) {
    points.set(entity.startKey, entity.start); points.set(entity.endKey, entity.end);
    if (entity.arc) points.set(`c:${entity.id}`, entity.arc.center);
  }
  for (const [id, point] of points) {
    if (!point.every(n => Number.isFinite(n) && Math.abs(n) <= 10)) throw new Error('Solver coordinates must be finite and within +/-10 meters.');
    primitives.push({ id, type: 'point', x: point[0] * 1000, y: point[1] * 1000, fixed: false });
  }
  const rules: SketchPrimitive[] = [];
  for (const entity of entities.values()) {
    if (!entity.arc) primitives.push({ id: curve(entity.id), type: 'line', p1_id: entity.startKey, p2_id: entity.endKey });
    else {
      const { begin, sweep, radius } = entity.arc, positive = sweep > 0;
      primitives.push({ id: curve(entity.id), type: 'arc', c_id: `c:${entity.id}`,
        start_id: positive ? entity.startKey : entity.endKey, end_id: positive ? entity.endKey : entity.startKey,
        radius: radius * 1000, start_angle: positive ? begin : begin + sweep, end_angle: positive ? begin + sweep : begin });
      const id = `intrinsic:${entity.id}`;
      diagnosticIds.set(id, `arc closure ${entity.id}`);
      rules.push({ id, type: 'arc_rules', a_id: curve(entity.id) });
    }
  }
  primitives.push(...rules);
  const pointId = (point: SketchPointReference) => constraintPoint(entities, point).key;
  const push = (id: string, constraintId: string, value: SketchPrimitive) => {
    diagnosticIds.set(id, constraintId); primitives.push(value);
  };
  for (const constraint of sketch.constraints ?? []) {
    const id = `constraint:${constraint.id}`;
    diagnosticIds.set(id, constraint.id);
    if (constraint.kind === 'fixed') {
      const p_id = pointId(constraint.point);
      push(`${id}:x`, constraint.id, { id: `${id}:x`, type: 'coordinate_x', p_id, x: constraint.position[0] * 1000 });
      push(`${id}:y`, constraint.id, { id: `${id}:y`, type: 'coordinate_y', p_id, y: constraint.position[1] * 1000 });
    } else if (constraint.kind === 'coincident') {
      if (pointId(constraint.a) === pointId(constraint.b)) continue;
      primitives.push({ id, type: 'p2p_coincident', p1_id: pointId(constraint.a), p2_id: pointId(constraint.b) });
    } else if (constraint.kind === 'horizontal' || constraint.kind === 'vertical')
      primitives.push({ id, type: constraint.kind === 'horizontal' ? 'horizontal_l' : 'vertical_l', l_id: curve(constraint.entityId) });
    else if (constraint.kind === 'length') {
      const line = constraintEntity(entities, constraint.entityId, 'line');
      primitives.push({ id, type: 'p2p_distance', p1_id: line.startKey, p2_id: line.endKey, distance: constraint.expression.value * 1000 });
    } else if (constraint.kind === 'distance')
      primitives.push({ id, type: 'p2p_distance', p1_id: pointId(constraint.a), p2_id: pointId(constraint.b), distance: constraint.expression.value * 1000 });
    else if (constraint.kind === 'radius')
      primitives.push({ id, type: 'arc_radius', a_id: curve(constraint.entityId), radius: constraint.expression.value * 1000 });
    else if (constraint.kind === 'angle') {
      const line = constraintEntity(entities, constraint.a, 'line');
      primitives.push(constraint.b ? { id, type: 'l2l_angle_ll', l1_id: curve(constraint.a), l2_id: curve(constraint.b), angle: constraint.expression.value } :
        { id, type: 'p2p_angle', p1_id: line.startKey, p2_id: line.endKey, angle: constraint.expression.value });
    } else if (constraint.kind === 'parallel' || constraint.kind === 'perpendicular')
      primitives.push({ id, type: constraint.kind === 'parallel' ? 'parallel' : 'perpendicular_ll', l1_id: curve(constraint.a), l2_id: curve(constraint.b) });
    else if (constraint.kind === 'equal') {
      const a = constraintEntity(entities, constraint.a);
      primitives.push(a.kind === 'line' ? { id, type: 'equal_length', l1_id: curve(constraint.a), l2_id: curve(constraint.b) } :
        { id, type: 'equal_radius_aa', a1_id: curve(constraint.a), a2_id: curve(constraint.b) });
    } else if (constraint.kind === 'concentric')
      primitives.push({ id, type: 'p2p_coincident', p1_id: `c:${constraint.a}`, p2_id: `c:${constraint.b}` });
    else if (constraint.kind === 'tangent') {
      const ref = tangentPoint(sketch, entities, constraint.a, constraint.b), p = constraintPoint(entities, ref);
      const a = curveTangent(constraintEntity(entities, constraint.a), p.point), b = curveTangent(constraintEntity(entities, constraint.b), p.point);
      primitives.push({ id, type: 'angle_via_point', crv1_id: curve(constraint.a), crv2_id: curve(constraint.b), p_id: p.key,
        angle: a[0] * b[0] + a[1] * b[1] < 0 ? Math.PI : 0 });
    }
  }
  if (drag) {
    if (!drag.position.every(n => Number.isFinite(n) && Math.abs(n) <= 10)) throw new Error('Drag target is outside supported sketch coordinates.');
    const p_id = pointId(drag.point);
    primitives.push({ id: 'drag:x', type: 'coordinate_x', p_id, x: drag.position[0] * 1000, temporary: true },
      { id: 'drag:y', type: 'coordinate_y', p_id, y: drag.position[1] * 1000, temporary: true });
  }
  const wrapper = new GcsWrapper(new module.GcsSystem(), module);
  try {
    wrapper.set_max_iterations(constraintLimits.iterations); wrapper.set_convergence_threshold(1e-10);
    wrapper.push_primitives_and_params(primitives);
    const status = wrapper.solve();
    const names = (ids: string[]) => [...new Set(ids.map(id => diagnosticIds.get(id) ?? id))];
    const conflicts = names(wrapper.get_gcs_conflicting_constraints());
    if (status !== SolveStatus.Success && status !== SolveStatus.Converged || conflicts.length || wrapper.gcs.dof() < 0)
      throw new ConstraintSolveError(`Constraint solve failed${conflicts.length ? `: ${conflicts.join(', ')}` : ' within the bounded iteration budget'}. Last valid sketch retained.`, conflicts);
    wrapper.apply_solution();
    const solved = new Map(wrapper.sketch_index.get_primitives().map(p => [p.id, p]));
    const point = (key: string): SketchPoint => {
      const p = solved.get(key);
      if (!p || p.type !== 'point' || !Number.isFinite(p.x) || !Number.isFinite(p.y) || Math.abs(p.x) > 10000 || Math.abs(p.y) > 10000)
        throw new Error('Constraint solver returned a point outside the finite +/-10 m workspace.');
      return [p.x / 1000, p.y / 1000];
    };
    const positiveAngle = (n: number) => (n % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2);
    for (const contour of sketchContours(sketch)) {
      if (!contour.segments.length) continue;
      contour.start = point(entities.get(contour.segments[0].id)!.startKey);
      for (const segment of contour.segments) {
        const entity = entities.get(segment.id)!;
        segment.end = point(entity.endKey);
        if (segment.kind !== 'arc') continue;
        const arc = solved.get(curve(segment.id));
        if (!arc || arc.type !== 'arc' || !(arc.radius > 0) || arc.radius > 10000) throw new Error('Constraint solver returned an invalid arc radius.');
        const center = point(`c:${entity.id}`), start = point(entity.startKey), previous = entity.arc!;
        const originalVia = Math.atan2(segment.via[1] - previous.center[1], segment.via[0] - previous.center[0]);
        const fraction = (previous.sweep > 0 ? positiveAngle(originalVia - previous.begin) : positiveAngle(previous.begin - originalVia)) / Math.abs(previous.sweep);
        const begin = Math.atan2(start[1] - center[1], start[0] - center[0]), end = Math.atan2(segment.end[1] - center[1], segment.end[0] - center[0]);
        const sweep = previous.sweep > 0 ? positiveAngle(end - begin) : -positiveAngle(begin - end);
        if (Math.abs(sweep) < 1e-8) throw new Error('Constraint solve collapsed an arc; the previous sketch is unchanged.');
        segment.via = [center[0] + arc.radius / 1000 * Math.cos(begin + sweep * fraction),
          center[1] + arc.radius / 1000 * Math.sin(begin + sweep * fraction)];
      }
    }
    const failures = (sketch.constraints ?? []).filter(c => constraintError(sketch, c) > 1).map(c => c.id);
    if (failures.length) throw new ConstraintSolveError(`Constraint residual verification failed: ${failures.join(', ')}. Last valid sketch retained.`, failures);
    validateSketchConstraints(sketch);
    if (sketch.closed && (sketch.holes ?? []).every(h => h.closed)) validateCadSketch(sketch);
    const intrinsic = (ids: string[]) => names(ids).filter(id => !id.startsWith('arc closure '));
    const selfCoincident = (sketch.constraints ?? []).filter(c => c.kind === 'coincident' && pointId(c.a) === pointId(c.b)).map(c => c.id);
    return { sketch, degreesOfFreedom: wrapper.gcs.dof(),
      redundant: [...new Set([...intrinsic(wrapper.get_gcs_redundant_constraints()), ...selfCoincident])],
      partiallyRedundant: intrinsic(wrapper.get_gcs_partially_redundant_constraints()) };
  } finally { wrapper.destroy_gcs_module(); }
}

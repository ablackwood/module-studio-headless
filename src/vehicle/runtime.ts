import type { Profile } from './compiler';
export const rad = Math.PI / 180;
export function constructionHeading(yawRad: number) {
  return Math.atan2(Math.cos(yawRad), Math.sin(yawRad));
}
export type State = {
  timeS: number;
  xM: number;
  zM: number;
  yawRad: number;
  speedMps: number;
  gear: 1 | -1;
  steerRad: number;
  toolRad: number;
  trailerRad: number;
  mode: 'travel' | 'deployed';
  distanceM: number;
  travel: Record<string, number>;
};
export type Segment = {
  dt: number;
  speedMps: number;
  steerRad: number;
  gear: 1 | -1;
  toolRad?: number;
  pivotRadS?: number;
  crab?: boolean;
  goal?: Partial<Pick<State, 'xM' | 'zM' | 'yawRad'>>;
};
export function start(p: Profile, overrides: Partial<State> = {}): State {
  const travel = Object.fromEntries(p.v.axles.flatMap((a) => a.wheels).map((id) => [id, 0]));
  if (p.v.tracks) travel[p.v.tracks.left] = travel[p.v.tracks.right] = 0;
  return {
    timeS: 0,
    xM: 0,
    zM: 0,
    yawRad: 0,
    speedMps: 0,
    gear: 1,
    steerRad: 0,
    toolRad: 0,
    trailerRad: overrides.yawRad ?? 0,
    mode: 'travel',
    distanceM: 0,
    travel,
    ...overrides,
  };
}
function curvature(p: Profile, d: number) {
  const { hinge, model, tracks } = p.v;
  if (hinge) return Math.sin(d) / (p.measures.wheelbase - hinge.zM + hinge.zM * Math.cos(d));
  if (tracks) return Math.tan(d) / tracks.minRadiusM;
  return ((model === 'rear' ? -1 : 1) * Math.tan(d)) / (p.measures.wheelbase || 1);
}
export function sampleVehicleRig(p: Profile, s: State) {
  const values: Record<string, number> = {};
  for (const a of p.v.axles)
    a.wheels.forEach((key, i) => {
      values[key] = s.travel?.[key] / a.radiusM / rad;
      if (a.steers)
        values[a.steers[i]] =
          Math.atan2(Math.tan(s.steerRad * a.ratio), 1 + (i - 0.5) * a.trackM * curvature(p, s.steerRad)) /
          rad;
    });
  const { tracks, tool, hinge, tow } = p.v;
  if (tracks)
    for (const id of [tracks.left, tracks.right]) values[id] = s.travel?.[id] / tracks.radiusM / rad;
  if (hinge) values[hinge.joint] = s.steerRad / rad;
  if (tool) values[tool.joint] = ((tool.sign ?? 1) * s.toolRad) / rad;
  if (tow) values[tow.joint] = (s.trailerRad - s.yawRad) / rad;
  return values;
}
export function turn(p: Profile, s: State) {
  const k = curvature(p, s.steerRad);
  return Math.abs(k) < 1e-12
    ? null
    : { radiusM: 1 / k, xM: s.xM + Math.cos(s.yawRad) / k, zM: s.zM - Math.sin(s.yawRad) / k };
}
const finite = Number.isFinite;
export function advanceVehicle(p: Profile, state: State, c: Segment, dt = c.dt, notify?: (s: State) => void) {
  let s = state;
  const l = p.v.limits as Required<Profile['v']['limits']>;
  function fail(reason: string, observed = 0, limit = 0, part = 'base', unknown = false) {
    return {
      status: unknown ? ('unknown' as const) : ('infeasible' as const),
      state: s,
      violation: { timeS: s.timeS, reason, observed, limit, part },
      rig: sampleVehicleRig(p, s),
    };
  }
  const { tracks, tool, hinge, tow, model } = p.v;
  if (![dt, c.speedMps, c.steerRad].every(finite) || dt <= 0 || dt > 120 || ![1, -1].includes(c.gear))
    return fail('missing or invalid controls');
  if (
    ![s.timeS, s.xM, s.zM, s.yawRad, s.speedMps, s.steerRad, s.toolRad, s.trailerRad, s.distanceM].every(
      finite,
    ) ||
    ![-1, 1].includes(s.gear) ||
    s.timeS < 0 ||
    Object.keys(start(p).travel).some((k) => !finite(s.travel?.[k]))
  )
    return fail('invalid state');
  const pivot = c.pivotRadS ?? 0,
    end = c.toolRad ?? s.toolRad;
  if (!finite(pivot) || !finite(end) || !['travel', 'deployed'].includes(s.mode))
    return fail('invalid inputs');
  if (
    Object.keys(c).some(
      (k) => !['speedMps', 'steerRad', 'gear', 'toolRad', 'pivotRadS', 'dt', 'goal', 'crab'].includes(k),
    )
  )
    return fail('unsupported control', 0, 0, 'base', true);
  if (c.goal && Object.keys(c.goal).some((k) => !['xM', 'zM', 'yawRad'].includes(k)))
    return fail('unsupported goal');
  if (c.crab) return fail('crab not enabled');
  if (
    (s.mode === 'deployed' || model === 'stationary') &&
    (s.speedMps || c.speedMps || pivot || c.steerRad || s.steerRad)
  )
    return fail('base locked');
  if (
    pivot &&
    (!tracks ||
      Math.abs(pivot) > tracks.pivotDegS * rad ||
      s.speedMps ||
      c.speedMps ||
      s.steerRad ||
      c.steerRad)
  )
    return fail('pivot not permitted');
  if (!tool && (end || s.toolRad)) return fail('no tool');
  if (tool) {
    const high = Math.max(end, s.toolRad);
    if (
      Math.min(end, s.toolRad) < 0 ||
      high > tool.limitDeg * rad ||
      Math.abs(end - s.toolRad) > dt * tool.rateDegS * rad + 1e-9
    )
      return fail('tool stop or slew');
    if (
      high &&
      (s.speedMps || c.speedMps || pivot) &&
      (pivot ||
        high > tool.movingLimitDeg * rad ||
        Math.max(Math.abs(s.speedMps), Math.abs(c.speedMps)) > tool.movingMps ||
        Math.max(Math.abs(s.steerRad), Math.abs(c.steerRad)) > tool.movingSteerDeg * rad)
    )
      return fail('tool transport limit');
  }
  if (tracks && (s.steerRad || c.steerRad) && (!l.rateDegS || !l.steerDeg))
    return fail('missing track control limits', 0, 0, 'base', true);
  if (c.gear !== s.gear && s.speedMps !== 0) return fail('stop before shifting');
  for (const b of [s, c]) {
    const max = b.gear === 1 ? l.forwardMps : l.reverseMps;
    if (!max || b.speedMps * b.gear < 0 || Math.abs(b.speedMps) > max)
      return fail('gear or speed', b.speedMps, max);
    if (Math.abs(b.steerRad) > l.steerDeg * rad) return fail('steering stop', b.steerRad, l.steerDeg * rad);
  }
  const dv = c.speedMps - s.speedMps,
    dd = c.steerRad - s.steerRad;
  const rate = Math.abs(c.speedMps) > Math.abs(s.speedMps) ? l.accelMps2 : l.brakeMps2;
  if (Math.abs(dv) > rate * dt + 1e-10) return fail('acceleration', Math.abs(dv) / dt, rate);
  if (Math.abs(dd) > l.rateDegS * rad * dt + 1e-10 || (!l.restSteer && dd && (!s.speedMps || !c.speedMps)))
    return fail('steering rate', dd / dt, l.rateDegS * rad);
  const count = Math.ceil(dt * 100),
    h = dt / count;
  for (let i = 1; i <= count; i++) {
    const f = i / count,
      next = {
        ...s,
        toolRad: state.toolRad + (end - state.toolRad) * f,
        timeS: state.timeS + i * h,
        gear: c.gear,
        speedMps: state.speedMps + dv * f,
        steerRad: state.steerRad + dd * f,
        travel: { ...s.travel },
      };
    const ds = ((s.speedMps + next.speedMps) * h) / 2,
      d = (s.steerRad + next.steerRad) / 2,
      k = curvature(p, d);
    // Project hinge velocity onto the front lateral axis to solve rear yaw.
    const aM = hinge?.zM ?? 0,
      bM = p.measures.wheelbase - aM,
      delta = next.steerRad - s.steerRad;
    const yaw = hinge ? (ds * Math.sin(d) - bM * delta) / (bM + aM * Math.cos(d)) : k * ds + pivot * h;
    if (tracks) {
      if (ds && Math.abs(yaw) > Math.abs(ds) / tracks.minRadiusM) return fail('track radius');
      for (const [j, id] of [tracks.left, tracks.right].entries()) {
        const path = ds + (j - 0.5) * tracks.gaugeM * yaw;
        const peak = pivot
          ? Math.abs(path / h)
          : Math.max(Math.abs(s.speedMps), Math.abs(next.speedMps)) *
            Math.max(
              ...[s, next].map((b) => Math.abs(1 + (j - 0.5) * tracks.gaugeM * curvature(p, b.steerRad))),
            );
        const max = path < 0 ? l.reverseMps : l.forwardMps;
        if (peak > max + 1e-9) return fail('track speed', peak, max, id);
        next.travel[id] += path;
      }
    }
    if (tow) {
      const angle = s.yawRad - s.trailerRad;
      // Midpoint integration of lateral hitch displacement at the trailer axle.
      const step = (u: number) => (ds * Math.sin(u) + tow.zM * yaw * Math.cos(u)) / tow.lengthM;
      next.trailerRad += step(angle + (yaw - step(angle)) / 2);
      const bend = Math.max(Math.abs(angle), Math.abs(s.yawRad + yaw - next.trailerRad));
      if (bend > tow.limitDeg * rad) return fail('jackknife', bend, tow.limitDeg * rad, tow.joint);
      // In tractor space only the hitch rotates. Bound each box about its mid-angle.
      const endAngle = next.trailerRad - (s.yawRad + yaw),
        mid = (endAngle - angle) / 2;
      for (const body of p.pieces.filter((b) => b.parent === tow.joint && b.layer === 'solid')) {
        const [x, y, z] = body.center,
          [w, u, l] = body.half;
        const co = Math.cos(mid),
          si = Math.sin(mid);
        const margin =
          (Math.hypot(Math.abs(x) + w, Math.abs(z - tow.zM) + l) * Math.abs(endAngle + angle)) / 2;
        const cx = x * co + (z - tow.zM) * si,
          cz = tow.zM + (z - tow.zM) * co - x * si;
        for (const fixed of p.pieces.filter((b) => !b.parent && b.layer === 'solid')) {
          const [fx, fy, fz] = fixed.center,
            [fw, fu, fl] = fixed.half;
          if (
            Math.abs(y - fy) <= u + fu &&
            Math.abs(cx - fx) <= fw + w * Math.abs(co) + l * Math.abs(si) + margin &&
            Math.abs(cz - fz) <= fl + w * Math.abs(si) + l * Math.abs(co) + margin
          )
            return fail('trailer self-contact', bend, tow.limitDeg * rad, body.id);
        }
      }
    }
    const lateral =
      Math.max(s.speedMps ** 2, next.speedMps ** 2) *
      Math.max(Math.abs(curvature(p, s.steerRad)), Math.abs(curvature(p, next.steerRad)));
    if (lateral > l.lateralMps2) return fail('lateral acceleration', lateral, l.lateralMps2);
    const before = sampleVehicleRig(p, s),
      after = sampleVehicleRig(p, next);
    for (const a of p.v.axles)
      for (const [j, id] of a.wheels.entries()) {
        const steer = a.steers?.[j];
        if (steer) {
          const stop = Math.max(Math.abs(before[steer]), Math.abs(after[steer]));
          if (stop > l.wheelDeg) return fail('wheel stop', stop, l.wheelDeg, steer);
          const slew = Math.abs(after[steer] - before[steer]) / h;
          if (slew > l.wheelRateDegS + 1e-8) return fail('wheel rate', slew, l.wheelRateDegS, steer);
        }
        const offset = (j - 0.5) * a.trackM;
        // Project onto the rolling direction for scrub-capable tandem axles.
        if (hinge)
          next.travel[id] +=
            a.zM === 0
              ? ds + offset * yaw
              : ds * Math.cos(d) + aM * yaw * Math.sin(d) + offset * (yaw + delta);
        else {
          const angle = steer ? ((before[steer] + after[steer]) * rad) / 2 : 0;
          next.travel[id] += (ds + offset * yaw) * Math.cos(angle) + a.zM * yaw * Math.sin(angle);
        }
      }
    const chord = Math.abs(yaw) < 1e-9 ? ds : (ds * Math.sin(yaw / 2)) / (yaw / 2);
    next.xM += chord * Math.sin(s.yawRad + yaw / 2);
    next.zM += chord * Math.cos(s.yawRad + yaw / 2);
    next.yawRad += yaw;
    next.distanceM += ds;
    s = next;
    notify?.(s);
  }
  if (c.goal)
    for (const key of Object.keys(c.goal) as (keyof typeof c.goal)[]) {
      const target = c.goal[key]!;
      if (!finite(target) || !finite(s[key]) || Math.abs(s[key] - target) > 1e-6)
        return fail('unreachable ' + key, s[key], target);
    }
  return { status: 'feasible' as const, state: s, rig: sampleVehicleRig(p, s), violation: undefined };
}
export function validateManeuver(p: Profile, state: State, segments: Segment[]) {
  let result = advanceVehicle(p, state, segments[0] ?? ({} as Segment));
  for (let i = 1; i < segments.length && result.status === 'feasible'; i++)
    result = advanceVehicle(p, result.state, segments[i]);
  return { ...result, clearance: 'unchecked' as const };
}

import type { Profile } from './compiler';
import { advanceVehicle, rad, sampleVehicleRig, start, type State, type Segment } from './runtime';
type Vec = number[];
export type Box = { id: string; layer: string; min: Vec; max: Vec };
const plus = (a: Vec, b: Vec) => a.map((v, i) => v + b[i]);
const sub = (a: Vec, b: Vec) => a.map((v, i) => v - b[i]);
function rotate([x, y, z]: Vec, axis: number, d: number) {
  const c = Math.cos(d),
    s = Math.sin(d);
  return axis === 0
    ? [x, y * c - z * s, z * c + y * s]
    : axis === 1
      ? [x * c + z * s, y, z * c - x * s]
      : [x * c - y * s, y * c + x * s, z];
}
export function pose(p: Profile, s: State, rig = sampleVehicleRig(p, s)) {
  const world = (v: Vec) => plus([s.xM, 0, s.zM], rotate(v, 1, s.yawRad));
  const transforms = new Map<string, (v: Vec) => Vec>();
  const bodies: Record<string, Vec> = {};
  for (const f of p.frames) {
    const parent = f.parent ? transforms.get(f.parent)! : world;
    const d = (rig[f.id] ?? 0) * rad;
    bodies[f.id] = parent(f.rest);
    transforms.set(
      f.id,
      d ? (v) => parent(plus(f.rest, rotate(sub(v, f.rest), f.axis!.indexOf(1), d))) : parent,
    );
  }
  const parts = p.pieces.map((piece) => {
    const transform = piece.parent ? transforms.get(piece.parent)! : world;
    const center = transform(piece.center);
    const edges = piece.half.map((h, i) =>
      sub(transform(piece.center.map((x, j) => x + (i === j ? h : 0))), center),
    );
    const half = center.map((_, j) => Math.abs(edges[0][j]) + Math.abs(edges[1][j]) + Math.abs(edges[2][j]));
    return {
      id: piece.id,
      layer: piece.layer,
      center,
      edges,
      min: sub(center, half),
      max: plus(center, half),
    };
  });
  return { bodies, parts, root: world(p.rootToReference) };
}
export function overlaps(a: Box, b: Box, margin = 0) {
  return a.min.every((v, i) => v <= b.max[i] + margin && b.min[i] <= a.max[i] + margin);
}
export function union(a: Box, b: Box, pad = 0): Box {
  return {
    id: a.id,
    layer: a.layer,
    min: a.min.map((x, i) => Math.min(x, b.min[i]) - pad),
    max: a.max.map((x, i) => Math.max(x, b.max[i]) + pad),
  };
}
export function at(a: State, b: State, t: number): State {
  const s = { ...a, travel: { ...a.travel }, gear: b.gear };
  for (const k of [
    'xM',
    'zM',
    'yawRad',
    'toolRad',
    'trailerRad',
    'steerRad',
    'distanceM',
    'speedMps',
    'timeS',
  ] as const)
    s[k] += t * (b[k] - a[k]);
  for (const k in s.travel) s.travel[k] += t * (b.travel[k] - a.travel[k]);
  return s;
}
export type Slice = { fromS: number; toS: number; boxes: Box[]; errorM: number };
export type Sweep = {
  status: 'feasible' | 'infeasible' | 'unknown';
  states: State[];
  slices: Slice[];
  bounds: Box[];
  errorM: number;
  violation?: ReturnType<typeof advanceVehicle>['violation'];
  clearance: 'unchecked';
};
export function sweepVehicle(
  p: Profile,
  initial: State,
  segments: Segment[],
  toleranceM = 0.025,
  terrain = { pitchRad: 0, rollRad: 0 },
): Sweep {
  const out: Sweep = {
    states: [initial],
    slices: [],
    status: 'feasible',
    bounds: [],
    errorM: 0,
    clearance: 'unchecked',
  };
  let s = initial;
  function uncertain(reason: string) {
    out.status = 'unknown';
    out.violation = { reason, timeS: s.timeS, observed: out.errorM, limit: toleranceM, part: 'base' };
    return out;
  }
  if (terrain.pitchRad !== 0 || terrain.rollRad !== 0) return uncertain('unsupported terrain');
  if (!segments.length || !Number.isFinite(toleranceM) || toleranceM <= p.v.toleranceM + 1e-7)
    return uncertain('missing controls or insufficient tolerance');
  const lengths = new Map<string, number>();
  for (const f of p.frames) lengths.set(f.id, (lengths.get(f.parent ?? '') ?? 0) + Math.hypot(...f.position));
  let prev = pose(p, s).parts,
    prevRig = sampleVehicleRig(p, s);
  for (const c of segments) {
    const path: State[] = [];
    const r = advanceVehicle(p, s, c, c.dt, (point) => path.push(point));
    for (const next of path) {
      const rig = sampleVehicleRig(p, next);
      // On a normalized tick both root translation and local angles interpolate linearly.
      // For a link rotated through nested angles the second derivative norm is
      // bounded by link length times (sum of absolute angle changes)^2.
      const angles = new Map<string, number>();
      for (const f of p.frames)
        angles.set(
          f.id,
          (angles.get(f.parent ?? '') ?? Math.abs(next.yawRad - s.yawRad)) +
            Math.abs((rig[f.id] ?? 0) - (prevRig[f.id] ?? 0)) * rad,
        );
      let second = 0;
      for (const piece of p.pieces) {
        const id = piece.parent ?? '',
          parent = p.frames.find((f) => f.id === id);
        const reach =
          (lengths.get(id) ?? 0) +
          Math.hypot(...sub(piece.center, parent?.rest ?? [0, 0, 0])) +
          Math.hypot(...piece.half) +
          Math.hypot(...p.v.referenceM);
        second = Math.max(second, reach * (angles.get(id) ?? Math.abs(next.yawRad - s.yawRad)) ** 2);
      }
      const floor = p.v.toleranceM + 1e-7;
      const n = Math.max(1, Math.ceil(Math.sqrt(second / (8 * (toleranceM - floor)))));
      if (!Number.isFinite(n) || out.slices.length + n > 30000) return uncertain('subdivision budget');
      const errorM = floor + second / (8 * n * n);
      out.errorM = Math.max(out.errorM, errorM);
      for (let j = 1; j <= n; j++) {
        const f = j / n,
          point = j === n ? next : at(s, next, f);
        const joints =
          j === n
            ? rig
            : Object.fromEntries(Object.keys(rig).map((k) => [k, prevRig[k] + f * (rig[k] - prevRig[k])]));
        const current = pose(p, point, joints).parts;
        const boxes = current.map((b, i) => union(prev[i], b, errorM));
        out.bounds = out.bounds.length ? boxes.map((b, i) => union(out.bounds[i], b)) : boxes;
        out.slices.push({
          fromS: s.timeS + ((next.timeS - s.timeS) * (j - 1)) / n,
          toS: point.timeS,
          boxes,
          errorM,
        });
        prev = current;
      }
      s = next;
      prevRig = rig;
      out.states.push(s);
    }
    if (r.violation) {
      out.status = r.status;
      out.violation = r.violation;
      break;
    }
  }
  return out;
}
export function firstContact(
  result: Sweep,
  obstacles: (Box & { fromS?: number; toS?: number })[],
  margin = 0,
) {
  if (!Number.isFinite(margin) || margin < 0) throw Error('Invalid margin');
  for (const slice of result.slices)
    for (const b of slice.boxes)
      for (const o of obstacles) {
        if ([b.layer, o.layer].some((l) => l === 'receive' || l === 'decorative')) continue;
        if ((o.fromS ?? -Infinity) > slice.toS || (o.toS ?? Infinity) < slice.fromS) continue;
        if (overlaps(b, o, margin))
          return { fromS: slice.fromS, toS: slice.toS, part: b.id, obstacle: o.id, box: b };
      }
}
export function sweepCache(capacity = 8) {
  if (!Number.isInteger(capacity) || capacity < 1 || capacity > 128) throw Error('Invalid capacity');
  const entries = new Map<string, Sweep>();
  return (p: Profile, s: State, segments: Segment[], tol = 0.025, digest = 'local') => {
    const key = JSON.stringify([p, s, segments, tol, digest], (_, v) => {
      if (typeof v === 'number' && !Number.isFinite(v)) throw Error('Nonfinite key');
      return v;
    });
    const hit = entries.get(key);
    if (hit) return hit;
    const result = sweepVehicle(p, s, segments, tol);
    if (result.status === 'feasible') {
      if (entries.size >= capacity) entries.delete(entries.keys().next().value!);
      entries.set(key, result);
    }
    return result;
  };
}
// Exact entry states. No interpolation between cached manoeuvres.
export function primitives(p: Profile, toleranceM = 0.025) {
  const v = p.v,
    l = v.limits,
    initial = start(p);
  const list: {
    id: string;
    initial: State;
    controls: Segment[];
    durationS: number;
    distanceM: number;
    end: State;
    sweep: Sweep;
  }[] = [];
  function add(id: string, controls: Segment[]) {
    const sweep = sweepVehicle(p, initial, controls, toleranceM);
    if (sweep.status !== 'feasible') return;
    const end = sweep.states.at(-1)!;
    list.push({ id, initial, controls, durationS: end.timeS, distanceM: end.distanceM, end, sweep });
  }
  const stop: Segment = { dt: 1, speedMps: 0, gear: 1, steerRad: 0 };
  if (v.model !== 'stationary') {
    for (const gear of [1, -1] as const)
      for (const side of [0, 1, -1]) {
        const d = side * Math.min(20, l.steerDeg ?? 0) * rad;
        if (side && !d) continue;
        const rest = { ...stop, gear, steerRad: d },
          go = { ...rest, speedMps: gear };
        const path = [...(side ? [{ ...rest, dt: 2 }] : []), go, { ...go, dt: 2 }, rest];
        add((gear === 1 ? 'forward' : 'reverse') + ['Right', 'Dock', 'Left'][side + 1], path);
        if (gear === -1 && side)
          add('withdrawTurn' + side, [
            ...path,
            { ...stop, steerRad: d },
            { ...go, gear: 1, speedMps: 1 },
            { ...stop, steerRad: d },
          ]);
      }
  }
  if (v.tracks?.pivotDegS) add('pivot', [{ ...stop, pivotRadS: v.tracks.pivotDegS * rad }]);
  if (v.tool)
    add('operate', [{ ...stop, toolRad: v.tool.limitDeg * rad, dt: v.tool.limitDeg / v.tool.rateDegS }]);
  return list;
}

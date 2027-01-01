import { xyz } from '../assembly/layout';
import { compileProcedural, procedural } from '../agent/procedural';
import { Box3, Vector3 } from 'three';
import { partBox } from '../assembly/bounds';
import type { Declaration } from './schema';
export function inspectVehicle(recipe: unknown) {
  const spec = procedural.parse(recipe),
    model = compileProcedural(spec),
    v = spec.vehicle;
  if (!v) throw Error('Missing vehicle declaration');
  const missing: string[] = [],
    frames = [
      ...(model.groups ?? []).map((g) => ({ ...g, axis: undefined })),
      ...model.joints.map((j) => ({ ...j, position: j.pivot })),
    ];
  const origin = new Vector3(...v.referenceM),
    positions = new Map<string, Vector3>();
  for (const f of frames)
    positions.set(
      f.id,
      new Vector3(...f.position).add(f.parent ? positions.get(f.parent)! : origin.clone().negate()),
    );
  const assigned = new Set<string>();
  function bind(id: string, axis: number) {
    const j = model.joints.find((j) => j.id === id);
    if (!j || j.motion !== 'rotate' || j.axis[axis] !== 1 || assigned.has(id))
      throw Error('Broken joint or axis: ' + id);
    assigned.add(id);
    return positions.get(id)!;
  }
  function match(actual: number, expected: number, name: string) {
    if (Math.abs(actual - expected) > v!.toleranceM) throw Error('Geometry mismatch: ' + name);
  }
  const h = v.hinge,
    t = v.tow;
  if (h) match(bind(h.joint, 1).distanceTo(new Vector3(0, 0, h.zM)), 0, 'hinge');
  if (t) match(bind(t.joint, 1).distanceTo(new Vector3(0, 0, t.zM)), 0, 'hitch');
  if (v.tool) bind(v.tool.joint, model.joints.find((j) => j.id === v.tool!.joint)?.axis.indexOf(1) ?? -1);
  if (v.tracks) {
    for (const [i, k] of [v.tracks.left, v.tracks.right].entries())
      match(bind(k, 0).x, (0.5 - i) * v.tracks.gaugeM, k);
  }
  const patches: Record<string, number[]> = {};
  for (const a of v.axles)
    for (const [i, k] of a.wheels.entries()) {
      const p = bind(k, 0);
      match(p.distanceTo(new Vector3((0.5 - i) * a.trackM, a.radiusM, a.zM)), 0, k);
      patches[k] = [p.x, 0, p.z];
      if (a.steers) {
        match(bind(a.steers[i], 1).distanceTo(p), 0, k);
        if (model.joints.find((j) => j.id === k)?.parent !== a.steers[i]) throw Error('Steering parent ' + k);
      } else if (a.ratio) missing.push(k + ' steering');
    }
  for (const j of model.joints) if (!assigned.has(j.id)) missing.push('binding ' + j.id);
  for (const id of Object.keys(v.layers ?? {}))
    if (!model.parts.some((p) => p.id === id)) throw Error('Unknown part ' + id);
  const bounds = new Box3();
  const pieces = model.parts.map((p) => {
    const center = new Vector3(...p.position).add(
      p.parent ? positions.get(p.parent)! : origin.clone().negate(),
    );
    const box = partBox(p, center),
      layer = v.layers?.[p.id] ?? 'solid';
    if (layer !== 'receive' && layer !== 'clearance') bounds.union(box);
    return {
      id: p.id,
      parent: p.parent,
      center: xyz(center),
      half: xyz(box.getSize(new Vector3()).multiplyScalar(0.5)),
      layer,
    };
  });
  const size = bounds.getSize(new Vector3()),
    zs = v.axles.map((a) => a.zM),
    front = Math.max(0, ...zs),
    rear = Math.min(0, ...zs);
  const measures = {
    underside: Math.min(
      ...pieces.filter((b) => b.layer === 'solid').map((b) => b.center[1] - b.half[1]),
      size.y,
    ),
    length: size.z,
    width: size.x,
    height: size.y,
    wheelbase: front - rear,
    frontOverhang: bounds.max.z - front,
    rearOverhang: rear - bounds.min.z,
  };
  for (const [key, value] of Object.entries(v.dimensionsM ?? {}))
    match(measures[key as keyof typeof measures], value, key);
  const need = (...keys: (keyof Declaration['limits'])[]) =>
    keys.forEach((k) => {
      if (v.limits[k] === undefined) missing.push(k);
    });
  if (v.model !== 'stationary') {
    need('forwardMps', 'reverseMps', 'accelMps2', 'brakeMps2', 'lateralMps2');
    if (v.model === 'tracks') {
      if (!v.tracks) missing.push('tracks');
    } else {
      need('steerDeg', 'rateDegS', 'restSteer', 'wheelDeg', 'wheelRateDegS');
      if (!zs.includes(0) || !measures.wheelbase) missing.push('reference axle and wheelbase');
      if (v.model === 'hinge') {
        if (!h || h.zM >= front || rear !== 0) missing.push('hinge geometry');
      } else if (
        !v.axles.some((a) => a.ratio === 1 && a.zM === (v.model === 'rear' ? rear : front) && a.zM !== 0)
      )
        missing.push('steering axle');
    }
  }
  for (const [kind, group] of Object.entries({ tracks: v.tracks, tow: t, hinge: h }))
    if (!!group !== (v.model === kind)) missing.push(kind + ' configuration');
  if (!pieces.some((b) => b.layer === 'solid')) missing.push('solid geometry');
  if (v.axles.some((a) => Math.abs(a.ratio) * (v.limits.steerDeg ?? 0) >= 89))
    missing.push('axle steering range');
  for (const axle of v.axles)
    for (const wheel of axle.wheels) {
      const tyre = pieces.find((b) => b.parent === wheel && b.layer === 'support');
      if (!tyre) missing.push(wheel + ' support geometry');
      else {
        match(tyre.half[0] * 2, axle.widthM, wheel + ' width');
        match(tyre.half[1], axle.radiusM, wheel + ' radius');
        match(tyre.half[2], axle.radiusM, wheel + ' radius');
      }
    }
  const radius =
    measures.wheelbase && v.limits.steerDeg
      ? measures.wheelbase / Math.tan((v.limits.steerDeg * Math.PI) / 180)
      : 0;
  const envelopes = pieces.map((b) => {
    const [x, y, z] = b.center,
      [w, u, l] = b.half;
    const pivot = positions.get(b.parent ?? '') ?? new Vector3();
    return {
      id: b.id,
      reachM: Math.hypot(Math.abs(x - pivot.x) + w, Math.abs(y - pivot.y) + u, Math.abs(z - pivot.z) + l),
      circleM: Math.hypot(Math.abs(x) + w, Math.abs(z) + l),
      restTurns:
        radius && !h && !t
          ? [radius, -radius].map((r) => ({
              radiusM: r,
              innerM: Math.hypot(Math.max(0, Math.abs(x - r) - w), Math.max(0, Math.abs(z) - l)),
              outerM: Math.hypot(Math.abs(x - r) + w, Math.abs(z) + l),
            }))
          : [],
    };
  });
  const provenance = Object.entries(measures).map(([name, value]) => ({
    name,
    value,
    unit: 'm',
    source: name === 'wheelbase' ? 'derived' : 'measured',
    ids: name === 'wheelbase' ? v.axles.flatMap((a) => a.wheels) : pieces.map((p) => p.id),
    toleranceM: v.toleranceM,
  }));
  return {
    schema: 'vehicle-motion/v1' as const,
    solver: 1,
    units: 'm,rad,s',
    axes: '+Y up +Z forward +X left',
    name: model.name,
    v,
    measures,
    envelopes,
    receivingM3: pieces
      .filter((p) => p.layer === 'receive')
      .reduce((v, b) => v + 8 * b.half[0] * b.half[1] * b.half[2], 0),
    provenance,
    authored: { source: 'authored', ids: [model.name], reason: v.rationale, toleranceM: v.toleranceM },
    referenceToRoot: v.referenceM,
    rootToReference: v.referenceM.map((x) => -x),
    patches,
    frames: frames.map((f) => ({
      id: f.id,
      parent: f.parent,
      axis: f.axis,
      position: f.position,
      rest: xyz(positions.get(f.id)!),
    })),
    pieces,
    missing,
  };
}
export function compileVehicle(recipe: unknown) {
  const profile = inspectVehicle(recipe);
  if (profile.missing.length) throw Error('Missing: ' + profile.missing.join(', '));
  return profile;
}
export type Profile = ReturnType<typeof compileVehicle>;

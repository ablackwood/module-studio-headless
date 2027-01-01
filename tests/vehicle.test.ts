import { it, expect } from 'vitest';
import { fixture } from '../src/vehicle/fixtures';
import { compileVehicle, inspectVehicle } from '../src/vehicle/compiler';
it('measures assembled parts and diagnoses missing capabilities', () => {
  const r = fixture(),
    p = compileVehicle(r);
  expect(p.measures.wheelbase).toBe(4.5);
  expect(p.patches.frontL).toEqual([1, 0, 4.5]);
  expect(p.rootToReference[2]).toBe(1);
  delete r.vehicle.limits.brakeMps2;
  expect(inspectVehicle(r).missing).toContain('brakeMps2');
  expect(() => compileVehicle(r)).toThrow(/brake/);
  r.vehicle.axles[0].zM = 1;
  expect(() => inspectVehicle(r)).toThrow(/mismatch/);
});
import {
  advanceVehicle as move,
  start,
  turn,
  rad,
  constructionHeading,
  validateManeuver,
} from '../src/vehicle/runtime';
it('steers without pivot, follows signed wheel arcs and retraces', () => {
  const p = compileVehicle(fixture()),
    d = 35 * rad,
    c = { speedMps: 0, gear: 1 as const, steerRad: d, dt: 2 };
  const rest = move(p, start(p), c);
  expect(rest.state.yawRad).toBe(0);
  expect(rest.rig.frontSL).toBeGreaterThan(rest.rig.frontSR);
  for (const goal of [{ yawRad: Math.PI / 2 }, { xM: 2 }])
    expect(move(p, start(p), { ...c, goal }).status).toBe('infeasible');
  const R = turn(p, rest.state)!.radiusM;
  expect(R).toBeCloseTo(6.426666, 3);
  expect(move(p, rest.state, { ...c, speedMps: 2, goal: { yawRad: Math.PI / 2 } }).status).toBe('infeasible');
  const arc = [
    { ...c, speedMps: 2, dt: 1 },
    { ...c, speedMps: 2, dt: (R * Math.PI) / 4 - 1 },
    { ...c, dt: 1 },
  ];
  const out = validateManeuver(p, rest.state, arc);
  expect(out.status).toBe('feasible');
  expect(out.state.xM).toBeCloseTo(R, 8);
  expect(out.state.yawRad).toBeCloseTo(Math.PI / 2, 8);
  const back = validateManeuver(
    p,
    out.state,
    arc.map((x) => ({ ...x, speedMps: -x.speedMps, gear: -1 })),
  );
  expect(back.state.zM).toBeCloseTo(0, 8);
  expect(back.state.travel.frontL).toBeCloseTo(0, 8);
  expect(move(p, start(p, { speedMps: 1 }), { ...c, gear: -1 }).status).toBe('infeasible');
  expect(validateManeuver(p, start(p), []).status).toBe('infeasible');
  for (const yawRad of [0, 90, 180, 270].map((x) => x * rad)) {
    const a = move(p, start(p, { yawRad, xM: 3, zM: -9 }), { ...c, speedMps: 1, steerRad: 1e-12 });
    expect(a.state.xM).toBeCloseTo(3 + Math.cos(constructionHeading(yawRad)));
    expect(a.state.zM).toBeCloseTo(-9 + Math.sin(constructionHeading(yawRad)));
  }
});
it('bounds differential tracks, deployment, rear steering, hinge and trailer', () => {
  const c = { dt: 1, gear: 1 as const, steerRad: 0, speedMps: 0 };
  for (const model of ['tracks', 'rear', 'multi', 'tow', 'hinge', 'stationary'] as const) {
    const p = compileVehicle(fixture(model)),
      s = start(p);
    const spin = move(p, s, { ...c, pivotRadS: 0.5 });
    expect(spin.status === 'feasible').toBe(model === 'tracks');
    if (model === 'tracks') {
      expect(spin.state.travel.left).toBeCloseTo(-2.55 / 4);
      expect(spin.state.travel.right).toBeCloseTo(2.55 / 4);
      p.v.tracks!.pivotDegS = 0;
      expect(move(p, s, { ...c, pivotRadS: 0.5 }).status).toBe('infeasible');
    }
    expect(move(p, s, { ...c, crab: true }).status).toBe('infeasible');
    expect(move(p, { ...s, mode: 'deployed' }, { ...c, speedMps: 1 }).status).toBe('infeasible');
    if (model === 'stationary') {
      expect(move(p, { ...s, mode: 'deployed' }, { ...c, toolRad: 0.5 }).status).toBe('feasible');
      continue;
    }
    const a = move(p, s, { ...c, dt: 2, speedMps: 2, steerRad: 0.3 });
    expect(a.status).toBe('feasible');
    if (model === 'rear') expect(a.state.yawRad).toBeLessThan(0);
    if (model === 'hinge') expect(a.rig.link).toBeCloseTo(0.3 / rad);
    if (model === 'tow') {
      expect(a.state.trailerRad).not.toBe(a.state.yawRad);
      expect(move(p, { ...s, trailerRad: 1 }, { ...c, speedMps: -2, gear: -1 }).violation?.reason).toBe(
        'jackknife',
      );
    }
  }
});

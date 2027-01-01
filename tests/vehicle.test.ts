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
import { sweepVehicle, sweepCache, pose, firstContact } from '../src/vehicle/clearance';
import { packSweep, unpackSweep, vehicleSidecar, verifyVehicle } from '../src/vehicle/package';
import { StudioRuntime } from '../scripts/mcp-runtime';
import { compileProcedural } from '../src/agent/procedural';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
it('covers intermediate boom contact, separates time and invalidates changed widths', async () => {
  const p = compileVehicle(fixture('stationary')),
    s = start(p),
    cache = sweepCache();
  const c = { dt: 4, toolRad: Math.PI, speedMps: 0, gear: 1 as const, steerRad: 0 };
  const a = cache(p, s, [c]);
  expect(a.status).toBe('feasible');
  expect(a.errorM).toBeLessThanOrEqual(0.025);
  const post = { id: 'post', layer: 'solid', min: [4, 1, -0.002], max: [4.01, 2, 0.002] };
  expect(firstContact(a, [post])?.part).toBe('boom');
  expect(firstContact(a, [{ ...post, toS: 0.3 }])).toBeUndefined();
  expect(a).toBe(cache(p, s, [c]));
  const tow = compileVehicle(fixture('tow')),
    wide = compileVehicle(fixture('tow', 4));
  expect(cache(tow, start(tow), [{ ...c, toolRad: 0 }])).not.toBe(
    cache(wide, start(wide), [{ ...c, toolRad: 0 }]),
  );
  expect(sweepVehicle(p, s, [c], 0.0001).status).toBe('unknown');
  const { buffer, header } = await packSweep(a, 'abc');
  expect((await unpackSweep(p, 'abc', header, buffer))[3].boxes).toEqual(a.slices[3].boxes);
  await expect(unpackSweep(p, 'abc', header, buffer.slice(8))).rejects.toThrow();
});
it('binds final meshopt bytes, root offset and joint IDs', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'vehicle-'));
  try {
    const r = new StudioRuntime(),
      recipe = fixture(),
      p = compileVehicle(recipe);
    const a = r.createAssembly(compileProcedural(recipe), 4, 0);
    if (!a.ok) throw Error(a.error);
    const outputPath = join(dir, 'test.glb');
    await r.exportGlbFile({ rootId: a.result.rootId, outputPath, options: { compression: 'meshopt' } });
    const bytes = Uint8Array.from(await readFile(outputPath)).buffer;
    const side = await vehicleSidecar(p, bytes);
    expect((await verifyVehicle(bytes, JSON.stringify(side))).profile.name).toBe(p.name);
    expect(pose(p, start(p)).root[2]).toBe(1);
    await expect(verifyVehicle(bytes, JSON.stringify({ ...side, nodes: {} }))).rejects.toThrow();
    new Uint8Array(bytes)[bytes.byteLength - 1] ^= 1;
    await expect(verifyVehicle(bytes, JSON.stringify(side))).rejects.toThrow();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
it('covers bed lift between key poses and agrees across time steps and mirrors', () => {
  const p = compileVehicle(fixture()),
    s = start(p, { speedMps: 1 });
  const bridge = { id: 'beam', layer: 'solid', min: [-2, 3.4, 2.7], max: [2, 3.5, 2.8] };
  const drive = { dt: 2, speedMps: 1, gear: 1 as const, steerRad: 0 };
  const lift = { ...drive, toolRad: 45 * rad };
  expect(firstContact(sweepVehicle(p, s, [drive]), [bridge])).toBeUndefined();
  expect(firstContact(sweepVehicle(p, s, [lift, { ...drive, toolRad: 0 }]), [bridge])).toBeDefined();
  const a = move(p, s, { ...drive, steerRad: 0.5 });
  const b = move(p, s, { ...drive, steerRad: -0.5 });
  expect(a.state.xM).toBeCloseTo(-b.state.xM, 9);
  const split = validateManeuver(p, s, [
    { ...drive, dt: 1, steerRad: 0.25 },
    { ...drive, dt: 1, steerRad: 0.5 },
  ]);
  expect(a.state.xM).toBeCloseTo(split.state.xM, 8);
});
import { exportGameAsset } from '../scripts/game';
it('verifies every game LOD with its own digest and rejects rescaled geometry', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'vehicle-game-'));
  try {
    const r = new StudioRuntime(),
      recipe = fixture();
    const a = r.createAssembly(compileProcedural(recipe), 4, 0);
    if (!a.ok) throw Error(a.error);
    const filePath = join(dir, 'tipper.glb'),
      directory = join(dir, 'lod');
    await r.exportGlbFile({
      rootId: a.result.rootId,
      outputPath: filePath,
      options: { compression: 'meshopt' },
      vehicle: compileVehicle(recipe),
    });
    await exportGameAsset({ filePath, directory, vehicleMotion: true });
    for (let level = 0; level < 3; level++) {
      const base = join(directory, 'base-lod' + level);
      const verified = await verifyVehicle(
        Uint8Array.from(await readFile(base + '.glb')).buffer,
        await readFile(base + '.vehicle.json', 'utf8'),
      );
      expect(verified.nodes.frontSL).toBeDefined();
    }
    await expect(
      exportGameAsset({
        filePath,
        directory: join(dir, 'bad'),
        vehicleMotion: true,
        variants: [{ id: 'scaled', scale: 2 }],
      }),
    ).rejects.toThrow();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 60000);

import { start, rad, turn } from '../../src/vehicle/runtime.ts';
import { pose, sweepVehicle, firstContact } from '../../src/vehicle/clearance.ts';
export function scenarios(profiles) {
  const tests = [];
  const drive = (dt, speedMps = 0, deg = 0, gear = speedMps < 0 ? -1 : 1, extra = {}) => ({
    dt,
    speedMps,
    steerRad: deg * rad,
    gear,
    ...extra,
  });
  const goal = (pose, steer = 0, v = 0) => ({ ...drive(2, v, steer), goal: pose });
  const block = (id, min, max) => ({ id, min, max, layer: 'solid' });
  const beam = block('Low beam', [-2, 3.4, 2.7], [2, 3.5, 2.8]);
  const add = (title, model, initial, controls, reason = '', obstacles = [], extra = {}) =>
    tests.push({ title, model, initial, controls, reason, obstacles, ...extra });
  const R = turn(profiles.front, start(profiles.front, { steerRad: 35 * rad })).radiusM;
  const arc = (g) => [drive(1, 2 * g, 35), drive((Math.PI * R) / 4 - 1, 2 * g, 35), drive(1, 0, 35, g)];
  add('Tipper · Full lock & return', 'front', {}, [drive(1.5, 0, 35), ...arc(1), ...arc(-1)]);
  add('Tipper · Stationary spin', 'front', {}, [goal({ yawRad: Math.PI / 2 })], 'unreachable');
  add('Tipper · Sideways hop', 'front', {}, [goal({ xM: 3 })], 'unreachable');
  add(
    'Tipper · Two metre corner',
    'front',
    { steerRad: 35 * rad },
    [goal({ yawRad: Math.PI / 2, xM: 1.27, zM: 1.27 }, 35, 2)],
    'unreachable',
  );
  const truck = pose(profiles.front, start(profiles.front)).parts;
  const bed = truck.find((x) => x.layer === 'receive');
  const bucket = pose(profiles.hinge, start(profiles.hinge)).parts.find((x) => x.id === 'bucket');
  const dock = bucket.center[2],
    slot = bed.center[2];
  for (const [name, side, fault] of [
    ['Port', 1],
    ['Starboard', -1],
    ['Low bucket', 1, 'low'],
    ['Cab strike', 1, 'cab'],
    ['Overrun', 1, 'over'],
  ]) {
    const low = fault === 'low' ? 32 * rad : 0;
    const path = [drive(1, 0, 0, 1, { toolRad: low }), drive(1, 1), drive(2, 1), drive(1)];
    if (fault === 'over') path.push(drive(1, 1), drive(3, 1));
    else if (!fault)
      path.push(
        drive(1, 0, 0, 1, { toolRad: 0.14 }),
        drive(1, 0, 0, 1, { toolRad: 0 }),
        drive(1, -1),
        drive(2, -1),
        drive(2, -1, side * 30),
        drive(2, -1, side * 30),
        drive(1, 0, side * 30, -1),
        drive(2, 0),
        drive(1, 1),
        drive(1, 1),
        drive(1),
      );
    add(
      'Loader · ' + name,
      'hinge',
      {
        xM: side * (dock + 3),
        zM: fault === 'cab' ? 4.3 : slot,
        yawRad: (-side * Math.PI) / 2,
        toolRad: 32 * rad,
      },
      path,
      fault ? 'contact' : '',
      truck,
      { truck: true, dump: !fault },
    );
  }
  add('Roller · Strip connector', 'multi', {}, [
    drive(2, 0, 30),
    drive(1, 1, 30),
    drive(3, 1, 30),
    drive(3, 1, -30),
    drive(3, 1, -30),
    drive(1, 0, -30),
  ]);
  add('Roller · Lateral shift', 'multi', {}, [goal({ xM: 2.3 })], 'unreachable');
  add('Dozer · Counter-rotation', 'tracks', {}, [drive(4, 0, 0, 1, { pivotRadS: Math.PI / 8 })]);
  add(
    'Dozer · Deployed lock',
    'tracks',
    { mode: 'deployed' },
    [drive(4, 0, 0, 1, { pivotRadS: 0.3 })],
    'locked',
  );
  add('Tipper · Bed down', 'front', { speedMps: 1 }, [drive(4, 1)], '', [beam]);
  add(
    'Tipper · Moving discharge',
    'front',
    { speedMps: 1 },
    [drive(2, 1, 0, 1, { toolRad: 45 * rad }), drive(2, 1, 0, 1, { toolRad: 0 })],
    'contact',
    [beam],
  );
  const bend = [drive(1, 2, 30), drive(4, 2, 30), drive(1, 0, 30)];
  for (const model of ['tow', 'wide'])
    add(
      'Trailer · ' + (model === 'wide' ? 'Wide implement' : 'Inside post'),
      model,
      { steerRad: 30 * rad },
      bend,
      'contact',
      [block('Post', [3.2, 0, 0.7], [3.3, 2, 0.8])],
    );
  add('Trailer · Reverse limit', 'tow', { trailerRad: 0.7 }, [drive(1, -2), drive(3, -2)], 'jackknife');
  add('Harvester · Rear steer', 'rear', {}, [drive(2, 1, 30), drive(4, 1, 30), drive(1, 0, 30)]);
  add('Multi-axle · Crab mode', 'multi', {}, [{ ...drive(1), crab: true }], 'crab');
  add('Multi-axle · Beyond lock', 'multi', {}, [drive(2, 0, 42)], 'stop');
  add('Crane · Outriggers locked', 'stationary', { mode: 'deployed' }, [drive(1, 1)], 'locked');
  for (const clear of [false, true])
    add(
      'Crane · ' + (clear ? 'Clear slew' : 'Thin post'),
      'stationary',
      { mode: 'deployed' },
      [drive(4, 0, 0, 1, { toolRad: Math.PI })],
      clear ? '' : 'contact',
      [block('Post', [clear ? 7 : 4, 0, -0.01], [clear ? 7.1 : 4.1, 3, 0.01])],
    );
  return tests;
}
export function solve(profiles, test) {
  const p = profiles[test.model],
    initial = start(p, test.initial);
  const result = sweepVehicle(p, initial, test.controls);
  const hit = firstContact(result, test.obstacles);
  const issue = hit ? 'contact ' + hit.part + ' / ' + hit.obstacle : result.violation?.reason || '';
  return { p, result, hit, issue, ok: test.reason ? issue.includes(test.reason) : !issue };
}

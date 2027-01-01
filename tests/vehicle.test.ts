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

import type { CyclicJointConstraint } from './types';

export function sampleCyclicJoint(constraint: CyclicJointConstraint, value: number): number {
  const { period, keys } = constraint;
  let phase = value % period;
  if (phase < 0) phase += period;
  // Keep the authored terminal pose at positive exact cycle endpoints.
  if (phase === 0 && value > 0) phase = period;
  if (phase === 0) return keys[0].value;
  if (phase === period) return keys[keys.length - 1].value;
  const index = keys.findIndex(key => key.phase >= phase);
  const a = keys[index - 1], b = keys[index];
  let t = (phase - a.phase) / (b.phase - a.phase);
  if (a.easing === 'easeInOut') t = t * t * (3 - 2 * t);
  return a.value + (b.value - a.value) * t;
}

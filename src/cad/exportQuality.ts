import type { CadDetail } from './types';

export const CAD_EXPORT_PRESETS = ['native', 'ultraLow', 'low', 'medium', 'high', 'veryHigh'] as const;
export type CadExportPreset = typeof CAD_EXPORT_PRESETS[number];
export interface CadExportQuality { preset: CadExportPreset; facets?: number; chordError?: number }
export const CAD_EXPORT_DEFAULTS = {
  ultraLow: { facets: 8, chordError: .01 },
  low: { facets: 12, chordError: .005 },
  medium: { facets: 32, chordError: .0002 },
  high: { facets: 64, chordError: .00005 },
  veryHigh: { facets: 128, chordError: .00001 },
};
export const CAD_EXPORT_LABELS: Record<CadExportPreset, string> = {
  native: 'Native · existing detail', ultraLow: 'Ultra Low · suppress blends',
  low: 'Low · fillets → chamfers', medium: 'Medium · preserve features',
  high: 'High · preserve features', veryHigh: 'Very High · preserve features',
};
export function readCadExportQuality(value: unknown): CadExportQuality {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
    Object.keys(value).some(k => !['preset', 'facets', 'chordError'].includes(k))) throw new Error('CAD quality requires only preset, facets and chordError (meters).');
  const q = value as CadExportQuality;
  if (!CAD_EXPORT_PRESETS.includes(q.preset)) throw new Error('Unknown CAD export preset.');
  if (q.facets !== undefined && (!Number.isInteger(q.facets) || q.facets < 3 || q.facets > 512)) throw new Error('Round-surface target must be 3–512 facets per full circle.');
  if (q.chordError !== undefined && (!Number.isFinite(q.chordError) || q.chordError < .000001 || q.chordError > .1)) throw new Error('Export chord deviation must be 0.001–100 mm.');
  if (q.preset === 'native' && (q.facets !== undefined || q.chordError !== undefined)) throw new Error('Native preserves existing detail; select an explicit polygon-resolution preset to override sampling.');
  return { preset: q.preset, ...(q.facets === undefined ? {} : { facets: q.facets }), ...(q.chordError === undefined ? {} : { chordError: q.chordError }) };
}
export function qualityDetail(q: CadExportQuality, radius?: number): CadDetail & { facets: number } {
  if (q.preset === 'native') throw new Error('Native detail is inherited, not a sampling preset.');
  const defaults = CAD_EXPORT_DEFAULTS[q.preset], facets = q.facets ?? defaults.facets;
  // OCCT's surface angular deflection is twice its boundary-curve step (calibrated
  // by actual closed cylinder meshes). A chord bound can request finer sampling.
  const sag = radius === undefined ? Infinity : radius * (1 - Math.cos(Math.PI / facets));
  // The pinned mesher's boundary deflection is conservative: 3× the analytic
  // candidate allows the angular target to govern a simple untrimmed cylinder.
  // This is a measured kernel parameter, NOT a certified max surface error.
  return { facets, tolerance: Math.min(q.chordError ?? defaults.chordError, 3 * sag),
    angularTolerance: 4 * Math.PI / facets * (1 + 1e-8) };
}
export function validateExportDetail(detail: CadDetail) {
  if (!Number.isFinite(detail.tolerance) || detail.tolerance < 1e-9 || detail.tolerance > .1 ||
    !Number.isFinite(detail.angularTolerance) || detail.angularTolerance < .01 || detail.angularTolerance > 4.2)
    throw new Error('Export-only sampling is outside safe chord/angle limits.');
}

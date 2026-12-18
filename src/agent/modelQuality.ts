import { z } from 'zod';
import type { ExportOptions, ExportReport } from '../io/export';
import { cadDetailInput } from './interfaceSchemas';

const limit = z.number().int().positive();
export const qualityTargets = z.strictObject({
  maxTriangles: limit.optional(),
  maxBytes: limit.optional(),
  maxDrawCalls: limit.optional(),
  maxWarnings: z.number().int().nonnegative().optional(),
  dimensions: z.strictObject({
    meters: z.tuple([z.number().nonnegative(), z.number().nonnegative(), z.number().nonnegative()]),
    tolerance: z.number().nonnegative(),
  }).optional(),
  maxCadDetail: cadDetailInput.optional().describe('Largest allowed CAD chord and angular tolerances, not certified surface error.'),
});
export type QualityTargets = z.infer<typeof qualityTargets>;

export function assessQuality(report: ExportReport, issues: { numErrors: number; numWarnings: number },
  targets: QualityTargets, options: ExportOptions) {
  const cad = report.cad ?? [];
  const failures: { metric: string; actual: number; limit: number; suggestion: string }[] = [];
  function check(metric: string, actual: number, limit: number | undefined, suggestion: string) {
    if (limit !== undefined && actual > limit) failures.push({ metric, actual, limit, suggestion });
  }
  const { triangles, fileSize, drawCalls, dimensions, validation } = report;
  const warnings = validation.warnings.length + issues.numWarnings;
  check('errors', issues.numErrors, 0, 'Resolve GLB validation errors before delivery.');
  check('warnings', warnings, targets.maxWarnings, 'Review export and Khronos diagnostics.');
  check('triangles', triangles, targets.maxTriangles, cad.length
    ? 'Try coarser CAD sampling within tolerance or simplify the source.' : 'Reduce source mesh complexity.');
  check('bytes', fileSize, targets.maxBytes, 'Optimize meshes or reduce geometry and texture costs.');
  check('drawCalls', drawCalls, targets.maxDrawCalls, 'Batch rigid meshes or consolidate materials.');
  const size = targets.dimensions;
  if (size) dimensions.forEach((value, i) => check(`dimensionError.${'xyz'[i]}`,
    Math.abs(value - size.meters[i]), size.tolerance, 'Check units, part sizes and rest-pose placement.'));
  const tolerance = Math.max(0, ...cad.map(body => body.tolerance));
  const angularTolerance = Math.max(0, ...cad.map(body => body.angularTolerance));
  if (targets.maxCadDetail) {
    if (!cad.length) throw new Error('maxCadDetail requires an included native CAD body.');
    check('tolerance', tolerance, targets.maxCadDetail.tolerance, 'Decrease CAD chord tolerance.');
    check('angularTolerance', angularTolerance, targets.maxCadDetail.angularTolerance, 'Decrease CAD angular tolerance.');
  }
  return {
    passed: failures.length === 0, options, failures,
    metrics: { triangles, bytes: fileSize, drawCalls, dimensions, warnings, errors: issues.numErrors,
      ...(cad.length ? { cadBodies: cad.length, tolerance, angularTolerance } : {}) },
    warnings: validation.warnings.slice(0, 10),
  };
}

export function refinementOptions(baseline: ReturnType<typeof assessQuality>, targets: QualityTargets) {
  const candidates: ExportOptions[] = [];
  const failed = (metric: string) => baseline.failures.some(f => f.metric === metric);
  const optimize = failed('drawCalls') || targets.maxBytes !== undefined;
  if (failed('drawCalls') || failed('bytes')) candidates.push({ optimizeMeshes: true });
  if (baseline.metrics.cadBodies && (failed('triangles') || failed('bytes') || failed('tolerance') ||
    failed('angularTolerance') || baseline.failures.some(f => f.metric.startsWith('dimensionError.')))) {
    const detail = targets.maxCadDetail;
    const samples = [];
    if (detail) samples.push(detail);
    if (targets.dimensions) samples.push({
      tolerance: Math.min(detail?.tolerance ?? 1, 0.00001),
      angularTolerance: Math.min(detail?.angularTolerance ?? 1, 0.08),
    });
    if (!detail && (failed('triangles') || failed('bytes'))) samples.push(
      { tolerance: 0.0002, angularTolerance: 0.4 }, { tolerance: 0.001, angularTolerance: 0.8 });
    for (const cadDetail of samples) {
      if (candidates.some(c => c.cadDetail?.tolerance === cadDetail.tolerance &&
        c.cadDetail.angularTolerance === cadDetail.angularTolerance)) continue;
      candidates.push({ cadDetail });
      if (optimize) candidates.push({ cadDetail, optimizeMeshes: true });
    }
  }
  return candidates;
}

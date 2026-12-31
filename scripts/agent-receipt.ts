// Only project the public copy. Internal references still see the complete sequence rows.
type Fields = Record<string, unknown>;
function object(v: unknown): v is Fields {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}
function alert(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(alert);
  if (!object(value)) return false;
  return Object.entries(value).some(([k, v]) => {
    if (['ok', 'valid', 'success'].includes(k) && v === false) return true;
    if (
      /^(?:num)?(?:errors?|warnings?|issues?|failures?|violations?|diagnostics?|messages?|reviews?)$/i.test(k)
    )
      return Array.isArray(v) ? v.length > 0 : Boolean(v);
    return alert(v);
  });
}
export function receipt(tool: string, row: unknown) {
  if (!object(row) || row.ok !== true || alert(row)) return row;
  const { revision, result: r } = row;
  if (tool === 'validate_scene' && Array.isArray(r)) return { result: r };
  if (!object(r)) return row;
  switch (tool) {
    case 'save_project_file':
    case 'open_project_file':
    case 'render_preview':
      return { revision };
    case 'create_plate':
    case 'create_parametric_part':
    case 'create_mechanical_assembly':
    case 'create_procedural_assembly':
      return { revision, result: { objectId: r.objectId, rootId: r.rootId, committed: r.committed } };
    case 'inspect_part_parameters':
      if (!Array.isArray(r.parameters) || !r.parameters.every(object)) return row;
      return {
        revision,
        result: { parameters: r.parameters.map(({ name, value, unit }) => ({ name, value, unit })) },
      };
    case 'update_part_parameters':
      return { revision, result: { changed: r.changed, committed: r.committed } };
    case 'export_glb_file':
    case 'export_stl_file':
      return { result: { report: r.report, sidecarPath: r.sidecarPath } };
    case 'validate_glb_file':
      return { result: { valid: r.valid, numErrors: r.numErrors, numWarnings: r.numWarnings } };
    case 'measure_body':
      return { result: { volume: r.volume, area: r.area } };
    case 'validate_mechanism_envelope':
      return {
        result: {
          mechanismId: r.mechanismId,
          valid: r.valid,
          samples: r.samples,
          maximumResidual: r.maximumResidual,
        },
      };
    case 'preview_mechanism_pose':
      return {
        result: {
          ok: r.ok,
          controls: r.controls,
          residuals: r.residuals,
          clearanceDistances: r.clearanceDistances,
        },
      };
    default:
      return row;
  }
}

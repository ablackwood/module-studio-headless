import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

type Fields = Record<string, unknown>;
function pick(value: Fields, keys: string) {
  return Object.fromEntries(
    keys
      .split(' ')
      .filter((k) => value[k] !== undefined)
      .map((k) => [k, value[k]]),
  );
}

export function guidance(code: string) {
  switch (code) {
    case 'STALE_REVISION':
    case 'REVISION_CONFLICT':
      return 'Read studio_session_status and reconcile edits before retrying.';
    case 'UNKNOWN_TOOL':
    case 'INVALID_ARGUMENTS':
      return 'Use studio_discover to check the tool and its input schema.';
    case 'UNKNOWN_OBJECT':
    case 'UNKNOWN_ALIAS':
      return 'Check list_objects and studio_alias for current IDs.';
    case 'HOLE_OUTSIDE_PLATE':
      return 'Reduce the center offset or enlarge the plate, then dry-run the edit.';
    case 'CANCELLED':
      return 'Check the current revision and output files before retrying.';
    case 'STUDIO_FILE_TOOL_FAILED':
      return 'Check the absolute path, extension and overwrite settings.';
    case 'SESSION_FAILED':
      return 'Check the checkpoint path. Save to a new .studio-session file.';
    case 'STEP_FAILED':
      return 'Check earlier results and the failing step before continuing.';
    default:
      return 'Inspect the reported field and current state before retrying.';
  }
}

function diagnostic(reply: CallToolResult) {
  const first = reply.content[0];
  if (first?.type !== 'text') return reply;
  let d;
  try {
    d = JSON.parse(first.text);
  } catch {
    return reply;
  }
  if (!d?.code) return reply;
  const shortened = { ...d, error: String(d.error ?? d.code).slice(0, 420), hint: guidance(d.code) };
  if (Array.isArray(d.issues) && d.issues.length > 3) {
    shortened.issues = d.issues.slice(0, 3);
    shortened.issueCount = d.issues.length;
  }
  // Retain machine-readable details, repair tokens and paths. Never re-run a failed edit for details.
  return { ...reply, content: [{ ...first, text: JSON.stringify(shortened) }, ...reply.content.slice(1)] };
}

// Project known result shapes only. Never drop images, errors or unfamiliar results.
export function compactReply(name: string, reply: CallToolResult): CallToolResult {
  const first = reply.content[0];
  if (reply.isError) return diagnostic(reply);
  if (first?.type !== 'text') return reply;
  let data;
  try {
    data = JSON.parse(first.text);
  } catch {
    return reply;
  }
  const r = data?.result;
  if (!data?.ok || !r) return reply;
  // Khronos severity 2/3 is informational. Keep all warnings and errors.
  function summarize(owner: Fields, key: string) {
    const issues = owner[key];
    if (!Array.isArray(issues)) return;
    const kept = issues.filter((x) => !(x?.severity >= 2));
    if (kept.length !== issues.length) {
      owner[key] = kept;
      owner.infoCount = issues.length - kept.length;
    }
  }
  switch (name) {
    case 'list_objects':
      data.result = r.map((x: Fields) => pick(x, 'id name kind parentId'));
      break;
    case 'inspect_part_parameters':
      r.parameters = r.parameters.map((p: Fields) => pick(p, 'name editable value unit'));
      break;
    case 'measure_body':
      data.result = pick(r, 'method area volume bounds');
      break;
    case 'describe_mechanism':
      data.result = { definition: pick(r.definition, 'id name rootId controls') };
      break;
    case 'export_stl_file':
    case 'export_glb_file':
      if (r.khronos) summarize(r.khronos, 'messages');
      r.report = pick(r.report, 'triangles fileSize units warnings');
      break;
    case 'validate_glb_file':
      summarize(r, 'issues');
      data.result = pick(r, 'infoCount filePath valid byteLength numErrors numWarnings issues');
      break;
    case 'create_procedural_assembly':
      if (r.parts !== undefined) return reply;
      data.result = pick(r, 'rootId duration warnings');
      break;
    case 'create_mechanical_assembly':
      data.result = pick(r, 'rootId mechanismId actionName duration controlId warnings');
      break;
    case 'create_plate':
    case 'create_parametric_part':
      data.result = pick(r, 'objectId exportRootId committed warnings');
      break;
    case 'render_preview':
      data.result = pick(r, 'outputPath bytes view');
      break;
    default:
      return reply;
  }
  return { ...reply, content: [{ ...first, text: JSON.stringify(data) }, ...reply.content.slice(1)] };
}

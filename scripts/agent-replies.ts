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

// Project known result shapes only. Never drop images, errors or unfamiliar results.
export function compactReply(name: string, reply: CallToolResult): CallToolResult {
  const first = reply.content[0];
  if (first?.type !== 'text' || reply.isError) return reply;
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
    case 'create_mechanical_assembly':
      data.result = pick(r, 'rootId mechanismId actionName duration controlId warnings');
      break;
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

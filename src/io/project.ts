import { strFromU8, strToU8, Unzip, UnzipInflate, zipSync } from 'fflate';
import { validateProject } from '../model/document';
import type { Project } from '../model/types';
import { assertJsonBudget, packageDocument, PROJECT_LIMITS } from './projectBudgets';
import { validateNativeSolidSources } from '../solid/jobs';
import { validateCadSource } from '../cad/validation';
import { validateNativeCadSources } from '../cad/native';
export { PROJECT_LIMITS } from './projectBudgets';

/** Deliberately conservative desktop-browser import budgets, applied before inflation. */

type JsonRecord = Record<string, unknown>;
function record(value: unknown, label: string): asserts value is JsonRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} must be an object.`);
}
function string(value: unknown, label: string): asserts value is string {
  if (typeof value !== 'string' || !value.length || value.length > 10000) throw new Error(`${label} must be a nonempty string.`);
}
function number(value: unknown, label: string): asserts value is number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`${label} must be finite.`);
}
function tuple(value: unknown, size: number, label: string) {
  if (!Array.isArray(value) || value.length !== size) throw new Error(`${label} must contain ${size} numbers.`);
  value.forEach(v => number(v, label));
}
function origin(value: unknown, label: string) {
  record(value, label);
  tuple(value.position, 3, `${label}.position`);
  tuple(value.rotation, 4, `${label}.rotation`);
}
function transform(value: unknown, label: string) {
  origin(value, label);
  tuple((value as JsonRecord).scale, 3, `${label}.scale`);
}
function array(value: unknown, label: string): asserts value is unknown[] {
  if (!Array.isArray(value)) throw new Error(`${label} must be an array.`);
}

/** Apply each registered native migration without changing geometry or stable identities. */
export function migrateProjectDocument(document: unknown): JsonRecord {
  record(document, 'Project');
  const version = document.schemaVersion;
  if (!Number.isInteger(version)) throw new Error('Project schemaVersion must be an integer.');
  if ((version as number) > 15) throw new Error(`Project schema ${version} is newer than supported schema 15. Open it in a newer editor.`);
  if (version === 15) return document;
  const hasMorphTargets = document.geometrySourcesById && typeof document.geometrySourcesById === 'object' &&
    Object.values(document.geometrySourcesById).some(value => value && typeof value === 'object' && 'morphTargets' in value);
  if (hasMorphTargets) throw new Error('Blend shapes require project schema 15.');
  if (version === 14) return { ...document, schemaVersion: 15 };
  const hasBonesOrCharSkins = document.objectsById && typeof document.objectsById === 'object' &&
    Object.values(document.objectsById).some(value => value && typeof value === 'object' &&
      (('kind' in value && value.kind === 'bone') || 'bone' in value ||
        ('skin' in value && value.skin && typeof value.skin === 'object' && 'skeletonRootId' in value.skin)));
  const hasCharMeshFeatures = document.geometrySourcesById && typeof document.geometrySourcesById === 'object' &&
    Object.values(document.geometrySourcesById).some(value => value && typeof value === 'object' &&
      (('capacity' in value && value.capacity === 'character-v1') ||
        ('faces' in value && Array.isArray(value.faces) && value.faces.some((face: unknown) => face && typeof face === 'object' && 'tintRegion' in face))));
  if ('characterClipsById' in document || hasBonesOrCharSkins || hasCharMeshFeatures) {
    throw new Error('Character bones, clips and tint masks require project schema 14.');
  }
  if (version === 13) return migrateProjectDocument({ ...document, schemaVersion: 14 });
  const placed = document.objectsById && typeof document.objectsById === 'object' &&
    Object.values(document.objectsById).some(value => value && typeof value === 'object' && 'imagePlacement' in value);
  const alpha = document.materialsById && typeof document.materialsById === 'object' &&
    Object.values(document.materialsById).some(value => value && typeof value === 'object' && 'alphaMode' in value);
  if ('referenceCanvasesById' in document || placed || alpha) throw new Error('Placed canvases/image labels require project schema 13.');
  if (version === 12) return migrateProjectDocument({ ...document, schemaVersion: 13 });
  if ((version as number) < 8 && ('mechanismsById' in document || 'mechanisms' in document)) {
    throw new Error('Mechanism data requires project schema 8.');
  }
  if ((version as number) < 10 && document.geometrySourcesById && typeof document.geometrySourcesById === 'object' &&
      Object.values(document.geometrySourcesById).some(value => value && typeof value === 'object' && 'type' in value && value.type === 'cad')) {
    throw new Error('CAD data requires project schema 10.');
  }
  if ((version as number) < 12 && document.engineering !== undefined) throw new Error('Engineering parameters/bindings require project schema 12.');
  const constrained = (value: unknown) => !!value && typeof value === 'object' && 'constraints' in value;
  const constrainedFeature = (value: unknown) => !!value && typeof value === 'object' &&
    ('sketch' in value && constrained(value.sketch) || 'tool' in value && !!value.tool && typeof value.tool === 'object' &&
      'sketch' in value.tool && constrained(value.tool.sketch));
  const legacyConstraints = document.sketchesById && typeof document.sketchesById === 'object' &&
    Object.values(document.sketchesById).some(value => value && typeof value === 'object' && 'geometry' in value &&
      value.geometry && typeof value.geometry === 'object' && 'sketch' in value.geometry && constrained(value.geometry.sketch));
  const inlineConstraints = document.geometrySourcesById && typeof document.geometrySourcesById === 'object' &&
    Object.values(document.geometrySourcesById).some(value => value && typeof value === 'object' && 'history' in value && Array.isArray(value.history) &&
      value.history.some((row: unknown) => row && typeof row === 'object' && 'feature' in row && constrainedFeature(row.feature)));
  if (legacyConstraints || inlineConstraints) throw new Error('Persistent constraints require project schema 12; legacy geometry is not silently linked.');
  if (version === 11) return migrateProjectDocument({ ...document, schemaVersion: 12 });
  if ((version as number) < 11 && 'sketchesById' in document) {
    record(document.sketchesById, 'sketchesById');
    if (Object.keys(document.sketchesById).length) throw new Error('Persistent sketches require project schema 11.');
  }
  if (version === 10) return migrateProjectDocument({ ...document, schemaVersion: 11, sketchesById: {} });
  if (version === 9) return migrateProjectDocument({ ...document, schemaVersion: 10 });
  if ((version as number) < 9 && document.geometrySourcesById && typeof document.geometrySourcesById === 'object' &&
      Object.values(document.geometrySourcesById).some(value => value && typeof value === 'object' && 'type' in value && value.type === 'solidBoolean')) {
    throw new Error('General solid Boolean data requires project schema 9.');
  }
  if (version === 8) return migrateProjectDocument({ ...document, schemaVersion: 9 });
  if (version === 7) return migrateProjectDocument({ ...document, schemaVersion: 8, mechanismsById: {} });
  if (version === 6) {
    if (document.objectsById && typeof document.objectsById === 'object' &&
      Object.values(document.objectsById).some(value => value && typeof value === 'object' &&
        'joint' in value && value.joint && typeof value.joint === 'object' && 'animations' in value.joint)) {
      throw new Error('Named animations require project schema 7.');
    }
    return migrateProjectDocument({ ...document, schemaVersion: 7 });
  }
  if (version === 1) {
    if (document.objectsById && typeof document.objectsById === 'object' &&
      Object.values(document.objectsById).some(value => value && typeof value === 'object' &&
        ('joint' in value || ('kind' in value && value.kind === 'joint')))) {
      throw new Error('Joint data requires project schema 2.');
    }
    return migrateProjectDocument({ ...document, schemaVersion: 2 });
  }
  if (version === 2) {
    if (document.objectsById && typeof document.objectsById === 'object' &&
      Object.values(document.objectsById).some(value => value && typeof value === 'object' &&
        'joint' in value && value.joint && typeof value.joint === 'object' && 'keyframes' in value.joint)) {
      throw new Error('Joint keyframes require project schema 3.');
    }
    return migrateProjectDocument({ ...document, schemaVersion: 3 });
  }
  if (version === 3) {
    if (document.objectsById && typeof document.objectsById === 'object' &&
      Object.values(document.objectsById).some(value => value && typeof value === 'object' &&
        'joint' in value && value.joint && typeof value.joint === 'object' &&
        'keyframes' in value.joint && Array.isArray(value.joint.keyframes) &&
        value.joint.keyframes.some((key: unknown) => key && typeof key === 'object' && 'easing' in key))) {
      throw new Error('Joint keyframe easing requires project schema 4.');
    }
    return migrateProjectDocument({ ...document, schemaVersion: 4 });
  }
  if (version === 4) {
    if (document.objectsById && typeof document.objectsById === 'object' &&
      Object.values(document.objectsById).some(value => value && typeof value === 'object' &&
        'joint' in value && value.joint && typeof value.joint === 'object' && 'duration' in value.joint)) {
      throw new Error('Joint duration requires project schema 5.');
    }
    return migrateProjectDocument({ ...document, schemaVersion: 5 });
  }
  if (version === 5) {
    if (document.objectsById && typeof document.objectsById === 'object' &&
      Object.values(document.objectsById).some(value => value && typeof value === 'object' && 'skin' in value)) {
      throw new Error('Skin bindings require project schema 6.');
    }
    return migrateProjectDocument({ ...document, schemaVersion: 6 });
  }
  throw new Error(`No migration is registered for project schema ${version}; the original file was not changed.`);
}

/** Validate JSON shape before calling semantic validation, which expects typed data. */
function assertShape(doc: JsonRecord) {
  string(doc.id, 'Project ID');
  string(doc.name, 'Project name');
  array(doc.rootObjectIds, 'rootObjectIds');
  doc.rootObjectIds.forEach(id => string(id, 'Root ID'));
  for (const mapName of ['objectsById', 'geometrySourcesById', 'materialsById', 'assetsById', 'mechanismsById', 'sketchesById']) {
    record(doc[mapName], mapName);
    for (const [id, value] of Object.entries(doc[mapName])) {
      record(value, `${mapName}.${id}`);
      if (value.id !== id) throw new Error(`Map key ${id} does not match its entity ID.`);
    }
  }
  for (const value of Object.values(doc.objectsById as JsonRecord)) {
    const o = value as JsonRecord;
    if (typeof o.name !== 'string') throw new Error('Object name must be a string.');
    if (!['module', 'assembly', 'mesh', 'connector', 'joint', 'bone'].includes(o.kind as string)) throw new Error('Unknown object kind.');
    if (o.parentId !== null) string(o.parentId, 'Parent ID');
    array(o.childIds, 'childIds');
    o.childIds.forEach(id => string(id, 'Child ID'));
    transform(o.transform, 'Object transform');
    if (o.bone !== undefined) {
      record(o.bone, 'Bone settings');
      if (o.bone.pose !== undefined) transform(o.bone.pose, 'Bone pose');
      if (o.bone.attachment !== undefined && typeof o.bone.attachment !== 'boolean') throw new Error('Bone attachment must be boolean.');
    }
    if (o.kind === 'joint') {
      record(o.joint, 'Joint settings');
      tuple(o.joint.axis, 3, 'Joint axis');
      record(o.joint.limits, 'Joint limits');
      number(o.joint.limits.min, 'Joint minimum');
      number(o.joint.limits.max, 'Joint maximum');
      number(o.joint.restValue, 'Joint rest value');
      if (o.joint.duration !== undefined) number(o.joint.duration, 'Joint duration');
      if (o.joint.keyframes !== undefined) {
        array(o.joint.keyframes, 'Joint keyframes');
        for (const frame of o.joint.keyframes) {
          record(frame, 'Joint keyframe');
          number(frame.time, 'Joint keyframe time');
          number(frame.value, 'Joint keyframe value');
          if (frame.easing !== undefined && frame.easing !== 'easeInOut') throw new Error('Joint keyframe easing must be easeInOut.');
        }
      }
    }
    if (o.skin !== undefined) {
      record(o.skin, 'Skin binding');
      if (o.skin.skeletonRootId !== undefined) string(o.skin.skeletonRootId, 'Skin skeletonRootId');
      array(o.skin.jointIds, 'Skin joint IDs');
      o.skin.jointIds.forEach(id => string(id, 'Skin joint ID'));
      array(o.skin.inverseBindMatrices, 'Skin inverse bind matrices');
      o.skin.inverseBindMatrices.forEach(matrix => tuple(matrix, 16, 'Skin inverse bind matrix'));
      array(o.skin.vertices, 'Skin vertices');
      for (const vertex of o.skin.vertices) {
        record(vertex, 'Skin vertex');
        string(vertex.vertexId, 'Skin vertex ID');
        tuple(vertex.joints, 4, 'Skin joint indices');
        tuple(vertex.weights, 4, 'Skin weights');
      }
    }
    for (const key of ['visible', 'locked', 'exportIncluded']) if (typeof o[key] !== 'boolean') throw new Error(`${key} must be boolean.`);
    for (const key of ['sourceId', 'materialId']) if (o[key] !== undefined) string(o[key], key);
    if (o.module !== undefined) {
      record(o.module, 'Module metadata');
      string(o.module.moduleDefinitionId, 'moduleDefinitionId');
    }
    if (o.connector !== undefined) {
      record(o.connector, 'Connector metadata');
      string(o.connector.connectorId, 'connectorId');
      if (o.connector.connectionType !== undefined && !['electrical', 'coolant'].includes(o.connector.connectionType as string)) throw new Error('Unknown connector connection type.');
      if (typeof o.connector.designation !== 'string') throw new Error('Connector designation must be a string.');
      origin(o.connector.connectionOrigin, 'Connection origin');
      array(o.connector.connectionPoints, 'connectionPoints');
      for (const p of o.connector.connectionPoints) {
        record(p, 'Connection point');
        string(p.pointId, 'pointId');
        if (typeof p.cavityLabel !== 'string') throw new Error('Cavity label must be a string.');
        if (p.physicalObjectId !== undefined) string(p.physicalObjectId, 'physicalObjectId');
        origin(p, 'Connection point');
      }
    }
  }
  for (const value of Object.values(doc.geometrySourcesById as JsonRecord)) {
    const s = value as JsonRecord;
    if (s.type === 'primitive') {
      if (!['box', 'roundedBox', 'cylinder', 'cone', 'sphere', 'torus', 'plane', 'profile'].includes(s.primitive as string)) throw new Error('Unknown primitive.');
      tuple(s.dimensions, 3, 'Primitive dimensions');
      for (const key of ['radius', 'segments', 'cornerSegments']) if (s[key] !== undefined) number(s[key], key);
      if (s.profile !== undefined) {
        array(s.profile, 'Profile');
        s.profile.forEach(p => tuple(p, 2, 'Profile coordinate'));
      }
    } else if (s.type === 'editableMesh') {
      array(s.vertices, 'Vertices');
      array(s.faces, 'Faces');
      array(s.edges, 'Edges');
      for (const v of s.vertices) {
        record(v, 'Vertex'); string(v.id, 'Vertex ID'); tuple(v.position, 3, 'Vertex position');
      }
      for (const f of s.faces) {
        record(f, 'Face'); string(f.id, 'Face ID'); array(f.vertexIds, 'Face vertices');
        f.vertexIds.forEach(id => string(id, 'Face vertex ID'));
        if (f.materialId !== undefined) string(f.materialId, 'Face material');
        if (f.tintRegion !== undefined && !['skin', 'top', 'trousers', 'hi-vis', 'hair'].includes(f.tintRegion as string)) {
          throw new Error('Unknown face tintRegion.');
        }
        if (f.uvs !== undefined) { array(f.uvs, 'UVs'); f.uvs.forEach(uv => tuple(uv, 2, 'UV')); }
      }
      for (const e of s.edges) {
        record(e, 'Edge'); string(e.id, 'Edge ID'); array(e.vertexIds, 'Edge vertices');
        if (e.vertexIds.length !== 2) throw new Error('Edge vertices must contain exactly two vertex IDs.');
        e.vertexIds.forEach(id => string(id, 'Edge vertex ID'));
        if (typeof e.hard !== 'boolean') throw new Error('Edge hard must be boolean.');
      }
      if (s.morphTargets !== undefined) {
        array(s.morphTargets, 'Blend shapes');
        for (const target of s.morphTargets) {
          record(target, 'Blend shape'); string(target.name, 'Blend shape name'); array(target.offsets, 'Blend shape offsets');
          for (const offset of target.offsets) {
            record(offset, 'Blend shape offset'); string(offset.vertexId, 'Blend shape vertex ID'); tuple(offset.delta, 3, 'Blend shape delta');
          }
        }
      }
    } else if (s.type === 'cad') {
      validateCadSource(s);
    } else if (s.type === 'solidBoolean') {
      string(s.targetSourceId, 'Solid target');
      array(s.tools, 'Solid tools');
      for (const tool of s.tools) {
        record(tool, 'Solid tool'); string(tool.sourceId, 'Solid tool source'); tuple(tool.matrix, 16, 'Solid affine matrix');
      }
      record(s.evaluated, 'Solid evaluated mesh');
    } else if (s.type === 'boolean') {
      if (s.operation !== 'union' && s.operation !== 'subtract') throw new Error('Unknown boolean operation.');
      string(s.baseSourceId, 'Boolean base'); string(s.cutterSourceId, 'Boolean cutter');
      transform(s.cutterTransform, 'Cutter transform');
      if (s.cutMaterialId !== undefined) string(s.cutMaterialId, 'Cut material');
    } else throw new Error('Unknown geometry source type; expected primitive, editableMesh, or boolean.');
  }
  for (const value of Object.values(doc.materialsById as JsonRecord)) {
    const m = value as JsonRecord;
    string(m.name, 'Material name'); string(m.color, 'Material color');
    number(m.roughness, 'Roughness'); number(m.metalness, 'Metalness');
    tuple(m.textureRepeat, 2, 'Texture repeat'); tuple(m.textureOffset, 2, 'Texture offset');
    number(m.textureRotation, 'Texture rotation');
    if (typeof m.flatShading !== 'boolean') throw new Error('flatShading must be boolean.');
    if (m.normalFlipY !== undefined && typeof m.normalFlipY !== 'boolean') throw new Error('normalFlipY must be boolean.');
    for (const key of ['baseColorAssetId', 'normalAssetId']) if (m[key] !== undefined) string(m[key], key);
  }
  if (doc.characterClipsById !== undefined) {
    record(doc.characterClipsById, 'characterClipsById');
    for (const [id, value] of Object.entries(doc.characterClipsById)) {
      record(value, `characterClipsById.${id}`);
      if (value.id !== id) throw new Error(`Map key ${id} does not match its clip ID.`);
      string(value.name, 'Character clip name');
      string(value.skeletonRootId, 'Character clip skeletonRootId');
      number(value.duration, 'Character clip duration');
      if (typeof value.loop !== 'boolean') throw new Error('Character clip loop must be boolean.');
      number(value.strideMeters, 'Character clip strideMeters');
      record(value.tracks, 'Character clip tracks');
    }
  }
  if (doc.referenceImage !== undefined) {
    record(doc.referenceImage, 'Reference image');
    string(doc.referenceImage.assetId, 'Reference asset');
    number(doc.referenceImage.opacity, 'Reference opacity');
    number(doc.referenceImage.scale, 'Reference scale');
  }
}

function safeJson(bytes: Uint8Array): JsonRecord {
  let parsed: unknown;
  try { parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch { throw new Error('project.json is not valid UTF-8 JSON.'); }
  assertJsonBudget(parsed);
  const migrated = migrateProjectDocument(parsed);
  assertJsonBudget(migrated);
  return migrated;
}

interface Entry { name: string; size: number; compressed: number; crc: number; method: number }
function safePath(name: string) {
  if (!name || name.length > 512 || name.includes('\\') || name.startsWith('/') || name.includes(':') ||
    /[\u0000-\u001f]/.test(name) || name.split('/').some(p => !p || p === '..' || p === '.')) {
    throw new Error(`Unsafe ZIP entry path: ${name}.`);
  }
}

function inspectZip(bytes: Uint8Array): Map<string, Entry> {
  if (bytes.byteLength < 22 || bytes.byteLength > PROJECT_LIMITS.archiveBytes) throw new Error('Project archive is empty, truncated, or exceeds 64 MiB.');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22;
  for (; end >= Math.max(0, bytes.length - 65557); end--) {
    if (view.getUint32(end, true) === 0x06054b50 && end + 22 + view.getUint16(end + 20, true) === bytes.length) break;
  }
  if (end < Math.max(0, bytes.length - 65557)) throw new Error('ZIP end directory is missing.');
  if (view.getUint16(end + 4, true) || view.getUint16(end + 6, true)) throw new Error('Multipart ZIP archives are unsupported.');
  const count = view.getUint16(end + 10, true);
  const directorySize = view.getUint32(end + 12, true);
  let offset = view.getUint32(end + 16, true);
  const directoryStart = offset;
  if (count !== view.getUint16(end + 8, true) || count > PROJECT_LIMITS.entries || count === 0 ||
      offset + directorySize !== end) throw new Error('ZIP directory is invalid or exceeds entry limits (256).');
  const entries = new Map<string, Entry>();
  const ranges: [number, number][] = [];
  let total = 0;
  for (let i = 0; i < count; i++) {
    if (offset + 46 > end || view.getUint32(offset, true) !== 0x02014b50) throw new Error('Invalid ZIP central directory.');
    const flags = view.getUint16(offset + 8, true);
    const method = view.getUint16(offset + 10, true);
    const crc = view.getUint32(offset + 16, true);
    const compressed = view.getUint32(offset + 20, true);
    const size = view.getUint32(offset + 24, true);
    const nameSize = view.getUint16(offset + 28, true);
    const extraSize = view.getUint16(offset + 30, true);
    const commentSize = view.getUint16(offset + 32, true);
    const local = view.getUint32(offset + 42, true);
    if (flags & 1 || ![0, 8].includes(method)) throw new Error('Encrypted ZIPs and unsupported compression methods cannot be opened.');
    if (offset + 46 + nameSize + extraSize + commentSize > end) throw new Error('Truncated ZIP directory entry.');
    const name = strFromU8(bytes.subarray(offset + 46, offset + 46 + nameSize));
    safePath(name);
    if (entries.has(name)) throw new Error(`Duplicate ZIP entry: ${name}.`);
    const limit = name === 'project.json' ? PROJECT_LIMITS.jsonBytes : PROJECT_LIMITS.entryBytes;
    if (size > limit || compressed > bytes.length || size / Math.max(1, compressed) > PROJECT_LIMITS.compressionRatio ||
      (total += size) > PROJECT_LIMITS.totalBytes) throw new Error(`ZIP expansion limit exceeded by ${name}.`);
    if (local + 30 > directoryStart || view.getUint32(local, true) !== 0x04034b50) throw new Error('Invalid ZIP local entry.');
    const localNameSize = view.getUint16(local + 26, true);
    const dataStart = local + 30 + localNameSize + view.getUint16(local + 28, true);
    if (dataStart + compressed > directoryStart || view.getUint16(local + 8, true) !== method ||
      view.getUint16(local + 6, true) !== flags ||
      strFromU8(bytes.subarray(local + 30, local + 30 + localNameSize)) !== name) throw new Error('ZIP local and central entries disagree.');
    if (!(flags & 8) && (view.getUint32(local + 18, true) !== compressed || view.getUint32(local + 22, true) !== size ||
      view.getUint32(local + 14, true) !== crc)) throw new Error('ZIP sizes/checksum disagree.');
    ranges.push([local, dataStart + compressed]);
    entries.set(name, { name, size, compressed, crc, method });
    offset += 46 + nameSize + extraSize + commentSize;
  }
  ranges.sort((a, b) => a[0] - b[0]);
  if (offset !== end || ranges[0][0] !== 0 || ranges.some((r, i) => i > 0 && r[0] < ranges[i - 1][1])) throw new Error('ZIP entries overlap or contain an unsupported prefix.');
  if (!entries.has('project.json')) throw new Error('Archive is missing project.json.');
  return entries;
}

const crcTable = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(data: Uint8Array) {
  let crc = 0xffffffff;
  for (const byte of data) crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function boundedUnzip(bytes: Uint8Array) {
  const entries = inspectZip(bytes);
  const files = new Map<string, Uint8Array>();
  let total = 0;
  const seen = new Set<string>();
  const unzip = new Unzip(file => {
    const expected = entries.get(file.name);
    if (!expected || seen.has(file.name)) throw new Error('ZIP contains undeclared or duplicate local entries.');
    seen.add(file.name);
    const chunks: Uint8Array[] = [];
    let size = 0;
    file.ondata = (error, chunk, final) => {
      if (error) throw new Error(`Cannot decompress ${file.name}: ${error.message}`);
      size += chunk.length; total += chunk.length;
      if (size > expected.size || total > PROJECT_LIMITS.totalBytes) {
        file.terminate();
        throw new Error(`ZIP actual expansion exceeds declared limits: ${file.name}.`);
      }
      chunks.push(chunk);
      if (final) {
        if (size !== expected.size) throw new Error(`Truncated ZIP content: ${file.name}.`);
        const data = new Uint8Array(size);
        let at = 0;
        for (const part of chunks) { data.set(part, at); at += part.length; }
        if (crc32(data) !== expected.crc) throw new Error(`ZIP checksum failed: ${file.name}.`);
        files.set(file.name, data);
      }
    };
    file.start();
  });
  unzip.register(UnzipInflate);
  // Small input chunks also bound transient inflater allocation for dishonest headers.
  for (let offset = 0; offset < bytes.length; offset += 4096) unzip.push(bytes.subarray(offset, offset + 4096), offset + 4096 >= bytes.length);
  if (files.size !== entries.size) throw new Error('ZIP contains incomplete entries.');
  return files;
}

function checkAssets(project: Project) {
  for (const asset of Object.values(project.assetsById)) {
    string(asset.filename, 'Asset filename');
    if (!['image/png', 'image/jpeg'].includes(asset.mimeType)) throw new Error(`Unsupported image type for ${asset.id}.`);
    if (!(asset.data instanceof Uint8Array) || !asset.data.byteLength || asset.data.byteLength > PROJECT_LIMITS.entryBytes) throw new Error(`Asset ${asset.id} has missing or oversized original bytes.`);
    if (![asset.width, asset.height].every(n => Number.isInteger(n) && n > 0 && n <= PROJECT_LIMITS.imageDimension)) throw new Error(`Asset ${asset.id} dimensions must be 1–8192 pixels.`);
  }
  for (const material of Object.values(project.materialsById)) {
    for (const id of [material.baseColorAssetId, material.normalAssetId]) {
      if (id && !project.assetsById[id]) throw new Error(`Missing asset ${id} used by material ${material.name}.`);
    }
  }
  if (project.referenceImage && !project.assetsById[project.referenceImage.assetId]) throw new Error(`Missing reference image asset ${project.referenceImage.assetId}.`);
}

function checkProject(project: Project) {
  checkAssets(project);
  const issues = validateProject(project);
  if (issues.length) throw new Error(`Invalid project: ${issues.map(issue => issue.message).join('; ')}`);
}

export async function encodeProject(project: Project): Promise<Uint8Array> {
  if (project.schemaVersion !== 15) throw new Error('Only project schema 15 can be saved.');
  checkProject(project);
  const files: Record<string, Uint8Array> = Object.create(null);
  const packed = packageDocument(project);
  for (const asset of packed.assets) files[asset.path] = asset.data;
  files['project.json'] = strToU8(JSON.stringify(packed.document));
  if (files['project.json'].length > PROJECT_LIMITS.jsonBytes || Object.keys(files).length > PROJECT_LIMITS.entries ||
      Object.values(files).reduce((n, file) => n + file.length, 0) > PROJECT_LIMITS.totalBytes) throw new Error('Project exceeds native package limits.');
  // PNG/JPEG bytes are already compressed; STORE avoids unexpectedly rejecting our own highly compressible data.
  const bytes = zipSync(files, { level: 0 });
  if (bytes.length > PROJECT_LIMITS.archiveBytes) throw new Error('Project package exceeds 64 MiB; reduce image sizes.');
  return bytes;
}

export async function decodeProject(bytes: Uint8Array): Promise<Project> {
  const files = boundedUnzip(bytes);
  const doc = safeJson(files.get('project.json')!);
  assertShape(doc);
  const assets: JsonRecord = Object.create(null);
  const usedPaths = new Set<string>();
  for (const [id, value] of Object.entries(doc.assetsById as JsonRecord)) {
    const metadata = value as JsonRecord;
    string(metadata.path, `Asset ${id} path`);
    safePath(metadata.path);
    if (!metadata.path.startsWith('assets/') || usedPaths.has(metadata.path)) throw new Error(`Invalid or shared asset package path: ${metadata.path}.`);
    usedPaths.add(metadata.path);
    const data = files.get(metadata.path);
    if (!data) throw new Error(`Missing asset bytes for ${id}: ${metadata.path}.`);
    const { path: _path, ...rest } = metadata;
    assets[id] = { ...rest, data };
  }
  doc.assetsById = assets;
  const project = doc as unknown as Project;
  await validateNativeSolidSources(project.geometrySourcesById);
  await validateNativeCadSources(project.geometrySourcesById);
  checkProject(project);
  return project;
}

import type { EditableMeshSource, GeometrySource, SceneObject, ValidationIssue } from './types';
import { validateMorphTargets } from './morphTargetData';
import { validateEditableMesh } from '../topology';
import { evaluateBooleanSource } from '../solid';
import { normalizePointGrid, validateHousing } from './connectorHousing';
import { jointIssues } from './joints';
import { skinIssues } from './skinning';
import { characterClipIssues } from './characterClips';
import { mechanismIssues } from './mechanisms';
import type { Project } from './types';
import type { ConnectorHousing, PointGridOptions } from './types';
import { validateSolidSource } from '../solid/source';
import { validateCadSource } from '../cad/validation';
import type { SolidBooleanSource } from './types';
import { assertSketchBindings, validateSketchDefinition } from './sketchGeometry';
import { sourceGraphIds } from './source-usage';
import { validateEngineeringProject } from './engineering';
import { engineeringInput } from '../engineering/schema';
import { validatePlacedImages } from './placedImages';
import { imageLabelInput } from './placedImagesSchema';

type RecordValue = Record<string, unknown>;
const record = (value: unknown): value is RecordValue => !!value && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Uint8Array);
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const text = (value: unknown): value is string => typeof value === 'string';
const nonempty = (value: unknown): value is string => text(value) && value.trim().length > 0;
const member = (value: unknown, allowed: string[]): boolean => text(value) && allowed.includes(value);
const tuple = (value: unknown, count: number): value is number[] => Array.isArray(value) && value.length === count && value.every(finite);
const own = (map: RecordValue, id: unknown): boolean => text(id) && Object.prototype.hasOwnProperty.call(map, id);

/** Never trusts TypeScript annotations: decoded packages are untrusted runtime input. */
export function validateProject(input: unknown, forExport = false): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const issue = (code: string, message: string, objectId?: string) => { issues.push({ code, message, ...(objectId ? { objectId } : {}) }); };
  if (!record(input)) return [{ code: 'PROJECT', message: 'Project must be an object.' }];
  if (input.schemaVersion !== 15) issue('SCHEMA_VERSION', 'Unsupported schema version. Only schemaVersion 15 is supported; older packages must be migrated when opened.');
  if (!nonempty(input.id) || !nonempty(input.name)) issue('PROJECT', 'Project ID and name must be non-empty strings.');
  const maps: Record<string, RecordValue> = {};
  for (const name of ['objectsById', 'geometrySourcesById', 'materialsById', 'assetsById', 'mechanismsById', 'sketchesById']) {
    if (!record(input[name])) { issue('MAP', `${name} must be an object map.`); maps[name] = {}; }
    else maps[name] = input[name] as RecordValue;
    for (const [id, value] of Object.entries(maps[name])) {
      if (!nonempty(id) || ['__proto__', 'prototype', 'constructor'].includes(id) || !record(value) || value.id !== id) issue('MAP_ID', `${name}: every entry needs a safe matching ID (${id}).`);
    }
  }
  const objects = maps.objectsById, sources = maps.geometrySourcesById, materials = maps.materialsById, assets = maps.assetsById;
  try { validatePlacedImages({ objectsById: objects, assetsById: assets } as Pick<Project, 'objectsById' | 'assetsById'>, input.referenceCanvasesById); }
  catch (error) { issue('REFERENCE_CANVAS', error instanceof Error ? error.message : String(error)); }
  if (Object.keys(maps.sketchesById).length > 256) issue('SKETCH', 'Project supports at most 256 completed sketches.');
  const sketchProject = { objectsById: objects, geometrySourcesById: sources, sketchesById: maps.sketchesById } as Pick<Project, 'objectsById' | 'geometrySourcesById' | 'sketchesById'>;
  for (const value of Object.values(maps.sketchesById)) {
    try { validateSketchDefinition(value, sketchProject); }
    catch (error) { issue('SKETCH', String(error)); }
  }
  const checkedSketchSources = new Set<string>();
  try {
    validateEngineeringProject({ ...sketchProject, ...(input.engineering !== undefined ? { engineering: engineeringInput.parse(input.engineering) } : {}) });
  } catch (error) { issue('ENGINEERING', error instanceof Error ? error.message : String(error)); }
  for (const value of Object.values(objects)) if (record(value) && nonempty(value.sourceId)) {
    try {
      for (const id of sourceGraphIds(sketchProject, value.sourceId)) {
        if (checkedSketchSources.has(id)) continue;
        checkedSketchSources.add(id);
        const source = sketchProject.geometrySourcesById[id];
        if (source.type === 'cad') {
          validateCadSource(source);
          for (const row of source.history) assertSketchBindings(sketchProject, row.feature);
        }
      }
    } catch (error) { issue('SKETCH_DEPENDENCY', String(error), text(value.id) ? value.id : undefined); }
  }
  if (input.modelingJobs !== undefined) {
    if (!record(input.modelingJobs) || Object.keys(input.modelingJobs).length > 20) issue('MODELING_JOBS', 'Native job links must be a bounded map (max20).');
    else for (const [jobId, link] of Object.entries(input.modelingJobs)) {
      if (!/^[A-Za-z0-9_-]{1,80}$/.test(jobId) || ['__proto__', 'constructor', 'prototype'].includes(jobId) ||
          !record(link) || !nonempty(link.planHash) || !nonempty(link.rootId) || !nonempty(link.fingerprint) ||
          !record(link.receipts) || Object.keys(link.receipts).length > 2048) {
        issue('MODELING_JOBS', `Invalid native job link ${jobId}.`); continue;
      }
      for (const [key, receipt] of Object.entries(link.receipts)) {
        if (key.length > 200 || ['__proto__', 'constructor', 'prototype'].includes(key) ||
            !record(receipt) || !nonempty(receipt.objectId) || (receipt.sourceId !== undefined && !nonempty(receipt.sourceId)))
          issue('MODELING_JOBS', `Invalid operation receipt ${jobId}/${key}.`);
      }
    }
  }
  const ids = (value: unknown): value is string[] => Array.isArray(value) && value.every(nonempty) && new Set(value).size === value.length;
  const roots = ids(input.rootObjectIds) ? input.rootObjectIds : [];
  if (!ids(input.rootObjectIds)) issue('ROOTS', 'Root IDs must be a list of unique IDs.');
  function origin(value: unknown, label: string, id?: string): void {
    if (!record(value) || !tuple(value.position, 3) || !tuple(value.rotation, 4)) { issue('TRANSFORM', `${label} requires finite position and quaternion values.`, id); return; }
    const norm = Math.hypot(...value.rotation);
    if (Math.abs(norm - 1) > 1e-6) issue('QUATERNION', `${label} quaternion must be normalized.`, id);
  }
  function transform(value: unknown, label: string, semantic: boolean, id?: string): void {
    origin(value, label, id);
    if (!record(value) || !tuple(value.scale, 3) || value.scale.some(x => x <= 0)) { issue('SCALE', `${label} scale must have three positive finite values.`, id); return; }
    const [x, y, z] = value.scale;
    if (semantic && (Math.abs(x - y) > x * 1e-8 || Math.abs(x - z) > x * 1e-8)) issue('SEMANTIC_SCALE', `${label}: module, assembly, connector and joint scale must be uniform.`, id);
  }
  function optionalStrings(value: RecordValue, keys: string[], label: string, id?: string): void {
    for (const key of keys) if (value[key] !== undefined && !text(value[key])) issue('STRING', `${label}.${key} must be a string.`, id);
  }
  function reference(map: RecordValue, value: unknown, label: string, id?: string): void {
    if (!own(map, value)) issue('DANGLING_REFERENCE', `${label} references a missing ID: ${text(value) ? value : '<invalid ID type>'}.`, id);
  }
  const semanticIds = new Set<string>();
  function semanticId(value: unknown, label: string, id: string): void {
    if (!nonempty(value)) issue('SEMANTIC_ID', `${label} must be a non-empty ID.`, id);
    else if (semanticIds.has(value)) issue('SEMANTIC_ID', `${label} duplicates an existing semantic ID.`, id);
    else semanticIds.add(value);
  }
  for (const root of roots) {
    reference(objects, root, 'Root');
    if (record(objects[root]) && objects[root].parentId !== null) issue('HIERARCHY', 'Root objects must have parentId null.', root);
  }
  for (const [id, value] of Object.entries(objects)) {
    if (!record(value)) continue;
    if (!member(value.kind, ['module', 'assembly', 'mesh', 'connector', 'joint', 'bone'])) issue('OBJECT_KIND', 'Unsupported object kind.', id);
    if (!text(value.name)) issue('OBJECT_NAME', 'Object name must be a string.', id);
    for (const flag of ['visible', 'locked', 'exportIncluded']) if (typeof value[flag] !== 'boolean') issue('OBJECT_FLAG', `${flag} must be boolean.`, id);
    transform(value.transform, 'Object transform', value.kind !== 'mesh', id);
    if (!ids(value.childIds)) issue('HIERARCHY', 'Child IDs must be a unique string list.', id);
    else for (const child of value.childIds) {
      reference(objects, child, 'Child', id);
      if (record(objects[child]) && objects[child].parentId !== id) issue('HIERARCHY', 'Child and parent links disagree.', id);
    }
    if (value.kind === 'mesh' && Array.isArray(value.childIds) && value.childIds.length > 0) issue('MESH_CHILDREN', 'Mesh nodes are leaf geometry and cannot parent children. Use a semantic module, assembly or connector parent.', id);
    if (value.parentId === null) {
      if (!roots.includes(id)) issue('HIERARCHY', 'Parentless object is missing from roots.', id);
    } else {
      reference(objects, value.parentId, 'Parent', id);
      const parent = text(value.parentId) ? objects[value.parentId] : undefined;
      if (record(parent) && (!Array.isArray(parent.childIds) || !parent.childIds.includes(id))) issue('HIERARCHY', 'Parent does not list this child.', id);
    }
    if (value.sourceId !== undefined) {
      reference(sources, value.sourceId, 'Geometry source', id);
      if (value.kind !== 'mesh') issue('SEMANTIC_GEOMETRY', 'Geometry belongs on mesh children, not semantic parent nodes.', id);
    } else if (value.kind === 'mesh') issue('SOURCE_REQUIRED', 'Mesh objects require a geometry source.', id);
    if (value.materialId !== undefined) reference(materials, value.materialId, 'Material', id);
    if (value.kind === 'joint' || value.joint !== undefined) {
      if (value.kind !== 'joint') issue('JOINT', 'Joint settings belong only to joint nodes.', id);
      else for (const message of jointIssues(value.joint)) issue('JOINT', message, id);
    }
    if (value.kind === 'bone' || value.bone !== undefined) {
      if (value.kind !== 'bone') issue('BONE', 'Bone settings belong only to bone nodes.', id);
      else {
        if (!nonempty(value.name)) issue('BONE_NAME', 'Bone names must be non-empty.', id);
        const parentObj = text(value.parentId) && own(objects, value.parentId) ? objects[value.parentId] : undefined;
        if (value.parentId === null || (record(parentObj) && !member(parentObj.kind, ['module', 'assembly', 'bone']))) {
          issue('BONE_PARENT', 'Bones must be parented under a module, assembly, or parent bone.', id);
        }
        if (value.bone !== undefined) {
          if (!record(value.bone)) issue('BONE', 'Bone settings must be an object.', id);
          else {
            if (value.bone.pose !== undefined) transform(value.bone.pose, 'Bone pose', true, id);
            if (value.bone.attachment !== undefined && typeof value.bone.attachment !== 'boolean') {
              issue('BONE', 'Bone attachment must be boolean.', id);
            }
          }
        }
      }
    }
    if (value.pointGrid !== undefined) {
      try {
        if (value.kind !== 'connector' || !record(value.pointGrid)) throw new Error('Grid settings belong to connector objects.');
        if (record(value.connector) && value.connector.connectionType === 'coolant') throw new Error('Coolant ports cannot have electrical point grids.');
        const normalized = normalizePointGrid(value.pointGrid as unknown as PointGridOptions);
        if (normalized.columns !== value.pointGrid.columns) throw new Error('Grid columns must equal ceil(pinCount / rows).');
      } catch (error) { issue('POINT_GRID', String(error), id); }
    }
    if (value.connectorHousing !== undefined) {
      try {
        const parent = text(value.parentId) ? objects[value.parentId] : undefined;
        if (value.kind !== 'mesh' || !record(value.connectorHousing) ||
            !record(parent) || parent.kind !== 'connector' ||
            (record(parent.connector) && parent.connector.connectionType === 'coolant')) throw new Error('Managed housing must be a direct electrical connector mesh child.');
        validateHousing(value.connectorHousing as unknown as ConnectorHousing);
        if (!nonempty(value.connectorHousing.shapeSignature) || value.connectorHousing.shapeSignature.length > 100000) throw new Error('Housing requires a bounded shape signature.');
      } catch (error) { issue('CONNECTOR_HOUSING', String(error), id); }
    }
    if (value.kind === 'module' && !record(value.module)) issue('MODULE_METADATA', 'Module nodes require module metadata.', id);
    if (forExport && value.kind === 'assembly' && value.parentId === null && !record(value.module)) issue('MODULE_METADATA', 'Exported root assemblies require a moduleDefinitionId.', id);
    if (value.module !== undefined) {
      if (!record(value.module) || !member(value.kind, ['module', 'assembly'])) issue('MODULE_METADATA', 'Module metadata must belong to a module or assembly.', id);
      else {
        semanticId(value.module.moduleDefinitionId, 'moduleDefinitionId', id);
        optionalStrings(value.module, ['manufacturer', 'partNumber', 'description'], 'module', id);
      }
    }
    if (value.kind === 'connector' && !record(value.connector)) issue('CONNECTOR_METADATA', 'Connector nodes require connector metadata.', id);
    if (value.connector !== undefined) {
      if (!record(value.connector) || value.kind !== 'connector') { issue('CONNECTOR_METADATA', 'Connector metadata must belong to a connector node.', id); continue; }
      const connector = value.connector;
      if (connector.connectionType !== undefined && !member(connector.connectionType, ['electrical', 'coolant'])) issue('CONNECTION_TYPE', 'Connection type must be electrical or coolant.', id);
      semanticId(connector.connectorId, 'connectorId', id);
      if (!text(connector.designation) || (forExport && !nonempty(connector.designation))) issue('DESIGNATION', 'Export requires a non-empty connector designation.', id);
      optionalStrings(connector, ['partNumber'], 'connector', id);
      if (connector.cavityCount !== undefined && (!Number.isSafeInteger(connector.cavityCount) || (connector.cavityCount as number) < 0)) issue('CAVITY_COUNT', 'Cavity count must be a non-negative integer.', id);
      origin(connector.connectionOrigin, 'Connection origin', id);
      if (!Array.isArray(connector.connectionPoints)) { issue('POINTS', 'Connection points must be a list.', id); continue; }
      if (connector.connectionType === 'coolant' && (connector.connectionPoints.length || (connector.cavityCount !== undefined && connector.cavityCount !== 0))) issue('COOLANT_POINTS', 'Coolant ports have one origin and no electrical cavities.', id);
      if (finite(connector.cavityCount) && connector.connectionPoints.length > connector.cavityCount) issue('CAVITY_COUNT', 'Logical point count exceeds cavity count.', id);
      const labels = new Set<string>();
      for (const point of connector.connectionPoints) {
        if (!record(point)) { issue('POINT', 'Connection point must be an object.', id); continue; }
        semanticId(point.pointId, 'pointId', id);
        origin(point, 'Connection point', id);
        if (!text(point.cavityLabel)) issue('CAVITY_LABEL', 'Cavity label must be a string.', id);
        else if (point.cavityLabel.trim()) {
          const label = point.cavityLabel.trim();
          if (forExport && labels.has(label)) issue('DUPLICATE_CAVITY_LABEL', `Duplicate cavity label "${label}".`, id);
          labels.add(label);
        }
        if (point.physicalObjectId !== undefined) {
          reference(objects, point.physicalObjectId, 'Physical pin object', id);
          const physical = text(point.physicalObjectId) ? objects[point.physicalObjectId] : undefined;
          if (record(physical) && physical.kind !== 'mesh') issue('PHYSICAL_REFERENCE', 'Physical point references must identify mesh objects.', id);
        }
      }
    }
  }
  function cycles(map: RecordValue, edges: (value: RecordValue) => string[], code: string): void {
    const completed = new Set<string>();
    for (const start of Object.keys(map)) {
      if (completed.has(start)) continue;
      const active = new Set<string>(), stack: [string, boolean][] = [[start, false]];
      while (stack.length) {
        const [id, leaving] = stack.pop()!;
        if (leaving) { active.delete(id); completed.add(id); continue; }
        if (active.has(id)) { issue(code, `Cycle detected at "${id}".`, code === 'HIERARCHY_CYCLE' ? id : undefined); continue; }
        if (completed.has(id) || !own(map, id) || !record(map[id])) continue;
        active.add(id);
        stack.push([id, true]);
        for (const next of edges(map[id])) stack.push([next, false]);
      }
    }
  }
  cycles(objects, value => text(value.parentId) ? [value.parentId] : [], 'HIERARCHY_CYCLE');
  for (const [id, value] of Object.entries(objects)) {
    if (!record(value) || value.kind !== 'bone') continue;
    const parentObj = text(value.parentId) && own(objects, value.parentId) ? objects[value.parentId] : undefined;
    if (record(parentObj) && parentObj.kind === 'bone') continue;
    const names = new Set<string>(), visited = new Set<string>(), stack = [id];
    while (stack.length) {
      const currentId = stack.pop()!;
      if (visited.has(currentId) || !own(objects, currentId)) continue;
      visited.add(currentId);
      const current = objects[currentId];
      if (!record(current) || current.kind !== 'bone') continue;
      const trimmed = text(current.name) ? current.name.trim() : '';
      if (trimmed) {
        if (names.has(trimmed)) issue('BONE_NAME', `Bone name "${trimmed}" must be unique within its skeleton.`, currentId);
        names.add(trimmed);
      }
      if (Array.isArray(current.childIds)) {
        for (let i = current.childIds.length - 1; i >= 0; i--) {
          if (text(current.childIds[i])) stack.push(current.childIds[i]);
        }
      }
    }
  }
  if (input.characterClipsById !== undefined) {
    if (!record(input.characterClipsById)) issue('CHARACTER_CLIP', 'characterClipsById must be an object map.');
    else {
      for (const [clipId, clip] of Object.entries(input.characterClipsById)) {
        if (!nonempty(clipId) || ['__proto__', 'prototype', 'constructor'].includes(clipId) || !record(clip) || clip.id !== clipId) {
          issue('MAP_ID', `characterClipsById: every entry needs a safe matching ID (${clipId}).`);
        }
      }
      for (const message of characterClipIssues(objects, input.characterClipsById)) {
        issue('CHARACTER_CLIP', message);
      }
    }
  }
  for (const [id, value] of Object.entries(objects)) {
    if (!record(value) || value.skin === undefined) continue;
    const ancestorIds: string[] = [], visited = new Set<string>();
    let parent = value.parentId;
    while (text(parent) && own(objects, parent) && record(objects[parent]) && !visited.has(parent)) {
      visited.add(parent);
      const ancestor = objects[parent] as RecordValue;
      if (ancestor.kind === 'joint') ancestorIds.unshift(parent);
      parent = ancestor.parentId;
    }
    const source = text(value.sourceId) && own(sources, value.sourceId) ? sources[value.sourceId] : undefined;
    for (const message of skinIssues(value.skin, value as unknown as SceneObject, source, ancestorIds, objects)) issue('SKIN', message, id);
  }
  const designations = new Map<string, Set<string>>();
  for (const [id, value] of Object.entries(objects)) {
    if (!record(value) || !record(value.connector) || !text(value.connector.designation) || !forExport) continue;
    let scope = id, cursor: unknown = value.parentId;
    const seen = new Set<string>();
    while (text(cursor) && record(objects[cursor]) && !seen.has(cursor)) {
      const ancestor = objects[cursor] as RecordValue;
      seen.add(cursor); scope = cursor;
      if (record(ancestor.module)) break;
      cursor = ancestor.parentId;
    }
    const set = designations.get(scope) ?? new Set<string>(), designation = value.connector.designation.trim();
    if (set.has(designation)) issue('DUPLICATE_DESIGNATION', `Duplicate connector designation "${designation}" within module.`, id);
    set.add(designation); designations.set(scope, set);
  }
  for (const [id, value] of Object.entries(sources)) {
    if (!record(value)) continue;
    if (value.type === 'primitive') {
      if (!member(value.primitive, ['box', 'roundedBox', 'cylinder', 'cone', 'sphere', 'torus', 'plane', 'profile'])) issue('PRIMITIVE', `Source ${id} uses an unsupported primitive.`);
      if (!tuple(value.dimensions, 3) || value.dimensions.some(x => x < 1e-6 || x > 1e6)) issue('DIMENSIONS', `Source ${id} dimensions must be finite positive meters from 0.000001 to 1,000,000.`);
      if (value.primitive === 'torus' && tuple(value.dimensions, 3) && value.dimensions[0] <= 2 * value.dimensions[2]) issue('DIMENSIONS', `Source ${id} torus outer diameter must exceed twice its tube diameter.`);
      if (value.radius !== undefined && (!finite(value.radius) || value.radius < 0)) issue('RADIUS', `Source ${id} radius must be finite and non-negative.`);
      if (value.primitive === 'roundedBox' && finite(value.radius) && tuple(value.dimensions, 3) && value.radius > Math.min(...value.dimensions) / 2) issue('RADIUS', `Source ${id} corner radius exceeds half the smallest dimension.`);
      for (const [key, min, max] of [['segments', 3, 64], ['cornerSegments', 1, 4]] as const) {
        if (value[key] !== undefined && (!Number.isInteger(value[key]) || (value[key] as number) < min || (value[key] as number) > max)) issue('SEGMENTS', `${id}.${key} must be an integer from ${min} to ${max}.`);
      }
      if (value.primitive === 'profile') {
        if (!Array.isArray(value.profile) || value.profile.length < 3 || value.profile.length > 256 || !value.profile.every(point => tuple(point, 2))) issue('PROFILE', `Source ${id} needs 3–256 finite profile points.`);
        else {
          const raw = value.profile as number[][];
          const minX = Math.min(...raw.map(point => point[0])), maxX = Math.max(...raw.map(point => point[0]));
          const minY = Math.min(...raw.map(point => point[1])), maxY = Math.max(...raw.map(point => point[1]));
          const width = maxX - minX, height = maxY - minY;
          if (!(width > 0) || !(height > 0) || !Number.isFinite(width + height)) {
            issue('PROFILE', `Source ${id} profile needs positive finite width and height.`);
            continue;
          }
          const points = raw.map(([x, y]) => [(x - minX) / width, (y - minY) / height]);
          const epsilon = 1e-10;
          const area = points.reduce((sum, p, i) => { const q = points[(i + 1) % points.length]; return sum + p[0] * q[1] - q[0] * p[1]; }, 0);
          if (Math.abs(area) < epsilon) issue('PROFILE', `Source ${id} profile has zero area.`);
          const cross = (a: number[], b: number[], c: number[]) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
          const onSegment = (a: number[], b: number[], p: number[]) => Math.abs(cross(a, b, p)) <= epsilon &&
            p[0] >= Math.min(a[0], b[0]) - epsilon && p[0] <= Math.max(a[0], b[0]) + epsilon &&
            p[1] >= Math.min(a[1], b[1]) - epsilon && p[1] <= Math.max(a[1], b[1]) + epsilon;
          for (let i = 0; i < points.length; i++) {
            const a = points[i], b = points[(i + 1) % points.length];
            if (Math.hypot(a[0] - b[0], a[1] - b[1]) < epsilon || Math.abs(cross(a, b, points[(i + 2) % points.length])) < epsilon) issue('PROFILE', `Source ${id} profile contains duplicate points or collinear adjacent edges.`);
            for (let j = i + 2; j < points.length; j++) {
              if (i === 0 && j === points.length - 1) continue;
              const c = points[j], d = points[(j + 1) % points.length];
              if ((cross(a, b, c) * cross(a, b, d) < 0 && cross(c, d, a) * cross(c, d, b) < 0) ||
                onSegment(a, b, c) || onSegment(a, b, d) || onSegment(c, d, a) || onSegment(c, d, b)) issue('PROFILE', `Source ${id} profile intersects or touches itself.`);
            }
          }
        }
      }
    } else if (value.type === 'boolean') {
      if (!member(value.operation, ['union', 'subtract'])) issue('BOOLEAN_OPERATION', 'Invalid boolean operation.');
      reference(sources, value.baseSourceId, 'Boolean base'); reference(sources, value.cutterSourceId, 'Boolean cutter');
      transform(value.cutterTransform, 'Boolean cutter', false);
      if (value.cutMaterialId !== undefined) reference(materials, value.cutMaterialId, 'Boolean cut material');
    } else if (value.type === 'solidBoolean') {
      try { validateSolidSource(value as unknown as SolidBooleanSource, sources as Project['geometrySourcesById']); }
      catch (error) { issue('SOLID_BOOLEAN', `Source ${id}: ${error instanceof Error ? error.message : error}`); }
      reference(sources, value.targetSourceId, 'Solid target');
      if (value.targetMaterialId !== undefined) reference(materials, value.targetMaterialId, 'Solid target material');
      if (value.generatedMaterialId !== undefined) reference(materials, value.generatedMaterialId, 'Generated wall material');
      if (record(value.materialSnapshots)) for (const [original, snapshot] of Object.entries(value.materialSnapshots)) {
        reference(materials, original, 'Original surface material'); reference(materials, snapshot, 'Surface material snapshot');
      }
      if (Array.isArray(value.tools)) for (const tool of value.tools) if (record(tool)) {
        reference(sources, tool.sourceId, 'Solid tool');
        if (tool.materialId !== undefined) reference(materials, tool.materialId, 'Solid tool material');
      }
      if (record(value.evaluated) && Array.isArray(value.evaluated.faces)) for (const face of value.evaluated.faces) {
        if (record(face) && face.materialId !== undefined) reference(materials, face.materialId, 'Solid face material');
      }
    } else if (value.type === 'cad') {
      try { validateCadSource(value); }
      catch (error) { issue('CAD_SOURCE', `Source ${id}: ${error instanceof Error ? error.message : error}`); }
      if (Array.isArray(value.faceAppearance)) for (const assignment of value.faceAppearance) {
        if (record(assignment)) reference(materials, assignment.materialId, 'Surface material');
      }
    } else if (value.type === 'editableMesh') {
      for (const message of validateEditableMesh(value)) issue('EDITABLE_MESH', `Source ${id}: ${message}`);
      for (const message of validateMorphTargets(value as unknown as EditableMeshSource)) issue('MORPH_TARGET', `Source ${id}: ${message}`);
      if (Array.isArray(value.faces)) {
        for (const face of value.faces) {
          if (record(face) && face.materialId !== undefined) reference(materials, face.materialId, 'Face material');
        }
      }
    } else issue('SOURCE_TYPE', `Source ${id} has an unsupported type.`);
  }
  cycles(sources, value => value.type === 'boolean' ? [value.baseSourceId, value.cutterSourceId].filter(text) :
    value.type === 'solidBoolean' ? [value.targetSourceId, ...(Array.isArray(value.tools) ?
      value.tools.filter(record).map(tool => tool.sourceId) : [])].filter(text) : [], 'SOURCE_CYCLE');
  for (const [id, value] of Object.entries(materials)) {
    if (!record(value)) continue;
    if (!text(value.name) || !text(value.color) || !/^#[0-9a-f]{6}$/i.test(value.color)) issue('MATERIAL', `Material ${id} needs a name and #RRGGBB color.`);
    for (const key of ['roughness', 'metalness']) if (!finite(value[key]) || value[key] < 0 || value[key] > 1) issue('MATERIAL_FACTOR', `${id}.${key} must be between 0 and 1.`);
    if (!tuple(value.textureRepeat, 2) || value.textureRepeat.some(x => x <= 0) || !tuple(value.textureOffset, 2) || !finite(value.textureRotation)) issue('TEXTURE_TRANSFORM', `Material ${id} needs finite texture transforms and positive repeats.`);
    if (typeof value.flatShading !== 'boolean' || (value.normalFlipY !== undefined && typeof value.normalFlipY !== 'boolean')) issue('MATERIAL_FLAG', `Material ${id} has invalid shading flags.`);
    if (value.alphaMode !== undefined && value.alphaMode !== 'blend') issue('MATERIAL_FLAG', `Material ${id} has an unsupported alpha mode.`);
    for (const key of ['baseColorAssetId', 'normalAssetId']) if (value[key] !== undefined) reference(assets, value[key], key);
  }
  for (const [id, value] of Object.entries(objects)) if (record(value) && value.imagePlacement !== undefined) {
    try { imageLabelInput.parse(value.imagePlacement); }
    catch (error) { issue('IMAGE_PLACEMENT', error instanceof Error ? error.message : String(error), id); }
  }
  for (const [id, value] of Object.entries(assets)) {
    if (!record(value)) continue;
    if (!nonempty(value.filename) || !member(value.mimeType, ['image/png', 'image/jpeg'])) issue('ASSET', `Asset ${id} must be a named PNG or JPEG.`);
    if (!(value.data instanceof Uint8Array) || value.data.length === 0 || value.data.length > 8 * 1024 * 1024) issue('ASSET_BYTES', `Asset ${id} requires non-empty Uint8Array data of at most 8 MiB.`);
    for (const key of ['width', 'height']) if (!Number.isSafeInteger(value[key]) || (value[key] as number) <= 0 || (value[key] as number) > 4096) issue('ASSET_DIMENSIONS', `Asset ${id} dimensions must be integers from 1 to 4096.`);
  }
  if (input.referenceImage !== undefined) {
    const value = input.referenceImage;
    if (!record(value)) issue('REFERENCE_IMAGE', 'Reference image must be an object.');
    else {
      reference(assets, value.assetId, 'Reference image');
      if (!finite(value.opacity) || value.opacity < 0 || value.opacity > 1 || !finite(value.scale) || value.scale <= 0) issue('REFERENCE_IMAGE', 'Reference opacity must be 0–1 and scale must be positive.');
    }
  }
  // The engine sees only shape/reference/cycle-checked input, including retained
  // sources with no scene placement. It must never import this validator.
  if (issues.length === 0) {
    for (const [id, value] of Object.entries(sources)) {
      if (!record(value) || value.type !== 'boolean') continue;
      try {
        const evaluated = evaluateBooleanSource(id, sources as unknown as Record<string, GeometrySource>);
        for (const message of validateEditableMesh(evaluated)) issue('BOOLEAN_EVALUATION', `Source ${id}: ${message}`);
      } catch (error) {
        issue('BOOLEAN_EVALUATION', `Source ${id}: ${error instanceof Error ? error.message : 'Boolean evaluation failed.'}`);
      }
    }
  }
  if (issues.length === 0) {
    try { issues.push(...mechanismIssues(input as unknown as Project, forExport)); }
    catch (error) { issue('MECHANISM', error instanceof Error ? error.message : String(error)); }
  }
  return issues;
}

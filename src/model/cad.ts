import { runCadJob } from '../cad/jobs';
import { sketchArea, sketchContours } from '../cad/sketch';
import type { CadDetail, CadDisplay, CadFaceReference, CadFeature, CadPrimitive, CadSource, CadTopology } from '../cad/types';
import { inheritCadAppearance } from '../cad/appearance';
import { Matrix4 } from 'three';
import { verifiedCadHistory } from '../cad/history';
import { resolveCadFaceReferences, resolveCadReferences, type CadReferenceDiagnostic } from '../cad/references';
import { CAD_LIMITS, isCadPrimitive, readCadDetail, validateCadFeature, validateCadSource } from '../cad/validation';
import { packageDocument } from '../io/projectBudgets';
import { cloneDocument, newId, unlockedObjectById } from './helpers';
import type { EditorStore } from './store';
import type { Project, SceneObject } from './types';
import { decomposePlacement, worldMatrix } from './transforms';
import { geometryProtected, rigidFrame } from './solidBoolean';
import { cadPlaneAxes } from '../cad/plane';
import { assertSketchBindings } from './sketchGeometry';

export interface PreparedCad { source: CadSource; objectId: string; exportRootId?: string }
const transactions = new WeakMap<PreparedCad, { input: Project; source: CadSource; object: SceneObject; create: boolean; root?: SceneObject; parent?: SceneObject }>();
export function preparedCadProject(prepared: PreparedCad): Project {
  const transaction = transactions.get(prepared);
  if (!transaction) throw new Error('Not an authorized CAD preparation.');
  const project = transaction.input;
  return { ...project, geometrySourcesById: { ...project.geometrySourcesById, [transaction.source.id]: cloneDocument(transaction.source) },
    objectsById: { ...project.objectsById, ...(transaction.parent ? { [transaction.parent.id]: cloneDocument(transaction.parent) } : {}),
      ...(transaction.root ? { [transaction.root.id]: cloneDocument(transaction.root) } : {}),
      [transaction.object.id]: cloneDocument(transaction.object) },
    rootObjectIds: transaction.root ? [...project.rootObjectIds, transaction.root.id] : project.rootObjectIds };
}
function target(project: Project, objectId: string) {
  const object = unlockedObjectById(project, objectId);
  if (object.kind !== 'mesh' || object.childIds.length) throw new Error('Select a leaf Body in the hierarchy, not its assembly or connector, to apply this action.');
  if (object.skin) throw new Error('Skinned bodies cannot use native body features. Use an unskinned CAD body and keep the skeletal mesh separate.');
  const source = project.geometrySourcesById[object.sourceId!];
  if (source?.type !== 'cad') throw new Error('This is a Mesh body. Use mesh body tools, or create a CAD Box/Cylinder/Extrude/Revolve for native features. Automatic mesh-to-CAD conversion is not supported.');
  return { object, source };
}
const uniform = (scale: number[]) => Math.max(...scale) - Math.min(...scale) <= 1e-8 * Math.max(...scale);
function analyticPrimitive(source: CadSource): CadPrimitive | undefined {
  let primitive: CadPrimitive | undefined;
  for (const row of source.history) {
    const f = row.feature;
    if (f.kind === 'box' || f.kind === 'cylinder') primitive = cloneDocument(f);
    else if (f.kind === 'resize' && primitive) {
      if (primitive.kind === 'box') primitive.dimensions = primitive.dimensions.map((n, i) => n * f.scale[i]) as [number, number, number];
      else if (primitive.kind === 'cylinder') { primitive.radius *= f.scale[0]; primitive.height *= f.scale[2]; }
    }
    else if (f.kind === 'transform' && primitive) {
      if (primitive.kind === 'box') primitive.dimensions = primitive.dimensions.map(n => n * f.scale) as [number, number, number];
      else if (primitive.kind === 'cylinder') { primitive.radius *= f.scale; primitive.height *= f.scale; }
    } else return undefined;
  }
  return primitive;
}
function scaleFeature(source: CadSource, scale: number[]): CadFeature | undefined {
  if (!scale.every(n => Number.isFinite(n) && n > 0)) throw new Error('Body scale must be positive. Set X, Y and Z Scale above zero in Object before applying a body action.');
  if (scale.every(n => n === 1)) return;
  if (uniform(scale)) {
    const feature: CadFeature = { kind: 'transform', scale: scale[0] };
    validateCadFeature(feature); return feature;
  }
  const primitive = analyticPrimitive(source);
  if (primitive?.kind === 'box') {
    const feature: CadFeature = { kind: 'resize', shape: 'box', scale: scale as [number, number, number] };
    validateCadFeature(feature); return feature;
  }
  if (primitive?.kind === 'cylinder' && Math.abs(scale[0] - scale[1]) <= 1e-8 * Math.max(scale[0], scale[1])) {
    const feature: CadFeature = { kind: 'resize', shape: 'cylinder', scale: scale as [number, number, number] };
    validateCadFeature(feature); return feature;
  }
  throw new Error('This body cannot be resized differently on each axis by the installed CAD kernel. Use equal X/Y/Z Scale, or restore Scale to 1 and edit the original dimensions in Body → CAD history, then rebuild. Nonuniform scale is supported before features on Box and on Cylinder with equal X/Y Scale. Geometry has not changed.');
}
function normalizedWorld(project: Project, object: SceneObject): Matrix4 {
  return worldMatrix(project, object.id).multiply(new Matrix4().makeScale(...object.transform.scale.map(n => 1 / n) as [number, number, number]));
}
function historyRoom(source: CadSource, bake: CadFeature | undefined) {
  if (source.history.length + (bake ? 2 : 1) > CAD_LIMITS.history) throw new Error('Body history is full (16 steps, including scale preparation). Undo an unused step or create a fresh body before applying another feature. Original history steps can still be edited.');
}
export function cadEdgeReason(project: Project, objectId: string, action = 'Chamfer/Fillet'): string | undefined {
  try {
    const reason = cadEditReason(project, objectId);
    if (reason) return reason;
    const { object } = target(project, objectId);
    let placement;
    try { placement = decomposePlacement(normalizedWorld(project, object), 'mesh'); }
    catch { return `${action} cannot measure mm through a distorted parent frame. Remove incompatible unequal parent Scale or move the body to an unscaled assembly, then retry; the body is unchanged.`; }
    if (!uniform(placement.scale)) return `${action} needs an undistorted parent frame to measure mm. Move this body into an unscaled assembly (preserving placement), or remove unequal parent Scale; body Scale itself is supported.`;
  } catch (error) { return error instanceof Error ? error.message : String(error); }
}
export function cadFaceOffsetReason(project: Project, objectId: string, faceIds: string[]): string | undefined {
  const reason = cadEdgeReason(project, objectId);
  if (reason) return reason;
  if (faceIds.length !== 1) return 'Select exactly one solid face in Face mode. Multiple-face push/pull is not supported.';
  const { source } = target(project, objectId);
  const face = source.topology?.faces.find(f => f.id === faceIds[0]);
  if (!face) return 'Selected face is stale or unverified. Rebuild and select the face again.';
}
export function cadFaceExtrudeReason(project: Project, objectId: string, faceIds: string[]): string | undefined {
  const reason = cadFaceOffsetReason(project, objectId, faceIds);
  if (reason) return reason;
  const { source } = target(project, objectId), face = source.display.faces.find(f => f.id === faceIds[0]);
  if (face && !face.frame && !['PLANE', 'BSPLINE_SURFACE'].includes(face.surface))
    return 'This face is curved. Use Offset Face to move it along its surface normals.';
}
export function cadFaceSplitReason(project: Project, objectId: string, faceIds: string[]): string | undefined {
  const reason = cadEdgeReason(project, objectId, 'Split Face');
  if (reason) return reason;
  if (faceIds.length !== 1) return 'Select exactly one planar CAD face to split.';
  const { source } = target(project, objectId);
  const face = source.topology?.faces.find(f => f.id === faceIds[0]);
  if (!face) return 'Selected face is stale or unverified. Select the face again.';
  if (face.surface !== 'PLANE' && !source.display.faces.find(f => f.id === face.id)?.frame)
    return 'Split Face supports planar faces only; curved-surface splitting is not implemented.';
}
function faceReferences(topology: CadTopology | undefined, ids: string[], display: CadDisplay): CadFaceReference[] {
  return ids.map(faceId => {
    const face = topology?.faces.find(value => value.id === faceId);
    if (!face) throw new Error('Select a verified input face.');
    const normal = display.faces.find(f => f.id === faceId)?.frame?.normal;
    if (face.surface === 'PLANE' && !normal) throw new Error('Selected face has no verified native outward normal. Retessellate Surface detail, then retry.');
    return { version: 1, faceId, surface: face.surface, origins: cloneDocument(face.origins), ...(normal ? { outwardNormal: cloneDocument(normal) } : {}) };
  });
}
export function cadEditReason(project: Project, objectId: string): string | undefined {
  try {
    const { object, source } = target(project, objectId);
    geometryProtected(project, objectId);
    historyRoom(source, scaleFeature(source, object.transform.scale));
  }
  catch (error) { return error instanceof Error ? error.message : String(error); }
}
export function cadAppearanceReason(project: Project, objectId: string): string | undefined {
  try { target(project, objectId); geometryProtected(project, objectId); }
  catch (error) { return error instanceof Error ? error.message : String(error); }
}
export function cadBooleanReason(project: Project, targetId: string, toolId: string, historyOperationId?: string): string | undefined {
  try { cadBodyBooleanFeature(project, targetId, toolId, 'union', historyOperationId); }
  catch (error) { return error instanceof Error ? error.message : String(error); }
}
export function inspectCadBody(project: Project, objectId: string) {
  const object = project.objectsById[objectId], source = project.geometrySourcesById[object?.sourceId ?? ''];
  if (source?.type !== 'cad') throw new Error('Not a CAD body.');
  return { objectId, sourceId: source.id, topologyId: source.topologyId, kernel: source.kernel, volume: source.display.volume, tolerance: source.tolerance,
    angularTolerance: source.angularTolerance ?? .2, exportDetail: source.exportDetail,
    faceAppearance: source.faceAppearance ?? [], appearanceDiagnostics: source.appearanceDiagnostics ?? [],
    faces: source.display.faces.map(face => ({ ...face, ...(face.frame ? { sketchPlane: { origin: face.frame.center, normal: face.frame.normal, ...cadPlaneAxes(face.frame.normal) } } : {}) })),
    edges: source.display.edges, topology: source.topology,
    history: source.history.map(({ id, feature, references, faceReferences }, index) => ({ id, feature, references, faceReferences,
      ...('edgeIds' in feature || 'selectedFaceIds' in feature ? { inputEdges: cloneDocument(source.history[index - 1]?.topology?.edges),
        inputFaces: cloneDocument(source.history[index - 1]?.topology?.faces) } : {}) })) };
}
export function cadBodyBooleanFeature(project: Project, targetId: string, toolId: string, operation: 'union' | 'subtract' | 'intersect', historyOperationId?: string): CadFeature {
  if (targetId === toolId) throw new Error('Choose a distinct CAD tool body.');
  const base = target(project, targetId);
  const tool = target(project, toolId);
  if (historyOperationId) {
    geometryProtected(project, targetId);
    const index = base.source.history.findIndex(h => h.id === historyOperationId);
    if (index < 0 || base.source.history[index].feature.kind !== 'boolean') throw new Error('Choose an existing tool feature to replace its saved tool.');
    if (base.object.transform.scale.some(n => n !== 1)) throw new Error('Restore the body’s Object Scale to 1 before capturing a replacement tool for an earlier feature.');
    if (base.source.history.slice(index + 1).some(h => h.feature.kind === 'transform' || h.feature.kind === 'resize')) {
      throw new Error('A later scale-preparation step changes this feature’s frame. Edit the saved tool placement or capture a tool in a new final feature instead.');
    }
  } else {
    const reason = cadEditReason(project, targetId);
    if (reason) throw new Error(reason);
  }
  if (rigidFrame(project, base.object) !== rigidFrame(project, tool.object)) throw new Error('CAD tool is in an independent module/joint frame. Use an explicit static snapshot instead.');
  const relative = normalizedWorld(project, base.object).invert().multiply(worldMatrix(project, toolId));
  let placement;
  try { placement = decomposePlacement(relative, 'mesh'); }
  catch { throw new Error('These parent rotations and unequal scales distort the tool with shear. This CAD kernel cannot preserve that shape. Move both bodies into the same unscaled assembly, or remove unequal parent Scale, then retry Union/Add. No geometry was changed.'); }
  const scaled = scaleFeature(tool.source, placement.scale);
  if (scaled?.kind === 'resize' && !tool.source.topology) throw new Error('This older native tool has no verified resize history. Use equal X/Y/Z Scale, or restore Scale to 1 and rebuild its original CAD history before nonuniform resizing. The tool is unchanged.');
  const toolPrimitive = scaled?.kind === 'resize' ? analyticPrimitive(tool.source) : undefined;
  if (toolPrimitive?.kind === 'box') toolPrimitive.dimensions = toolPrimitive.dimensions.map((n, i) => n * placement.scale[i]) as [number, number, number];
  else if (toolPrimitive?.kind === 'cylinder') { toolPrimitive.radius *= placement.scale[0]; toolPrimitive.height *= placement.scale[2]; }
  const feature: CadFeature = { kind: 'boolean', operation,
    tool: toolPrimitive ?? { kind: 'brep', brep: tool.source.brep, topology: cloneDocument(tool.source.topology) },
    ...(scaled?.kind === 'transform' ? { toolScale: scaled.scale } : {}),
    position: placement.position, rotation: placement.rotation };
  validateCadFeature(feature);
  return feature;
}

export function setCadFaceMaterial(project: Project, objectId: string, faceIds: string[], materialId?: string): void {
  const existing = target(project, objectId);
  geometryProtected(project, objectId);
  if (!Array.isArray(faceIds) || !faceIds.length || faceIds.length > CAD_LIMITS.topology || new Set(faceIds).size !== faceIds.length)
    throw new Error('Select distinct logical body surfaces.');
  if (materialId !== undefined && !Object.hasOwn(project.materialsById, materialId)) throw new Error('Choose an existing material.');
  const faces = faceIds.map(id => {
    const face = existing.source.topology?.faces.find(f => f.id === id);
    if (!face) throw new Error('Surface selection is stale or unverified. Rebuild the body and select its surfaces again.');
    return face;
  });
  const source = cloneDocument(existing.source); source.id = newId();
  source.faceAppearance = (source.faceAppearance ?? []).filter(a => !faceIds.includes(a.faceId));
  if (materialId !== undefined) source.faceAppearance.push(...faces.map(face => ({
    faceId: face.id, materialId, origins: cloneDocument(face.origins), surface: face.surface,
  })));
  validateCadSource(source);
  project.geometrySourcesById[source.id] = source; existing.object.sourceId = source.id;
}
export function setCadExportDetail(project: Project, objectId: string, detail?: CadDetail): void {
  const existing = target(project, objectId); geometryProtected(project, objectId);
  const source = cloneDocument(existing.source); source.id = newId();
  if (detail === undefined) delete source.exportDetail;
  else source.exportDetail = readCadDetail(detail);
  validateCadSource(source); project.geometrySourcesById[source.id] = source; existing.object.sourceId = source.id;
}
export function clearCadAppearanceDiagnostics(project: Project, objectId: string): void {
  const existing = target(project, objectId); geometryProtected(project, objectId);
  const source = cloneDocument(existing.source); source.id = newId(); source.appearanceDiagnostics = [];
  validateCadSource(source); project.geometrySourcesById[source.id] = source; existing.object.sourceId = source.id;
}
export async function prepareCadTessellation(project: Project, objectId: string, tolerance: number, signal?: AbortSignal, angularTolerance?: number): Promise<PreparedCad> {
  const existing = target(project, objectId), id = newId();
  angularTolerance ??= existing.source.angularTolerance ?? .2;
  geometryProtected(project, objectId); readCadDetail({ tolerance, angularTolerance });
  const result = await runCadJob({ id: existing.source.topologyId, brep: existing.source.brep, inputTopology: existing.source.topology, tolerance, angularTolerance }, signal);
  if (JSON.stringify(result.topology) !== JSON.stringify(existing.source.topology) && existing.source.topology)
    throw new Error('Surface detail unexpectedly changed logical boundaries. The body is unchanged.');
  const source: CadSource = { ...cloneDocument(existing.source), id, tolerance, angularTolerance, display: result.display };
  validateCadSource(source);
  const object = { ...cloneDocument(existing.object), sourceId: id };
  const candidate = cloneDocument(project); candidate.geometrySourcesById[id] = source; candidate.objectsById[objectId] = object; packageDocument(candidate);
  const prepared = { source, objectId };
  transactions.set(prepared, { input: project, source: cloneDocument(source), object, create: false });
  return prepared;
}
export async function prepareCad(project: Project, feature: CadFeature, objectId?: string, name = 'CAD body', tolerance?: number, signal?: AbortSignal, options?: { waitForIdle: boolean }): Promise<PreparedCad> {
  feature = cloneDocument(feature);
  validateCadFeature(feature);
  assertSketchBindings(project, feature);
  const ownerId = !objectId && (feature.kind === 'extrude' || feature.kind === 'revolve') && feature.sketchId
    ? project.sketchesById[feature.sketchId].ownerId : null;
  const owner = ownerId ? unlockedObjectById(project, ownerId) : undefined;
  const existing = objectId ? target(project, objectId) : undefined;
  tolerance ??= existing?.source.tolerance ?? .0001;
  if (existing) geometryProtected(project, objectId!);
  const selectedInputFaceId = 'selectedFaceIds' in feature ? feature.selectedFaceIds[0] : undefined;
  if (existing && 'edgeIds' in feature) {
    const reason = cadEdgeReason(project, objectId!);
    if (reason) throw new Error(reason);
    const placement = decomposePlacement(normalizedWorld(project, existing.object), 'mesh');
    feature.radius /= placement.scale[0];
  }
  if (existing && (feature.kind === 'face-extrude' || feature.kind === 'face-offset')) {
    const reason = (feature.kind === 'face-offset' ? cadFaceOffsetReason : cadFaceExtrudeReason)(project, objectId!, feature.selectedFaceIds);
    if (reason) throw new Error(reason);
    feature.distance /= decomposePlacement(normalizedWorld(project, existing.object), 'mesh').scale[0];
  }
  if (existing && feature.kind === 'face-split') {
    const reason = cadFaceSplitReason(project, objectId!, feature.selectedFaceIds);
    if (reason) throw new Error(reason);
  }
  const bake = existing ? scaleFeature(existing.source, existing.object.transform.scale) : undefined;
  if (!existing && !isCadPrimitive(feature)) throw new Error('Create an analytic primitive before applying features.');
  if (existing) historyRoom(existing.source, bake);
  const id = newId();
  const previousHistory = existing ? cloneDocument(existing.source.topology ? existing.source.history : await verifiedCadHistory(existing.source, signal)) : [];
  let inputTopology = cloneDocument(existing?.source.topology ?? previousHistory.at(-1)?.topology);
  if (inputTopology && existing) {
    inputTopology.faces.forEach(f => { f.id = `${existing.source.topologyId}:face:${f.id.split(':face:')[1]}`; });
    inputTopology.edges.forEach(e => { e.edgeId = `${existing.source.topologyId}:edge:${e.edgeId.split(':edge:')[1]}`; });
    previousHistory.at(-1)!.topology = cloneDocument(inputTopology);
  }
  let inputBrep = existing?.source.brep, inputId = existing?.source.topologyId;
  let inputDisplay = existing?.source.display;
  if ('selectedFaceIds' in feature && feature.kind !== 'face-offset' && inputDisplay && !inputDisplay.faces.find(f => f.id === feature.selectedFaceIds[0])?.frame) {
    inputDisplay = (await runCadJob({ id: inputId!, brep: inputBrep, inputTopology, tolerance }, signal, options)).display;
  }
  if (bake) {
    const bakeId = newId();
    const baked = await runCadJob({ id: bakeId, feature: bake, tolerance, brep: inputBrep, inputId, inputTopology, operationId: bakeId }, signal, options);
    if ('edgeIds' in feature) {
      if (baked.edgeMap) feature.edgeIds = feature.edgeIds.map(edgeId => {
        const mapped = baked.edgeMap![edgeId];
        if (!mapped) throw new Error('Selected edge could not follow resizing. Undo scaling and select the edge again.');
        return mapped;
      });
      else {
        const references = feature.edgeIds.map(edgeId => {
          const reference = inputTopology?.edges.find(edge => edge.edgeId === edgeId);
          if (!reference) throw new Error('Selected edge is stale. Select a boundary edge again.');
          return reference;
        });
        const resolved = resolveCadReferences(references, baked.topology!, bakeId);
        if (resolved.diagnostics.length) throw new Error('Selected boundary cannot follow this resize unambiguously. Restore Scale to 1, edit the original dimensions in Body history, then select the edge again.');
        feature.edgeIds = resolved.edgeIds;
      }
    }
    if ('selectedFaceIds' in feature) {
      const oldFrame = inputDisplay!.faces.find(f => f.id === feature.selectedFaceIds[0])?.frame;
      if (baked.faceMap) feature.selectedFaceIds = feature.selectedFaceIds.map(faceId => {
        const mapped = baked.faceMap![faceId];
        if (!mapped) throw new Error('Selected face could not follow native scale. Select the face again.');
        return mapped;
      });
      else {
        const resolved = resolveCadFaceReferences(faceReferences(inputTopology, feature.selectedFaceIds, inputDisplay!), baked.topology!, bakeId, baked.display);
        if (resolved.diagnostics.length) throw new Error('Selected face cannot follow resizing unambiguously. Restore Scale and select a planar face again.');
        feature.selectedFaceIds = resolved.faceIds;
      }
      if (feature.kind === 'face-split') {
        const nextFrame = baked.display.faces.find(f => f.id === feature.selectedFaceIds[0])?.frame;
        if (!oldFrame || !nextFrame) throw new Error('Split sketch plane could not follow native scale. Restore Scale to 1 and retry.');
        const oldAxes = cadPlaneAxes(oldFrame.normal), nextAxes = cadPlaneAxes(nextFrame.normal);
        feature.profile = feature.profile.map(([u, v]) => {
          const relative = oldFrame.center.map((n, i) => (n + u * oldAxes.x[i] + v * oldAxes.y[i]) * existing!.object.transform.scale[i] - nextFrame.center[i]);
          return [relative.reduce((n, p, i) => n + p * nextAxes.x[i], 0), relative.reduce((n, p, i) => n + p * nextAxes.y[i], 0)];
        });
      }
    }
    previousHistory.push({ id: bakeId, feature: bake, brep: baked.brep, topology: baked.topology });
    inputBrep = baked.brep; inputTopology = baked.topology; inputId = bakeId; inputDisplay = baked.display;
  }
  const result = await runCadJob({ id, feature, tolerance, angularTolerance: existing?.source.angularTolerance, brep: inputBrep,
    operationId: id, inputId, inputTopology }, signal, options);
  const references = 'edgeIds' in feature ? feature.edgeIds.map(edgeId => {
    const reference = inputTopology?.edges.find(r => r.edgeId === edgeId);
    if (!reference) throw new Error(`Unknown CAD reference ${edgeId}.`);
    return cloneDocument(reference);
  }) : undefined;
  const retainedFaces = 'selectedFaceIds' in feature ? faceReferences(inputTopology, feature.selectedFaceIds, inputDisplay!) : undefined;
  const source: CadSource = { id, topologyId: id, type: 'cad', version: 1, kernel: 'replicad-occt@1.1.0', tolerance,
    brep: result.brep, display: result.display, topology: result.topology,
    history: [...previousHistory, { id, feature: cloneDocument(feature), brep: result.brep, topology: result.topology, ...(references ? { references } : {}),
      ...(retainedFaces ? { faceReferences: retainedFaces } : {}) }] };
  if (existing) {
    const capId = feature.kind === 'face-extrude' || feature.kind === 'face-offset' ? result.faceMap?.[feature.selectedFaceIds[0]] : undefined;
    const splitRegions = feature.kind === 'face-split' ? result.faceSplits?.[feature.selectedFaceIds[0]] : undefined;
    const splitMap = selectedInputFaceId && splitRegions ? { [selectedInputFaceId]: splitRegions } : undefined;
    inheritCadAppearance(existing.source, source, false, selectedInputFaceId && capId ? { [selectedInputFaceId]: capId } : splitMap);
  }
  validateCadSource(source);
  const object: SceneObject = existing ? { ...cloneDocument(existing.object), sourceId: id } : {
    id: newId(), name, kind: 'mesh', parentId: null, childIds: [], sourceId: id,
    transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }, visible: true, locked: false, exportIncluded: true,
  };
  delete object.connectorHousing;
  if (bake) object.transform.scale = [1, 1, 1];
  const root: SceneObject | undefined = existing || owner ? undefined : {
    id: newId(), name: `${name} assembly`, kind: 'assembly', parentId: null, childIds: [object.id],
    transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }, visible: true, locked: false, exportIncluded: true,
    module: { moduleDefinitionId: newId() },
  };
  if (root) object.parentId = root.id;
  const parent = owner ? { ...cloneDocument(owner), childIds: [...owner.childIds, object.id] } : undefined;
  if (parent) {
    object.parentId = parent.id;
    object.transform = decomposePlacement(worldMatrix(project, parent.id).invert(), 'mesh');
  }
  const candidate = cloneDocument(project); candidate.geometrySourcesById[id] = source; candidate.objectsById[object.id] = object;
  if (root) { candidate.objectsById[root.id] = root; candidate.rootObjectIds.push(root.id); }
  if (parent) candidate.objectsById[parent.id] = parent;
  packageDocument(candidate);
  const prepared = { source, objectId: object.id, exportRootId: root?.id ?? parent?.id };
  transactions.set(prepared, { input: project, source: cloneDocument(source), object, root, parent, create: !existing });
  return prepared;
}
export function commitPreparedCad(store: EditorStore, prepared: PreparedCad): string {
  return commitPreparedCadOperation(store, prepared).objectId;
}
export function commitPreparedCadOperation(store: EditorStore, prepared: PreparedCad, owned?: { token?: symbol }, afterWrite?: (draft: Project, objectId: string) => void): { objectId: string; token?: symbol } {
  const transaction = transactions.get(prepared);
  if (!transaction) throw new Error('Not an authorized CAD preparation.');
  if (store.getSnapshot().project !== transaction.input) throw new Error('STALE: document changed during CAD preparation.');
  const write = (draft: Project) => {
    if (!transaction.create) target(draft, transaction.object.id);
    draft.geometrySourcesById[transaction.source.id] = cloneDocument(transaction.source);
    draft.objectsById[transaction.object.id] = cloneDocument(transaction.object);
    if (transaction.parent) {
      unlockedObjectById(draft, transaction.parent.id);
      draft.objectsById[transaction.parent.id] = cloneDocument(transaction.parent);
    }
    if (transaction.root) {
      draft.objectsById[transaction.root.id] = cloneDocument(transaction.root);
      draft.rootObjectIds.push(transaction.root.id);
    }
    afterWrite?.(draft, transaction.object.id);
  };
  let token: symbol | undefined;
  if (owned?.token) { store.reviseOwned(owned.token, 'Adjust CAD face extrusion', write); token = owned.token; }
  else if (owned) token = store.executeOwned('Extrude CAD face', write) ?? undefined;
  else store.execute('Apply CAD feature', write);
  transactions.delete(prepared);
  return { objectId: transaction.object.id, token };
}

export class CadRepairRequired extends Error {
  readonly code = 'CAD_REFERENCE_REPAIR_REQUIRED';
  constructor(readonly details: { objectId: string; featureId: string; featureKind: CadFeature['kind']; diagnostics: CadReferenceDiagnostic[]; repairToken: string; display: CadDisplay; instruction?: string }) {
    super(`CAD_REFERENCE_REPAIR_REQUIRED: feature ${details.featureId}: ${details.diagnostics.map(d => `${d.referenceId} (${d.reason})`).join(', ')}. Select explicit replacement boundaries on the staged upstream body.`);
  }
}
export class CadFeatureRebuildFailed extends Error {
  readonly code = 'CAD_FEATURE_REBUILD_FAILED';
  constructor(readonly details: { objectId: string; featureId: string; kind: CadFeature['kind'] }, cause: unknown) {
    super(`CAD_FEATURE_REBUILD_FAILED: feature ${details.featureId} (${details.kind}): ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
  }
}
interface Replay {
  project: Project;
  objectId: string;
  history: CadSource['history'];
  originals: CadSource['history'];
  index: number;
  tolerance: number;
  display?: CadDisplay;
  forcedRepairs?: string[];
  profileOrderChanged?: boolean;
}
const repairs = new Map<string, Replay>();
export function discardCadRepair(repairToken: string): void { repairs.delete(repairToken); }
export function inspectCadRepair(project: Project, objectId: string, repairToken: string) {
  const state = repairs.get(repairToken);
  if (!state || state.project !== project || state.objectId !== objectId || !state.display)
    throw new Error('STALE: repair token does not authorize this object/document. Rebuild before selecting replacements.');
  return { display: cloneDocument(state.display), topology: cloneDocument(state.history.at(-1)?.topology),
    featureId: state.originals[state.index].id, featureKind: state.originals[state.index].feature.kind };
}
function requireRepair(state: Replay, diagnostics: CadReferenceDiagnostic[]): never {
  const token = newId();
  if (repairs.size >= 8) repairs.delete(repairs.keys().next().value!);
  repairs.set(token, state);
  throw new CadRepairRequired({ objectId: state.objectId, featureId: state.originals[state.index].id, featureKind: state.originals[state.index].feature.kind, diagnostics,
    repairToken: token, display: cloneDocument(state.display!),
    ...(state.forcedRepairs?.includes(state.originals[state.index].id) ? {
      instruction: 'A profile point was added or removed, or segment order/winding changed. Choose the later feature’s boundaries explicitly: point/segment order no longer identifies its original selection.',
    } : {}) });
}
async function replay(state: Replay, signal?: AbortSignal, explicitEdges?: string[], options?: { waitForIdle: boolean }): Promise<PreparedCad> {
  const existing = target(state.project, state.objectId);
  for (; state.index < state.originals.length; state.index++) {
    const original = state.originals[state.index], feature = cloneDocument(original.feature), previous = state.history.at(-1);
    let references = original.references;
    let retainedFaces = original.faceReferences;
    if ('selectedFaceIds' in feature) {
      if (!previous?.topology || !retainedFaces) throw new Error('CAD face feature lacks verified input references.');
      if (explicitEdges) {
        validateCadFeature({ ...feature, selectedFaceIds: explicitEdges });
        retainedFaces = faceReferences(previous.topology, explicitEdges, state.display!);
        feature.selectedFaceIds = [...explicitEdges]; explicitEdges = undefined;
        state.forcedRepairs = state.forcedRepairs?.filter(id => id !== original.id);
      } else {
        if (state.forcedRepairs?.includes(original.id)) requireRepair(state, retainedFaces.map(reference => ({
          featureId: original.id, referenceId: reference.faceId, reason: 'unsupported', candidateEdgeIds: [], candidateFaceIds: [],
        })));
        const unchanged = previous.brep === state.originals[state.index - 1]?.brep &&
          retainedFaces.every(reference => previous.topology!.faces.some(face => face.id === reference.faceId &&
            JSON.stringify(face.origins) === JSON.stringify(reference.origins) && face.surface === reference.surface));
        const resolved = unchanged ? { faceIds: retainedFaces.map(r => r.faceId), diagnostics: [] } :
          resolveCadFaceReferences(retainedFaces, previous.topology, original.id, state.display!);
        if (resolved.diagnostics.length) requireRepair(state, resolved.diagnostics);
        feature.selectedFaceIds = resolved.faceIds;
        retainedFaces = faceReferences(previous.topology, feature.selectedFaceIds, state.display!);
      }
    }
    if ('edgeIds' in feature) {
      if (!previous?.topology) throw new Error('CAD edge feature lacks an upstream topology.');
      if (explicitEdges) {
        validateCadFeature({ ...feature, edgeIds: explicitEdges });
        references = explicitEdges.map(edgeId => {
          const reference = previous.topology!.edges.find(r => r.edgeId === edgeId);
          if (!reference) throw new Error(`Unknown staged repair edge ${edgeId}.`);
          return cloneDocument(reference);
        });
        feature.edgeIds = [...explicitEdges]; explicitEdges = undefined;
        state.forcedRepairs = state.forcedRepairs?.filter(id => id !== original.id);
      } else {
        if (!references) throw new Error(`CAD feature ${original.id} lacks verified reference descriptors.`);
        if (state.forcedRepairs?.includes(original.id)) requireRepair(state, references.map(reference => ({
          featureId: original.id, referenceId: reference.edgeId, reason: 'unsupported', candidateEdgeIds: [],
        })));
        const unchangedSnapshot = previous.brep === state.originals[state.index - 1]?.brep &&
          references.every(reference => JSON.stringify(previous.topology!.edges.find(e => e.edgeId === reference.edgeId)) === JSON.stringify(reference));
        const resolved = unchangedSnapshot ? { edgeIds: references.map(r => r.edgeId), diagnostics: [] } :
          resolveCadReferences(references, previous.topology, original.id);
        if (resolved.diagnostics.length) requireRepair(state, resolved.diagnostics);
        feature.edgeIds = resolved.edgeIds;
        references = feature.edgeIds.map(id => cloneDocument(previous.topology!.edges.find(e => e.edgeId === id)!));
      }
    }
    validateCadFeature(feature);
    const id = newId();
    let result;
    try {
      result = await runCadJob({ id, operationId: original.id, brep: previous?.brep,
        inputId: previous?.topology?.faces[0].id.split(':face:')[0], inputTopology: previous?.topology, feature, tolerance: state.tolerance,
        angularTolerance: existing.source.angularTolerance }, signal, options);
    } catch (error) {
      throw new CadFeatureRebuildFailed({ objectId: state.objectId, featureId: original.id, kind: feature.kind }, error);
    }
    state.history.push({ id: original.id, feature, brep: result.brep, topology: result.topology, ...(references ? { references } : {}),
      ...(retainedFaces ? { faceReferences: retainedFaces } : {}) });
    state.display = result.display;
  }
  const last = state.history.at(-1)!, id = last.topology!.faces[0].id.split(':face:')[0];
  const source: CadSource = { id, topologyId: id, type: 'cad', version: 1, kernel: 'replicad-occt@1.1.0',
    brep: last.brep, topology: last.topology, display: state.display!, tolerance: state.tolerance, history: state.history };
  inheritCadAppearance(existing.source, source, state.profileOrderChanged);
  validateCadSource(source);
  const object = { ...cloneDocument(existing.object), sourceId: source.id }; delete object.connectorHousing;
  const candidate = cloneDocument(state.project); candidate.geometrySourcesById[source.id] = source; candidate.objectsById[object.id] = object;
  packageDocument(candidate);
  const prepared = { source, objectId: state.objectId };
  transactions.set(prepared, { input: state.project, source: cloneDocument(source), object, create: false });
  return prepared;
}

export async function prepareCadHistoryEdit(project: Project, objectId: string, operationId: string, replacement: CadFeature, signal?: AbortSignal,
  options?: { waitForIdle: boolean; replacements?: ReadonlyMap<string, CadFeature> }): Promise<PreparedCad> {
  replacement = cloneDocument(replacement);
  const existing = target(project, objectId);
  geometryProtected(project, objectId);
  const index = existing.source.history.findIndex(h => h.id === operationId);
  if (index < 0) throw new Error('Unknown CAD history operation.');
  validateCadFeature(replacement);
  assertSketchBindings(project, replacement);
  const originals = cloneDocument(existing.source.topology ? existing.source.history : await verifiedCadHistory(existing.source, signal, options));
  const previous = originals[index - 1];
  const replacements = new Map(options?.replacements); replacements.set(operationId, replacement);
  for (const [id, feature] of replacements) {
    const rowIndex = originals.findIndex(row => row.id === id);
    if (rowIndex < index) throw new Error('Batched history replacements must start at their earliest changed feature.');
    if (rowIndex < 0) throw new Error('Unknown batched CAD history operation.');
    validateCadFeature(feature); assertSketchBindings(project, feature);
    const old = originals[rowIndex].feature;
    if (id !== operationId && (old.kind !== feature.kind ||
        'edgeIds' in feature && JSON.stringify(feature.edgeIds) !== JSON.stringify('edgeIds' in old ? old.edgeIds : undefined) ||
        'selectedFaceIds' in feature && JSON.stringify(feature.selectedFaceIds) !== JSON.stringify('selectedFaceIds' in old ? old.selectedFaceIds : undefined)))
      throw new Error('Batched parameter edits cannot change feature kinds or explicit boundary selectors.');
  }
  const profile = (feature: CadFeature) => feature.kind === 'revolve' || feature.kind === 'extrude' || feature.kind === 'face-split' ? feature.profile :
    feature.kind === 'boolean' && (feature.tool.kind === 'revolve' || feature.tool.kind === 'extrude') ? feature.tool.profile : undefined;
  const area = (points: [number, number][]) => points.reduce((sum, [x, y], i) => {
    const next = points[(i + 1) % points.length]; return sum + x * next[1] - next[0] * y;
  }, 0);
  const sketch = (feature: CadFeature) => feature.kind === 'revolve' || feature.kind === 'extrude' ? feature.sketch :
    feature.kind === 'boolean' && (feature.tool.kind === 'revolve' || feature.tool.kind === 'extrude') ? feature.tool.sketch : undefined;
  const changedProfiles = originals.flatMap((row, i) => {
    const next = replacements.get(row.id); if (!next) return [];
    const oldProfile = profile(row.feature), newProfile = profile(next), oldSketch = sketch(row.feature), newSketch = sketch(next);
    const sketchOrderChanged = oldSketch || newSketch ? !oldSketch || !newSketch ||
      JSON.stringify(sketchContours(oldSketch).map(c => [c.segments.map(s => [s.id, s.kind]), Math.sign(sketchArea(c))])) !==
      JSON.stringify(sketchContours(newSketch).map(c => [c.segments.map(s => [s.id, s.kind]), Math.sign(sketchArea(c))])) : false;
    return sketchOrderChanged || oldProfile && newProfile && (oldProfile.length !== newProfile.length ||
      Math.sign(area(oldProfile)) !== Math.sign(area(newProfile)) ||
      newProfile.some((point, i) => oldProfile.some((old, j) => i !== j && point[0] === old[0] && point[1] === old[1]))) ? [i] : [];
  });
  const profileOrderChanged = changedProfiles.length > 0;
  const forcedRepairs = profileOrderChanged ? originals.filter((h, i) =>
    changedProfiles.some(index => index < i) && ('edgeIds' in h.feature || 'selectedFaceIds' in h.feature)).map(h => h.id) : undefined;
  for (const row of originals) if (replacements.has(row.id)) row.feature = cloneDocument(replacements.get(row.id)!);
  if ('edgeIds' in replacement) originals[index].references = replacement.edgeIds.map(edgeId => {
    const reference = previous?.topology?.edges.find(r => r.edgeId === edgeId);
    if (!reference) throw new Error(`Feature ${operationId}: choose edge references from its original upstream snapshot; use explicit repair for a staged replacement.`);
    return cloneDocument(reference);
  });
  else delete originals[index].references;
  const display = previous ? (await runCadJob({ id: previous.topology!.faces[0].id.split(':face:')[0],
    brep: previous.brep, inputTopology: previous.topology, tolerance: existing.source.tolerance }, signal, options)).display : undefined;
  if ('selectedFaceIds' in replacement) originals[index].faceReferences = faceReferences(previous?.topology, replacement.selectedFaceIds, display!);
  else delete originals[index].faceReferences;
  return replay({ project, objectId, originals, history: cloneDocument(originals.slice(0, index)), index, display, tolerance: existing.source.tolerance, forcedRepairs,
    profileOrderChanged }, signal, undefined, options);
}

export async function prepareCadRepair(project: Project, objectId: string, repairToken: string, edgeIds: string[], signal?: AbortSignal): Promise<PreparedCad> {
  edgeIds = [...edgeIds];
  const state = repairs.get(repairToken);
  if (!state || state.objectId !== objectId) throw new Error('Unknown or expired CAD repair token.');
  if (state.project !== project) { repairs.delete(repairToken); throw new Error('STALE: document changed during CAD reference repair. Rebuild again.'); }
  target(project, objectId);
  geometryProtected(project, objectId);
  repairs.delete(repairToken);
  const working = { ...state, history: cloneDocument(state.history), originals: cloneDocument(state.originals) };
  try { return await replay(working, signal, edgeIds); }
  catch (error) {
    if (!(error instanceof CadRepairRequired)) {
      if (repairs.size >= 8) repairs.delete(repairs.keys().next().value!);
      repairs.set(repairToken, state);
    }
    throw error;
  }
}

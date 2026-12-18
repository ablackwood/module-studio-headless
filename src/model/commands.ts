import { Matrix4 } from 'three';
import { remapCadTopology } from '../cad/identity';
import { imageLabelTransform, imageReferenceStatus, isImagePlane, reframeImagePlacement } from './placedImages';
import { imageLabelInput, type ImageLabel } from './placedImagesSchema';
import type { GeometrySource, PointGridOptions, PresetName, PrimitiveSource, Project, SceneObject } from './types';
import { cloneDocument, createMaterial, createObject, identity, insertObject, newId, objectById, subtreeIds, unlockedObjectById } from './helpers';
import { decomposePlacement, worldMatrix } from './transforms';
import { createHousingShell, DEFAULT_HOUSING, DEFAULT_POINT_GRID, housingSignature, normalizePointGrid, prepareHousingResize } from './connectorHousing';
import { jointMotionMatrix } from './joints';
import { closedMechanisms, remapMechanism } from './mechanisms';
import { createCoolantPort } from './coolantPorts';
import { refreshSolidFingerprints } from '../solid/source';
import { sourceGraphIds } from './source-usage';
import { sketchPrimitives } from './sketchGeometry';
import { collectEngineering } from './engineeringReuse';
import { remapMorphTargetVertices } from './morphTargetData';

function editable(project: Project, id: string): SceneObject {
  const object = objectById(project, id);
  if (object.locked) throw new Error(`"${object.name}" is locked. Unlock it first.`);
  return object;
}
function editableParent(project: Project, id: string): SceneObject {
  const parent = editable(project, id);
  if (parent.kind === 'mesh') throw new Error('Mesh nodes are leaf geometry and cannot parent children. Use a module, assembly or connector parent.');
  return parent;
}
export function addContainer(project: Project, kind: 'module' | 'assembly', parentId?: string): string {
  if (parentId !== undefined) { unlockedObjectById(project, parentId); editableParent(project, parentId); }
  const object = createObject(kind, kind === 'module' ? 'Component' : 'Assembly', parentId ?? null);
  if (kind === 'module' || parentId === undefined) object.module = { moduleDefinitionId: newId() };
  insertObject(project, object);
  return object.id;
}
function defaultMaterial(project: Project, name: string, color: string, metalness = 0): string {
  const material = createMaterial(name, color, metalness);
  const { id: _id, ...definition } = material;
  const existing = Object.values(project.materialsById).find(candidate => {
    const { id: _candidateId, ...properties } = candidate;
    return JSON.stringify(properties) === JSON.stringify(definition);
  });
  if (existing) return existing.id;
  project.materialsById[material.id] = material;
  return material.id;
}
function addMesh(project: Project, parentId: string | null, name: string, primitive: PrimitiveSource['primitive'], dimensions: PrimitiveSource['dimensions'], materialId: string): SceneObject {
  const object = createObject('mesh', name, parentId);
  const source: PrimitiveSource = { id: newId(), type: 'primitive', primitive, dimensions };
  if (primitive === 'roundedBox') { source.radius = Math.min(...dimensions) * 0.15; source.cornerSegments = 2; }
  if (primitive === 'cylinder') source.segments = 12;
  if (primitive === 'cone') source.segments = 24;
  if (primitive === 'sphere') source.segments = 16;
  if (primitive === 'torus') source.segments = 24;
  if (primitive === 'profile') source.profile = [[0, 0], [1, 0], [1, 0.35], [0.35, 0.35], [0.35, 1], [0, 1]];
  const existing = Object.values(project.geometrySourcesById).find(candidate => candidate.type === 'primitive' &&
    candidate.primitive === primitive && candidate.dimensions.every((value, index) => value === dimensions[index]) &&
    candidate.radius === source.radius && candidate.segments === source.segments && candidate.cornerSegments === source.cornerSegments && JSON.stringify(candidate.profile) === JSON.stringify(source.profile));
  if (!existing) project.geometrySourcesById[source.id] = source;
  object.sourceId = existing?.id ?? source.id; object.materialId = materialId;
  insertObject(project, object);
  return object;
}
export function addPreset(project: Project, preset: PresetName, parentId?: string): string {
  if (!['enclosure', 'connector', 'coolantPort', 'tab', 'fins', 'fastener', 'box', 'roundedBox', 'cylinder', 'cone', 'sphere', 'torus', 'plane', 'profile'].includes(preset)) throw new Error(`Unsupported preset: ${preset}.`);
  if (parentId !== undefined) editableParent(project, parentId);
  const parent = parentId ?? null;
  const metal = preset === 'fastener' || preset === 'coolantPort';
  const materialId = defaultMaterial(project, preset === 'connector' ? 'Connector blue plastic' : metal ? 'Bare metal' : 'Dark painted enclosure',
    preset === 'connector' ? '#357bb8' : metal ? '#9ea5ad' : '#30343b', metal ? 0.8 : 0);
  if (preset === 'coolantPort') return createCoolantPort(project, parent, materialId);
  if (preset === 'enclosure') {
    const module = createObject('module', 'Electronic module', parent);
    module.module = { moduleDefinitionId: newId(), description: 'Approximate electronic module; meters, Y-up, +Z front.' };
    insertObject(project, module);
    addMesh(project, module.id, 'Rounded enclosure', 'roundedBox', [0.16, 0.1, 0.035], materialId);
    return module.id;
  }
  if (preset === 'connector') {
    const connector = createObject('connector', 'Connector', parent);
    connector.connector = { connectorId: newId(), designation: 'J1', connectionOrigin: { position: [0, 0, 0.0075], rotation: [0, 0, 0, 1] }, connectionPoints: [] };
    insertObject(project, connector);
    const housing = createObject('mesh', 'Connector housing', connector.id);
    const source = createHousingShell(DEFAULT_HOUSING.nominalDimensions, DEFAULT_HOUSING.wallThickness);
    project.geometrySourcesById[source.id] = source;
    housing.sourceId = source.id; housing.materialId = materialId;
    housing.connectorHousing = { ...cloneDocument(DEFAULT_HOUSING), shapeSignature: housingSignature(source) };
    insertObject(project, housing);
    generatePointGrid(project, connector.id, DEFAULT_POINT_GRID);
    return connector.id;
  }
  if (preset === 'fins') {
    const assembly = createObject('assembly', 'Heat-sink fins', parent);
    if (parent === null) assembly.module = { moduleDefinitionId: newId() };
    insertObject(project, assembly);
    for (let i = 0; i < 6; i++) {
      const fin = addMesh(project, assembly.id, `Fin ${i + 1}`, 'box', [0.003, 0.065, 0.012], materialId);
      fin.transform.position[0] = (i - 2.5) * 0.009;
    }
    return assembly.id;
  }
  const primitive = preset === 'tab' ? 'roundedBox' : preset === 'fastener' ? 'cylinder' : preset;
  const dimensions: PrimitiveSource['dimensions'] = preset === 'tab' ? [0.025, 0.016, 0.004] : preset === 'fastener' ? [0.008, 0.004, 0.008] :
    preset === 'sphere' ? [.03, .03, .03] : preset === 'torus' ? [.04, .04, .01] : preset === 'cone' ? [.04, .03, .02] : preset === 'plane' ? [0.05, 0.03, 0.001] : [0.04, 0.03, 0.025];
  const object = addMesh(project, parent, preset === 'tab' ? 'Mounting tab (solid)' : preset === 'fastener' ? 'Fastener marker' : preset, primitive, dimensions, materialId);
  if (preset === 'fastener') object.transform.rotation = [Math.SQRT1_2, 0, 0, Math.SQRT1_2];
  return object.id;
}

export function duplicateObject(project: Project, id: string): string {
  const root = editable(project, id), ids = subtreeIds(project, id);
  const mechanisms = closedMechanisms(project, new Set(ids));
  const objectIds = new Map(ids.map(old => [old, newId()]));
  const copies = ids.map(old => {
    const copy = cloneDocument(project.objectsById[old]);
    copy.id = objectIds.get(old)!;
    copy.parentId = old === id ? root.parentId : objectIds.get(copy.parentId!)!;
    copy.childIds = copy.childIds.map(child => objectIds.get(child)!);
    if (old === id && root.kind === 'mesh') delete copy.connectorHousing;
    if (copy.module) copy.module.moduleDefinitionId = newId();
    if (copy.connector) {
      copy.connector.connectorId = newId();
      for (const point of copy.connector.connectionPoints) {
        point.pointId = newId();
        if (point.physicalObjectId && objectIds.has(point.physicalObjectId)) point.physicalObjectId = objectIds.get(point.physicalObjectId)!;
      }
    }
    if (copy.skin) {
      copy.skin.jointIds = copy.skin.jointIds.map(jointId => objectIds.get(jointId) ?? jointId);
      if (copy.skin.skeletonRootId) copy.skin.skeletonRootId = objectIds.get(copy.skin.skeletonRootId) ?? copy.skin.skeletonRootId;
    }
    if (copy.imagePlacement) {
      const placement = copy.imagePlacement.placement;
      if (placement.ownerId) placement.ownerId = objectIds.get(placement.ownerId) ?? placement.ownerId;
      if (placement.faceReference) placement.faceReference.objectId = objectIds.get(placement.faceReference.objectId) ?? placement.faceReference.objectId;
    }
    return copy;
  });
  copies[0].name += ' copy';
  if (root.kind === 'bone' && root.parentId && project.objectsById[root.parentId]?.kind === 'bone') {
    for (let i = 1; i < copies.length; i++) {
      if (copies[i].kind === 'bone') copies[i].name += ' copy';
    }
  }
  for (const copy of copies) project.objectsById[copy.id] = copy;
  for (const clip of Object.values(project.characterClipsById ?? {})) {
    if (!objectIds.has(clip.skeletonRootId)) continue;
    const copiedClip = cloneDocument(clip);
    copiedClip.id = newId();
    copiedClip.skeletonRootId = objectIds.get(clip.skeletonRootId)!;
    copiedClip.tracks = Object.fromEntries(
      Object.entries(clip.tracks).map(([boneId, track]) => [objectIds.get(boneId) ?? boneId, cloneDocument(track)]),
    );
    (project.characterClipsById ??= {})[copiedClip.id] = copiedClip;
  }
  for (const canvas of Object.values(project.referenceCanvasesById ?? {})) {
    if (!canvas.placement.ownerId || !objectIds.has(canvas.placement.ownerId)) continue;
    const copy = cloneDocument(canvas); copy.id = newId(); copy.placement.ownerId = objectIds.get(canvas.placement.ownerId)!;
    if (copy.placement.faceReference) copy.placement.faceReference.objectId = objectIds.get(copy.placement.faceReference.objectId) ?? copy.placement.faceReference.objectId;
    project.referenceCanvasesById![copy.id] = copy;
  }
  const siblings = root.parentId === null ? project.rootObjectIds : objectById(project, root.parentId).childIds;
  siblings.splice(siblings.indexOf(id) + 1, 0, copies[0].id);
  for (const mechanism of mechanisms) {
    const copy = remapMechanism(mechanism, objectIds);
    project.mechanismsById[copy.id] = copy;
  }
  if (project.engineering) project.engineering.bindings.push(...project.engineering.bindings.filter(binding => objectIds.has(binding.objectId))
    .map(binding => ({ ...cloneDocument(binding), id: newId(), objectId: objectIds.get(binding.objectId)! })));
  return copies[0].id;
}

export function deleteObject(project: Project, id: string): void {
  const object = editable(project, id), removed = new Set(subtreeIds(project, id));
  const ownedSketches = Object.values(project.sketchesById).filter(sketch => sketch.ownerId && removed.has(sketch.ownerId));
  for (const sketch of ownedSketches) {
    for (const other of Object.values(project.objectsById)) if (!removed.has(other.id) && other.sourceId) {
      for (const sourceId of sourceGraphIds(project, other.sourceId)) {
        const source = project.geometrySourcesById[sourceId];
        if (source.type === 'cad' && source.history.some(row => sketchPrimitives(row.feature).some(primitive => primitive.sketchId === sketch.id)))
          throw new Error('This component owns a sketch used by another body or retained construction. Make that dependent profile independent before deleting its owner.');
      }
    }
  }
  const mechanisms = closedMechanisms(project, removed);
  const engineering = collectEngineering(project, { objectsById: Object.fromEntries(Object.entries(project.objectsById).filter(([id]) => !removed.has(id))),
    geometrySourcesById: project.geometrySourcesById,
    sketchesById: Object.fromEntries(Object.entries(project.sketchesById).filter(([, sketch]) => !sketch.ownerId || !removed.has(sketch.ownerId))) }, true);
  const siblings = object.parentId === null ? project.rootObjectIds : objectById(project, object.parentId).childIds;
  siblings.splice(siblings.indexOf(id), 1);
  for (const removedId of removed) delete project.objectsById[removedId];
  for (const canvas of Object.values(project.referenceCanvasesById ?? {}))
    if (canvas.placement.ownerId && removed.has(canvas.placement.ownerId)) delete project.referenceCanvasesById![canvas.id];
  for (const clip of Object.values(project.characterClipsById ?? {})) {
    if (removed.has(clip.skeletonRootId)) delete project.characterClipsById![clip.id];
    else {
      for (const boneId of Object.keys(clip.tracks)) {
        if (removed.has(boneId)) delete clip.tracks[boneId];
      }
    }
  }
  for (const sketch of ownedSketches) delete project.sketchesById[sketch.id];
  for (const mechanism of mechanisms) delete project.mechanismsById[mechanism.id];
  if (engineering) project.engineering = engineering;
  // A deleted physical representation must not delete the durable logical point.
  for (const node of Object.values(project.objectsById)) {
    for (const point of node.connector?.connectionPoints ?? []) {
      if (point.physicalObjectId && removed.has(point.physicalObjectId)) delete point.physicalObjectId;
    }
  }
}

function checkReparent(project: Project, object: SceneObject, parentId: string | null) {
  if (parentId !== null) editableParent(project, parentId);
  const subtree = subtreeIds(project, object.id);
  closedMechanisms(project, new Set(subtree));
  if (parentId !== null && subtree.includes(parentId)) throw new Error('Cannot parent an object to itself or its descendant.');
}

function moveToParent(project: Project, object: SceneObject, parentId: string | null) {
  const oldSiblings = object.parentId === null ? project.rootObjectIds : objectById(project, object.parentId).childIds;
  const newSiblings = parentId === null ? project.rootObjectIds : objectById(project, parentId).childIds;
  oldSiblings.splice(oldSiblings.indexOf(object.id), 1);
  newSiblings.push(object.id);
  object.parentId = parentId;
}

export function reparentObject(project: Project, id: string, parentId: string | null): void {
  const object = editable(project, id);
  if (parentId === object.parentId) {
    if (parentId !== null) editableParent(project, parentId);
    return;
  }
  checkReparent(project, object, parentId);
  const parentWorld = parentId === null ? new Matrix4() : worldMatrix(project, parentId);
  if (Math.abs(parentWorld.determinant()) < Number.MIN_VALUE || !parentWorld.elements.every(Number.isFinite)) throw new Error('New parent has a non-invertible transform.');
  const placement = parentWorld.clone().invert().multiply(worldMatrix(project, id));
  if (object.joint) placement.multiply(jointMotionMatrix(object.joint).invert());
  const transform = decomposePlacement(placement, object.kind);
  if (object.imagePlacement) object.imagePlacement.placement = reframeImagePlacement(project, object.imagePlacement.placement, parentId);
  moveToParent(project, object, parentId); object.transform = transform;
  delete object.connectorHousing;
}

export function editImageLabel(project: Project, id: string, name: string, assetId: string, input: ImageLabel, rebuildPlane = false): void {
  const object = unlockedObjectById(project, id), label = imageLabelInput.parse(input);
  const { placement } = label, previous = object.imagePlacement;
  if (!previous || previous.kind !== label.kind || object.kind !== 'mesh' || object.childIds.length) throw new Error('Select an existing label or decal mesh.');
  if (object.skin) throw new Error('Unbind this mesh before editing its label placement.');
  if (!name.trim() || name.trim().length > 100) throw new Error('Use an image name of 1–100 characters.');
  if (!Object.hasOwn(project.assetsById, assetId)) throw new Error('Choose an existing image.');
  if (placement.ownerId) unlockedObjectById(project, placement.ownerId);
  if (placement.ownerId !== object.parentId) checkReparent(project, object, placement.ownerId);
  const reference = placement.faceReference;
  if (reference) {
    if (reference.objectId === id) throw new Error('An image cannot attach to its own geometry.');
    if (JSON.stringify(reference) !== JSON.stringify(previous.placement.faceReference)) {
      const stale = imageReferenceStatus(project, placement);
      if (stale) throw new Error(stale);
    }
  }
  const source = project.geometrySourcesById[object.sourceId ?? ''];
  const plane = isImagePlane(source);
  if (!plane && !rebuildPlane) throw new Error('This label has edited geometry. Explicitly approve rebuilding its plane before applying.');
  if (!plane && (source?.type === 'cad' || source?.type === 'editableMesh' && source.morphTargets?.length)) {
    throw new Error('A CAD or morph-target body cannot be rebuilt as a label plane.');
  }
  const transform = imageLabelTransform(placement, object.transform.scale);
  if (!plane || placement.size.some((size, axis) => size !== source.dimensions[axis])) {
    const sourceId = newId();
    project.geometrySourcesById[sourceId] = { id: sourceId, type: 'primitive', primitive: 'plane',
      dimensions: [...placement.size, plane ? source.dimensions[2] : .0001] };
    object.sourceId = sourceId;
  }
  const current = project.materialsById[object.materialId ?? ''];
  if (!current || current.baseColorAssetId !== assetId) {
    const material = current ? { ...cloneDocument(current), id: newId() } : createMaterial('Image label', '#ffffff', 0);
    material.baseColorAssetId = assetId;
    material.alphaMode = 'blend';
    project.materialsById[material.id] = material; object.materialId = material.id;
  }
  if (placement.ownerId !== object.parentId) moveToParent(project, object, placement.ownerId);
  object.name = name.trim(); object.transform = transform; object.imagePlacement = label;
}

export function groupObjects(project: Project, ids: string[]): string {
  const unique = [...new Set(ids)];
  if (unique.length === 0) throw new Error('Select at least one object to group.');
  const objects = unique.map(id => editable(project, id)), parentId = objects[0].parentId;
  if (objects.some(object => object.parentId !== parentId)) throw new Error('Group objects that share the same parent. Reparent them first.');
  for (const object of objects) closedMechanisms(project, new Set(subtreeIds(project, object.id)));
  const assembly = createObject('assembly', 'Assembly', parentId);
  if (parentId === null) assembly.module = { moduleDefinitionId: newId() };
  assembly.transform.position = [0, 1, 2].map(axis => objects.reduce((sum, object) => sum + object.transform.position[axis], 0) / objects.length) as [number, number, number];
  insertObject(project, assembly);
  for (const object of objects) reparentObject(project, object.id, assembly.id);
  const siblings = parentId === null ? project.rootObjectIds : objectById(project, parentId).childIds;
  const index = siblings.indexOf(assembly.id);
  siblings.splice(index, 1);
  siblings.push(assembly.id);
  return assembly.id;
}

export function ungroupObject(project: Project, id: string): void {
  const assembly = editable(project, id);
  if (assembly.kind !== 'assembly') throw new Error('Only assembly groups can be ungrouped; module and connector identities must be preserved.');
  closedMechanisms(project, new Set([id]));
  for (const canvas of Object.values(project.referenceCanvasesById ?? {}))
    if (canvas.placement.ownerId === id) canvas.placement = reframeImagePlacement(project, canvas.placement, assembly.parentId);
  for (const child of assembly.childIds) closedMechanisms(project, new Set(subtreeIds(project, child)));
  for (const child of [...assembly.childIds]) reparentObject(project, child, assembly.parentId);
  deleteObject(project, id);
}

export function makeUnique(project: Project, id: string, scope: 'all' | 'geometry' | 'material' = 'all'): void {
  if (!['all', 'geometry', 'material'].includes(scope)) throw new Error('Choose geometry, material or all resources to make unique.');
  const ids = subtreeIds(project, id);
  for (const objectId of ids) unlockedObjectById(project, objectId);
  const sourceIds = new Map<string, string>(), materialIds = new Map<string, string>();
  const vertexIdsBySource = new Map<string, Map<string, string>>();
  const uniqueMaterial = (old: string): string => {
    if (scope === 'geometry') return old;
    if (materialIds.has(old)) return materialIds.get(old)!;
    const original = project.materialsById[old];
    if (!original) throw new Error(`Missing material "${old}".`);
    const material = cloneDocument(original); material.id = newId(); material.name += ' (unique)';
    materialIds.set(old, material.id); project.materialsById[material.id] = material;
    return material.id;
  };
  const uniqueSource = (old: string): string => {
    if (sourceIds.has(old)) return sourceIds.get(old)!;
    const original = project.geometrySourcesById[old];
    if (!original) throw new Error(`Missing geometry source "${old}".`);
    const source: GeometrySource = cloneDocument(original); source.id = newId();
    if (source.type === 'cad') {
      remapCadTopology(source);
      source.faceAppearance?.forEach(a => { a.materialId = uniqueMaterial(a.materialId); });
      source.appearanceDiagnostics?.forEach(a => { if (project.materialsById[a.materialId]) a.materialId = uniqueMaterial(a.materialId); });
    }
    sourceIds.set(old, source.id); project.geometrySourcesById[source.id] = source;
    if (source.type === 'boolean') {
      source.baseSourceId = uniqueSource(source.baseSourceId); source.cutterSourceId = uniqueSource(source.cutterSourceId);
      if (source.cutMaterialId) source.cutMaterialId = uniqueMaterial(source.cutMaterialId);
    } else if (source.type === 'solidBoolean') {
      source.targetSourceId = uniqueSource(source.targetSourceId);
      source.tools.forEach(tool => {
        tool.sourceId = uniqueSource(tool.sourceId);
        if (tool.materialId) tool.materialId = uniqueMaterial(tool.materialId);
      });
      if (source.targetMaterialId) source.targetMaterialId = uniqueMaterial(source.targetMaterialId);
      if (source.generatedMaterialId) source.generatedMaterialId = uniqueMaterial(source.generatedMaterialId);
      source.materialSnapshots = Object.fromEntries(Object.entries(source.materialSnapshots).map(([original, snapshot]) =>
        [uniqueMaterial(original), uniqueMaterial(snapshot)]));
      source.evaluated.id = `${source.id}:mesh`;
      source.evaluated.faces.forEach(face => { if (face.materialId) face.materialId = uniqueMaterial(face.materialId); });
      refreshSolidFingerprints(source, project.geometrySourcesById);
    } else if (source.type === 'editableMesh') {
      const vertexIds = new Map(source.vertices.map(vertex => [vertex.id, newId()]));
      vertexIdsBySource.set(old, vertexIds);
      source.vertices.forEach(vertex => { vertex.id = vertexIds.get(vertex.id)!; });
      source.faces.forEach(face => {
        face.id = newId(); face.vertexIds = face.vertexIds.map(vertex => vertexIds.get(vertex)!);
        if (face.materialId) face.materialId = uniqueMaterial(face.materialId);
      });
      source.edges.forEach(edge => {
        edge.id = newId();
        edge.vertexIds = [vertexIds.get(edge.vertexIds[0])!, vertexIds.get(edge.vertexIds[1])!];
      });
      remapMorphTargetVertices(source, vertexIds);
    }
    return source.id;
  };
  for (const objectId of ids) {
    const object = project.objectsById[objectId];
    if (object.sourceId && scope !== 'material') {
      const sourceId = object.sourceId;
      object.sourceId = uniqueSource(sourceId);
      if (object.skin) {
        const vertices = vertexIdsBySource.get(sourceId);
        if (!vertices) throw new Error('Only editable mesh sources can carry skin bindings.');
        object.skin.vertices = object.skin.vertices.map(vertex => ({ ...vertex, vertexId: vertices.get(vertex.vertexId)! }));
      }
    }
    if (object.materialId && scope !== 'geometry') object.materialId = uniqueMaterial(object.materialId);
  }
}

export function generatePointGrid(project: Project, connectorObjectId: string, options: PointGridOptions): { removedPointIds: string[] } {
  const object = editable(project, connectorObjectId), connector = object.connector;
  if (object.kind !== 'connector' || !connector) throw new Error('Select a connector to generate logical connection points.');
  if (connector.connectionType === 'coolant') throw new Error('Coolant ports have one hose exit and no electrical cavities.');
  options = normalizePointGrid(options);
  const count = options.pinCount ?? options.rows * options.columns;
  const byLabel = new Map<string, typeof connector.connectionPoints>();
  for (const point of connector.connectionPoints) {
    const list = byLabel.get(point.cavityLabel) ?? []; list.push(point); byLabel.set(point.cavityLabel, list);
  }
  const retained = new Set<string>(), points: typeof connector.connectionPoints = [];
  const activeRows = Math.min(options.rows, count);
  for (let index = 0; index < count; index++) {
    const row = options.ordering === 'row' ? Math.floor(index / options.columns) : index % options.rows;
    const column = options.ordering === 'row' ? index % options.columns : Math.floor(index / options.rows);
    const cavityLabel = String(options.startNumber + index), previous = byLabel.get(cavityLabel)?.shift();
    const point = previous ? cloneDocument(previous) : { pointId: newId(), cavityLabel, position: [0, 0, 0] as [number, number, number], rotation: identity().rotation };
    const usedRows = options.ordering === 'row' ? Math.ceil(count / options.columns) : activeRows;
    point.position = [(column - (options.columns - 1) / 2) * options.spacingX * (options.axisSigns?.[0] ?? 1),
      (row - (usedRows - 1) / 2) * options.spacingY * (options.axisSigns?.[1] ?? 1), options.positionZ];
    if (!point.position.every(Number.isFinite)) throw new Error('Grid positions exceed the finite coordinate range.');
    retained.add(point.pointId); points.push(point);
  }
  const removedPointIds = connector.connectionPoints.filter(point => !retained.has(point.pointId)).map(point => point.pointId);
  const publishHousing = prepareHousingResize(project, connectorObjectId, points);
  publishHousing();
  connector.connectionPoints = points; connector.cavityCount = points.length;
  object.pointGrid = cloneDocument(options);
  return { removedPointIds };
}

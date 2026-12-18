import { createProject } from './document';
import { remapCadTopology } from '../cad/identity';
import { cloneDocument, newId, objectById, subtreeIds, unlockedObjectById } from './helpers';
import { sourceGraphIds } from './source-usage';
import { decomposePlacement, worldMatrix } from './transforms';
import { validateProject } from './validation';
import { jointMotionMatrix } from './joints';
import type { Project } from './types';
import { closedMechanisms, remapMechanism } from './mechanisms';
import { refreshSolidGraph } from '../solid/source';
import { sketchPrimitives } from './sketchGeometry';
import { sketchOwner } from './sketches';
import { collectEngineering, remapImportedEngineering } from './engineeringReuse';
import { imageSourceFingerprint, reframeImagePlacement } from './placedImages';
import { evaluatePrimitiveMesh } from '../topology/procedural';
import { remapMorphTargetVertices } from './morphTargetData';

function checked(project: Project): void {
  const issues = validateProject(project);
  if (issues.length) throw new Error(`Invalid component project: ${issues.slice(0, 12).map(issue => issue.message).join('; ')}`);
}

/** Copy only authored subtree data and its transitive resource closure. */
function collect(project: Project, roots: string[]): Project {
  const result = createProject();
  result.name = project.name;
  result.rootObjectIds = [...roots];
  const objects = new Set(roots.flatMap(id => subtreeIds(project, id)));
  for (const mechanism of closedMechanisms(project, objects)) result.mechanismsById[mechanism.id] = cloneDocument(mechanism);
  for (const id of objects) {
    const skin = project.objectsById[id].skin;
    if (skin?.jointIds.some(jointId => !objects.has(jointId)) || (skin?.skeletonRootId && !objects.has(skin.skeletonRootId))) {
      throw new Error('Extract the bound mesh together with all of its ancestor skin joints and skeleton bones, or clear its skin first.');
    }
  }
  for (const clip of Object.values(project.characterClipsById ?? {})) {
    if (objects.has(clip.skeletonRootId)) {
      (result.characterClipsById ??= {})[clip.id] = cloneDocument(clip);
    }
  }
  const sources = new Set<string>(), materials = new Set<string>(), assets = new Set<string>();
  for (const id of objects) {
    const object = cloneDocument(objectById(project, id));
    if (roots.includes(id)) { object.parentId = null; delete object.connectorHousing; }
    for (const point of object.connector?.connectionPoints ?? []) {
      if (point.physicalObjectId !== undefined && !objects.has(point.physicalObjectId)) delete point.physicalObjectId;
    }
    result.objectsById[id] = object;
    if (object.sourceId !== undefined) {
      for (const sourceId of sourceGraphIds(project, object.sourceId)) sources.add(sourceId);
    }
    if (object.materialId !== undefined) materials.add(object.materialId);
  }
  for (const id of sources) {
    const source = cloneDocument(project.geometrySourcesById[id]);
    result.geometrySourcesById[id] = source;
    if (source.type === 'boolean' && source.cutMaterialId !== undefined) materials.add(source.cutMaterialId);
    if (source.type === 'solidBoolean') {
      [source.targetMaterialId, source.generatedMaterialId, ...source.tools.map(tool => tool.materialId),
        ...source.evaluated.faces.map(face => face.materialId), ...Object.keys(source.materialSnapshots),
        ...Object.values(source.materialSnapshots)].forEach(id => { if (id) materials.add(id); });
    }
    if (source.type === 'editableMesh') {
      for (const face of source.faces) if (face.materialId !== undefined) materials.add(face.materialId);
    }
    if (source.type === 'cad') {
      source.faceAppearance?.forEach(a => materials.add(a.materialId));
      source.appearanceDiagnostics?.forEach(a => { if (project.materialsById[a.materialId]) materials.add(a.materialId); });
    }
  }
  const sketchIds = new Set(Object.values(result.geometrySourcesById).flatMap(source => source.type === 'cad'
    ? source.history.flatMap(row => sketchPrimitives(row.feature).flatMap(p => p.sketchId ? [p.sketchId] : [])) : []));
  const wholeProject = roots.length === project.rootObjectIds.length && project.rootObjectIds.every(id => roots.includes(id));
  for (const canvas of Object.values(project.referenceCanvasesById ?? {})) {
    if (!(canvas.placement.ownerId ? objects.has(canvas.placement.ownerId) : wholeProject)) continue;
    (result.referenceCanvasesById ??= {})[canvas.id] = cloneDocument(canvas);
    assets.add(canvas.assetId);
  }
  for (const sketch of Object.values(project.sketchesById)) {
    if (!sketchIds.has(sketch.id) && !(sketch.ownerId ? objects.has(sketch.ownerId) : wholeProject)) continue;
    if (sketch.ownerId && !objects.has(sketch.ownerId)) throw new Error('A sketch dependency belongs to another component. Include its owner or make an independent project-owned sketch copy before extraction.');
    result.sketchesById[sketch.id] = cloneDocument(sketch);
  }
  result.engineering = collectEngineering(project, result, wholeProject);
  for (const id of materials) {
    const material = cloneDocument(project.materialsById[id]);
    result.materialsById[id] = material;
    for (const assetId of [material.baseColorAssetId, material.normalAssetId]) {
      if (assetId !== undefined) assets.add(assetId);
    }
  }
  for (const id of assets) {
    const asset = project.assetsById[id];
    result.assetsById[id] = { ...asset, data: new Uint8Array(asset.data) };
  }
  return result;
}

/**
 * The extracted root has its original WORLD placement, without a synthetic wrapper.
 * Ancestor visibility/export/lock gates are folded into that root before detaching.
 * External optional physicalObjectId references are stripped, never their logical
 * point or pointId. Reference images, UI helpers and unreachable resources are omitted.
 */
export function extractComponentProject(project: Project, rootId: string): Project {
  checked(project);
  const root = objectById(project, rootId);
  const component = collect(project, [rootId]);
  component.name = root.name.trim() || 'Component';
  const extracted = component.objectsById[rootId];
  const placement = worldMatrix(project, rootId);
  if (root.joint) placement.multiply(jointMotionMatrix(root.joint).invert());
  extracted.transform = decomposePlacement(placement, root.kind);
  let ancestorId = root.parentId;
  while (ancestorId !== null) {
    const ancestor = objectById(project, ancestorId);
    extracted.visible &&= ancestor.visible;
    extracted.exportIncluded &&= ancestor.exportIncluded;
    extracted.locked ||= ancestor.locked;
    ancestorId = ancestor.parentId;
  }
  checked(component);
  return component;
}

function reserveIds(project: Project, reserved: Set<string>): void {
  reserved.add(project.id);
  for (const parameter of Object.values(project.engineering?.parametersById ?? {})) reserved.add(parameter.id);
  project.engineering?.bindings.forEach(binding => reserved.add(binding.id));
  Object.keys(project.referenceCanvasesById ?? {}).forEach(id => reserved.add(id));
  Object.keys(project.characterClipsById ?? {}).forEach(id => reserved.add(id));
  for (const definition of Object.values(project.mechanismsById)) {
    for (const entry of [...definition.controls, ...definition.anchors, ...definition.constraints, ...definition.groups,
      ...definition.poses, ...definition.actions, ...definition.clearance]) reserved.add(entry.id);
  }
  for (const map of [project.objectsById, project.geometrySourcesById, project.materialsById, project.assetsById, project.mechanismsById, project.sketchesById]) {
    for (const id of Object.keys(map)) reserved.add(id);
  }
  for (const object of Object.values(project.objectsById)) {
    if (object.module) reserved.add(object.module.moduleDefinitionId);
    if (object.connector) {
      reserved.add(object.connector.connectorId);
      for (const point of object.connector.connectionPoints) reserved.add(point.pointId);
    }
  }
  for (const source of Object.values(project.geometrySourcesById)) {
    const mesh = source.type === 'editableMesh' ? source : source.type === 'solidBoolean' ? source.evaluated : undefined;
    if (!mesh) continue;
    reserved.add(mesh.id);
    for (const element of [...mesh.vertices, ...mesh.edges, ...mesh.faces]) reserved.add(element.id);
  }
}

/**
 * Merge (never Open/replace) inside EditorStore.execute. Each component root's
 * stored transform becomes TARGET-PARENT-LOCAL, not world-preserving reparenting.
 * Every imported identity is fresh; sharing inside the package remains sharing.
 * Parent gates remain authoritative. Unreferenced resources/reference images
 * are intentionally not imported. Inputs other than the target draft are untouched.
 */
export function importComponentProject(project: Project, component: Project, parentId?: string): string[] {
  checked(component);
  if (!component.rootObjectIds.length && !Object.keys(component.sketchesById).length && !Object.keys(component.engineering?.parametersById ?? {}).length &&
      !Object.keys(component.referenceCanvasesById ?? {}).length)
    throw new Error('The component has no root objects, completed sketches, parameters or canvases to import.');
  if (parentId !== undefined) {
    const parent = unlockedObjectById(project, parentId);
    if (parent.kind === 'mesh') throw new Error('Mesh nodes cannot parent a component. Choose a module, assembly or connector.');
  }
  const imported = collect(component, component.rootObjectIds);
  const reserved = new Set<string>();
  reserveIds(project, reserved);
  reserveIds(component, reserved);
  const fresh = (): string => {
    for (let attempt = 0; attempt < 100; attempt++) {
      const id = newId();
      if (!reserved.has(id)) { reserved.add(id); return id; }
    }
    throw new Error('Cannot allocate a fresh component ID. Retry the import.');
  };
  const remap = (map: object) => new Map(Object.keys(map).map(id => [id, fresh()]));
  const objectIds = remap(imported.objectsById), sourceIds = remap(imported.geometrySourcesById);
  const materialIds = remap(imported.materialsById), assetIds = remap(imported.assetsById);
  const sketchIds = remap(imported.sketchesById);
  const engineering = remapImportedEngineering(project, imported, objectIds, fresh, sketchOwner(project, parentId));
  const sketches: Project['sketchesById'] = {};
  for (const sketch of Object.values(imported.sketchesById)) {
    sketch.id = sketchIds.get(sketch.id)!;
    sketch.ownerId = sketch.ownerId ? objectIds.get(sketch.ownerId)! : sketchOwner(project, parentId);
    sketches[sketch.id] = sketch;
  }
  const roots = imported.rootObjectIds.map(id => objectIds.get(id)!);
  const objects: Project['objectsById'] = {};
  const skinned = new Map<string, string>();
  for (const object of Object.values(imported.objectsById)) {
    object.id = objectIds.get(object.id)!;
    object.parentId = object.parentId === null ? parentId ?? null : objectIds.get(object.parentId)!;
    object.childIds = object.childIds.map(id => objectIds.get(id)!);
    if (object.sourceId !== undefined) object.sourceId = sourceIds.get(object.sourceId)!;
    if (object.skin) {
      skinned.set(object.id, object.sourceId!);
      object.skin.jointIds = object.skin.jointIds.map(id => objectIds.get(id)!);
      if (object.skin.skeletonRootId) object.skin.skeletonRootId = objectIds.get(object.skin.skeletonRootId)!;
    }
    if (object.materialId !== undefined) object.materialId = materialIds.get(object.materialId)!;
    if (object.module) object.module.moduleDefinitionId = fresh();
    if (object.connector) {
      object.connector.connectorId = fresh();
      for (const point of object.connector.connectionPoints) {
        point.pointId = fresh();
        if (point.physicalObjectId !== undefined) point.physicalObjectId = objectIds.get(point.physicalObjectId)!;
      }
    }
    objects[object.id] = object;
  }
  const sources: Project['geometrySourcesById'] = {};
  const remappedVertices = new Map<string, Map<string, string>>();
  const remappedFaces = new Map<string, Map<string, string>>();
  const imageSourceIds = new Set([
    ...Object.values(imported.referenceCanvasesById ?? {}).map(canvas => canvas.placement.faceReference?.sourceId),
    ...Object.values(objects).map(object => object.imagePlacement?.placement.faceReference?.sourceId),
  ]);
  for (const source of Object.values(imported.geometrySourcesById)) {
    const originalId = source.id;
    const primitiveFaces = source.type === 'primitive' && imageSourceIds.has(source.id) ? evaluatePrimitiveMesh(source).faces.map(face => face.id) : undefined;
    source.id = sourceIds.get(source.id)!;
    if (source.type === 'primitive' && primitiveFaces) {
      const faces = evaluatePrimitiveMesh(source).faces;
      remappedFaces.set(originalId, new Map(primitiveFaces.map((id, i) => [id, faces[i].id])));
    }
    if (source.type === 'cad') {
      const oldFaces = source.display.faces.map(face => face.id);
      remapCadTopology(source);
      remappedFaces.set(originalId, new Map(oldFaces.map((id, i) => [id, source.display.faces[i].id])));
      source.history.forEach(row => sketchPrimitives(row.feature).forEach(p => {
        if (p.sketchId) p.sketchId = sketchIds.get(p.sketchId)!;
      }));
      source.faceAppearance?.forEach(a => { a.materialId = materialIds.get(a.materialId)!; });
      source.appearanceDiagnostics?.forEach(a => { a.materialId = materialIds.get(a.materialId) ?? a.materialId; });
    }
    if (source.type === 'boolean') {
      source.baseSourceId = sourceIds.get(source.baseSourceId)!;
      source.cutterSourceId = sourceIds.get(source.cutterSourceId)!;
      if (source.cutMaterialId !== undefined) source.cutMaterialId = materialIds.get(source.cutMaterialId)!;
    } else if (source.type === 'solidBoolean' || source.type === 'editableMesh') {
      if (source.type === 'solidBoolean') {
        source.targetSourceId = sourceIds.get(source.targetSourceId)!;
        source.tools.forEach(tool => {
          tool.sourceId = sourceIds.get(tool.sourceId)!;
          if (tool.materialId) tool.materialId = materialIds.get(tool.materialId)!;
        });
        if (source.targetMaterialId) source.targetMaterialId = materialIds.get(source.targetMaterialId)!;
        if (source.generatedMaterialId) source.generatedMaterialId = materialIds.get(source.generatedMaterialId)!;
        source.materialSnapshots = Object.fromEntries(Object.entries(source.materialSnapshots).map(([original, snapshot]) =>
          [materialIds.get(original)!, materialIds.get(snapshot)!]));
        source.evaluated.id = `${source.id}:mesh`;
      }
      const mesh = source.type === 'editableMesh' ? source : source.evaluated;
      const vertices = new Map(mesh.vertices.map(vertex => [vertex.id, fresh()]));
      const faces = new Map(mesh.faces.map(face => [face.id, fresh()]));
      remappedFaces.set(originalId, faces);
      remappedVertices.set(source.id, vertices);
      for (const vertex of mesh.vertices) vertex.id = vertices.get(vertex.id)!;
      for (const face of mesh.faces) {
        face.id = faces.get(face.id)!;
        face.vertexIds = face.vertexIds.map(id => vertices.get(id)!);
        if (face.materialId !== undefined) face.materialId = materialIds.get(face.materialId)!;
      }
      for (const edge of mesh.edges) {
        edge.id = fresh();
        edge.vertexIds = [vertices.get(edge.vertexIds[0])!, vertices.get(edge.vertexIds[1])!];
      }
      remapMorphTargetVertices(mesh, vertices);
    }
    sources[source.id] = source;
  }
  refreshSolidGraph(sources);
  for (const [objectId, sourceId] of skinned) {
    const mapping = remappedVertices.get(sourceId);
    if (!mapping) throw new Error('Cannot import a bound mesh without its editable source.');
    objects[objectId].skin!.vertices.forEach(vertex => { vertex.vertexId = mapping.get(vertex.vertexId)!; });
  }
  const materials: Project['materialsById'] = {}, assets: Project['assetsById'] = {};
  const remapPlacement = (placement: import('./placedImagesSchema').ImagePlacement) => {
    if (placement.ownerId === null && parentId) Object.assign(placement, reframeImagePlacement(project, placement, parentId));
    placement.ownerId = placement.ownerId ? objectIds.get(placement.ownerId) ?? parentId ?? null : parentId ?? null;
    const reference = placement.faceReference;
    if (reference) {
      if (!objectIds.has(reference.objectId)) { delete placement.faceReference; return; }
      reference.objectId = objectIds.get(reference.objectId)!;
      const faces = remappedFaces.get(reference.sourceId);
      reference.faceIds = reference.faceIds.map(id => faces?.get(id) ?? id);
      reference.sourceId = sourceIds.get(reference.sourceId) ?? fresh();
      if (sources[reference.sourceId]) reference.sourceFingerprint = imageSourceFingerprint({ geometrySourcesById: sources }, reference.sourceId);
    }
  };
  const canvases: NonNullable<Project['referenceCanvasesById']> = {};
  for (const canvas of Object.values(imported.referenceCanvasesById ?? {})) {
    canvas.id = fresh(); canvas.assetId = assetIds.get(canvas.assetId)!;
    remapPlacement(canvas.placement); canvases[canvas.id] = canvas;
  }
  for (const object of Object.values(objects)) if (object.imagePlacement) remapPlacement(object.imagePlacement.placement);
  const characterClips: NonNullable<Project['characterClipsById']> = {};
  for (const clip of Object.values(imported.characterClipsById ?? {})) {
    clip.id = fresh();
    clip.skeletonRootId = objectIds.get(clip.skeletonRootId)!;
    clip.tracks = Object.fromEntries(
      Object.entries(clip.tracks).map(([boneId, track]) => [objectIds.get(boneId) ?? boneId, track]),
    );
    characterClips[clip.id] = clip;
  }
  const mechanisms: Project['mechanismsById'] = {};
  for (const definition of Object.values(imported.mechanismsById)) {
    const remapped = remapMechanism(definition, objectIds, fresh);
    mechanisms[remapped.id] = remapped;
  }
  for (const material of Object.values(imported.materialsById)) {
    material.id = materialIds.get(material.id)!;
    if (material.baseColorAssetId !== undefined) material.baseColorAssetId = assetIds.get(material.baseColorAssetId)!;
    if (material.normalAssetId !== undefined) material.normalAssetId = assetIds.get(material.normalAssetId)!;
    materials[material.id] = material;
  }
  for (const asset of Object.values(imported.assetsById)) {
    asset.id = assetIds.get(asset.id)!;
    assets[asset.id] = asset;
  }
  // Stage all changes, including the parent's child list, before touching the draft.
  const merged: Project = {
    ...project,
    rootObjectIds: parentId === undefined ? [...project.rootObjectIds, ...roots] : [...project.rootObjectIds],
    objectsById: { ...project.objectsById, ...objects },
    geometrySourcesById: { ...project.geometrySourcesById, ...sources },
    materialsById: { ...project.materialsById, ...materials },
    assetsById: { ...project.assetsById, ...assets },
    mechanismsById: { ...project.mechanismsById, ...mechanisms },
    sketchesById: { ...project.sketchesById, ...sketches },
    ...(engineering ? { engineering } : {}),
    ...(Object.keys(canvases).length ? { referenceCanvasesById: { ...project.referenceCanvasesById, ...canvases } } : {}),
    ...(Object.keys(characterClips).length ? { characterClipsById: { ...project.characterClipsById, ...characterClips } } : {}),
  };
  if (parentId !== undefined) {
    const parent = project.objectsById[parentId];
    merged.objectsById[parentId] = { ...parent, childIds: [...parent.childIds, ...roots] };
  }
  checked(merged);
  Object.assign(project, merged);
  return roots;
}

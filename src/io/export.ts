import { indexExactVertices } from './indexVertices';
import { compactGlb, compressGlb, resourceUsage } from './compactGlb';
import {
  AnimationClip, AnimationMixer, Bone, Box3, BufferGeometry, Group, LoadingManager, Material, Matrix4, Mesh,
  KeyframeTrack, MeshStandardMaterial, Object3D, PropertyBinding, Quaternion, Skeleton, SkinnedMesh, Texture, Vector3,
} from 'three';
import { GLTFExporter, type GLTFExporterPlugin } from 'three/addons/exporters/GLTFExporter.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { compileGeometry, exportFlatShadingPolicy, prepareExportGeometry } from '../geometry/compile';
import { createMaterial } from '../geometry/materials';
import { attachSkinAttributes, createSkinSkeleton } from '../geometry/skinning';
import { attachMorphTargets, sourceMorphTargets } from '../geometry/morphTargets';
import { TINT_REGION_COLORS } from '../model/tintMask';
import { restWorldMatrix } from '../model/bones';
import { validateProject, worldMatrix } from '../model/document';
import type { Project, SceneObject } from '../model/types';
import { createModuleInstance, discoverModule, resolveAttachment, type ModuleEditorExtras } from './contract';
import { effectiveObjectTransform } from '../model/joints';
import { buildJointAnimation, findJointNode, jointNodeName } from './rigging';
import { buildCharacterAnimations, registerSharedSkeletonWriter } from './characterExport';
import { disposeObjectResources, disposeSkinnedSkeletons, inspectGlb } from './runtime';
import { exportNormalMappingPolicy, type NormalUvPolicy } from './tangents';
import { buildMechanismAnimations, prepareMechanismExportProject } from './mechanismExport';
import { optimizeExportMeshes } from './optimizeMeshes';
import { sourceDependencies } from '../model/source-usage';
import type { CadDetail } from '../cad/types';
import { readCadDetail } from '../cad/validation';
import { readCadExportQuality, type CadExportQuality } from '../cad/exportQuality';
import { cleanCadTessellation } from '../cad/tessellation';
import { prepareCadExport, type CadExportBodyReport, type CadExportMetadata } from './cadExport';
import { canonicalExportGeometry } from './exportGeometry';
export { disposeObjectResources, inspectGlb } from './runtime';

export type GeometrySimplification = 'none' | 'suppressBlends' | 'filletsToChamfers';
export const exportProfiles = {
  preview: { sides: 8, corners: 1, preset: 'ultraLow' },
  mobile: { sides: 12, corners: 1, preset: 'low' },
  game: { sides: 24, corners: 2, preset: 'medium' },
  high: { sides: 48, corners: 3, preset: 'high' },
  manufacturing: { sides: 64, corners: 4, preset: 'veryHigh' },
} as const;
export interface ExportOptions {
  compression?: 'none' | 'meshopt';
  profile?: keyof typeof exportProfiles;
  optimizeMeshes?: boolean; cadDetail?: CadDetail; cadQuality?: CadExportQuality; bodyQuality?: Record<string, CadExportQuality>;
  /** Explicit policy decouples sampling from legacy low/ultraLow shape variants. */
  geometrySimplification?: GeometrySimplification;
}

export function readExportOptions(value: unknown): ExportOptions {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
    Object.keys(value).some(key => !['compression', 'profile', 'optimizeMeshes', 'cadDetail', 'cadQuality', 'bodyQuality', 'geometrySimplification'].includes(key))) throw new Error('Export options must contain only compression, profile, optimizeMeshes, cadDetail, cadQuality, bodyQuality and geometrySimplification.');
  const options = value as ExportOptions;
  if (options.optimizeMeshes !== undefined && typeof options.optimizeMeshes !== 'boolean') {
    throw new Error('optimizeMeshes must be boolean.');
  }
  if (options.geometrySimplification !== undefined && !['none', 'suppressBlends', 'filletsToChamfers'].includes(options.geometrySimplification))
    throw new Error('geometrySimplification must be none, suppressBlends or filletsToChamfers.');
  const { profile, compression } = options;
  if (compression !== undefined && compression !== 'meshopt' && compression !== 'none') throw new Error('Invalid GLB compression.');
  if (profile !== undefined && (typeof profile !== 'string' || !Object.hasOwn(exportProfiles, profile)))
    throw new Error('Unknown tessellation profile.');
  const cadQuality = options.cadQuality !== undefined ? readCadExportQuality(options.cadQuality) :
    profile && !options.cadDetail ? { preset: exportProfiles[profile].preset } : undefined;
  if (options.cadDetail && (cadQuality && cadQuality.preset !== 'native' || options.bodyQuality))
    throw new Error('cadDetail cannot be combined with explicit quality presets/body overrides; use chordError and facets.');
  let bodyQuality: Record<string, CadExportQuality> | undefined;
  if (options.bodyQuality !== undefined) {
    if (!options.bodyQuality || typeof options.bodyQuality !== 'object' || Array.isArray(options.bodyQuality) ||
      Object.keys(options.bodyQuality).length > 4096) throw new Error('bodyQuality must map included CAD object IDs to quality settings.');
    bodyQuality = Object.fromEntries(Object.entries(options.bodyQuality).map(([id, quality]) => {
      if (!id || id.length > 200 || ['__proto__', 'constructor', 'prototype'].includes(id)) throw new Error('Invalid body override ID.');
      return [id, readCadExportQuality(quality)];
    }));
  }
  return { ...(compression ? { compression } : {}), ...(profile ? { profile, geometrySimplification: 'none' as const } : {}), optimizeMeshes: options.optimizeMeshes, ...(options.cadDetail === undefined ? {} : { cadDetail: readCadDetail(options.cadDetail) }),
    ...(cadQuality ? { cadQuality } : {}), ...(bodyQuality ? { bodyQuality } : {}),
    ...(options.geometrySimplification === undefined ? {} : { geometrySimplification: options.geometrySimplification }) };
}

export interface ExportReport {
  triangles: number;
  vertices: number;
  materials: number;
  drawCalls: number;
  fileSize: number;
  efficiency?: ReturnType<typeof resourceUsage>;
  dimensions: [number, number, number];
  textures: { name: string; width: number; height: number }[];
  optimization?: { drawCallsBefore: number; drawCallsAfter: number };
  cad?: CadExportBodyReport[];
  validation: { reloaded: boolean; objects: number; connectors: number; points: number; warnings: string[] };
}

function geometryForExport(source: BufferGeometry, flatSlots: readonly boolean[], normalSlots: readonly NormalUvPolicy[]): BufferGeometry {
  let geometry = source;
  try {
    if (!geometry.index) {
      // mergeVertices hashes all attributes: hard edges and UV seams stay separate.
      geometry = mergeVertices(source, 1e-8);
      source.dispose();
    }
    geometry = canonicalExportGeometry(geometry);
    const positions = geometry.getAttribute('position');
    const index = geometry.index;
    if (!positions || positions.itemSize !== 3 || !positions.count || !index || index.count % 3) throw new Error('Export geometry requires nonempty indexed triangles.');
    for (const attribute of Object.values(geometry.attributes)) {
      for (let i = 0; i < attribute.array.length; i++) if (!Number.isFinite(attribute.array[i])) throw new Error('Geometry contains non-finite vertex attributes.');
      if (attribute.count !== positions.count) throw new Error('Geometry attribute counts disagree.');
    }
    for (const attribute of Object.values(geometry.morphAttributes).flat()) {
      for (let i = 0; i < attribute.array.length; i++) if (!Number.isFinite(attribute.array[i])) throw new Error('Blend shape contains non-finite deltas.');
      if (attribute.count !== positions.count) throw new Error('Blend shape and geometry vertex counts disagree.');
    }
    if (!geometry.getAttribute('normal')) geometry.computeVertexNormals();
    const normal = geometry.getAttribute('normal');
    for (let i = 0; i < normal.count; i++) {
      const length = Math.hypot(normal.getX(i), normal.getY(i), normal.getZ(i));
      if (!Number.isFinite(length) || length < 1e-12) throw new Error(`Vertex ${i} has no valid export normal.`);
      normal.setXYZ(i, normal.getX(i) / length, normal.getY(i) / length, normal.getZ(i) / length);
    }
    if (!geometry.getAttribute('uv')) throw new Error('Geometry has no UVs; add a supported UV projection before export.');
    const a = new Vector3(), b = new Vector3(), c = new Vector3();
    for (let i = 0; i < index.count; i += 3) {
      const ids = [index.getX(i), index.getX(i + 1), index.getX(i + 2)];
      if (ids.some(id => !Number.isInteger(id) || id < 0 || id >= positions.count)) throw new Error('Geometry index is outside its vertex buffer.');
      a.fromBufferAttribute(positions, ids[0]); b.fromBufferAttribute(positions, ids[1]); c.fromBufferAttribute(positions, ids[2]);
      if (b.sub(a).cross(c.sub(a)).lengthSq() === 0) {
        const face = geometry.userData.topology?.triangleFaceIds?.[i / 3];
        throw new Error(`Triangle ${i / 3}${face ? `, CAD face ${face}` : ''} has zero area at GLB Float32 precision. ${face ?
          'A non-redundant tessellation cell collapsed: try a coarser export detail or move/scale the local body nearer its origin. The native CAD may be valid; it was not modified.' :
          'Repair the mesh triangle or its local scale before exporting.'}`);
      }
    }
    if (new Set(index.array).size !== positions.count) throw new Error('Export geometry contains unused vertex buffer entries.');
    geometry.setDrawRange(0, index.count);
    geometry.computeBoundingBox();
  } catch (error) { geometry.dispose(); throw error; }
  const slotOrder: number[] | undefined = geometry.userData.exportSlotOrder;
  delete geometry.userData.exportSlotOrder;
  const prepared = prepareExportGeometry(geometry, slotOrder ? slotOrder.map(i => flatSlots[i] ?? false) : flatSlots,
    slotOrder ? slotOrder.map(i => normalSlots[i] ?? null) : normalSlots);
  try {
    const p = prepared.getAttribute('position'), a = new Vector3(), b = new Vector3(), c = new Vector3();
    for (let i = 0; i < prepared.index!.count; i += 3) {
      a.fromBufferAttribute(p, prepared.index!.getX(i));
      b.fromBufferAttribute(p, prepared.index!.getX(i + 1));
      c.fromBufferAttribute(p, prepared.index!.getX(i + 2));
      if (b.sub(a).cross(c.sub(a)).lengthSq() === 0)
        throw new Error(`Export normal/UV preparation collapsed triangle ${i / 3} at Float32 precision. Select coarser detail; no nonzero-area source triangles were removed.`);
    }
    indexExactVertices(prepared);
    return prepared;
  } catch (error) { prepared.dispose(); throw error; }
}

function metadata(object: SceneObject, rootId: string, included: Set<string>): ModuleEditorExtras {
  if (object.kind === 'joint' || object.kind === 'bone') throw new Error('Joint and bone nodes use standard glTF animation/skins, not moduleEditor extras.');
  const base = { schemaVersion: 1 as const, kind: object.kind, objectId: object.id };
  if (object.kind === 'connector') {
    if (!object.connector) throw new Error(`Connector ${object.name} is missing metadata.`);
    const connector = structuredClone(object.connector);
    for (const point of connector.connectionPoints) {
      // An optional physical representation may be deliberately excluded; the logical point remains.
      if (point.physicalObjectId && !included.has(point.physicalObjectId)) delete point.physicalObjectId;
    }
    return { ...base, kind: 'connector', ...connector };
  }
  if (object.module || object.id === rootId) {
    if (object.kind !== 'module' && object.kind !== 'assembly') throw new Error('Export root must be a module or assembly.');
    return {
      ...base, kind: object.kind, ...object.module,
      // A plain authored assembly already has stable identity even without an explicit definition record.
      moduleDefinitionId: object.module?.moduleDefinitionId ?? object.id,
      units: 'meters', upAxis: '+Y', frontAxis: '+Z',
    };
  }
  return base;
}

/** Dedicated document-derived scene. Hidden viewport objects export; excluded branches do not. */
export async function buildExportScene(project: Project, rootId: string, cadMetadata = new Map<string, CadExportMetadata>(), profile?: ExportOptions['profile']): Promise<Group> {
  const cleanedSources = { ...project.geometrySourcesById };
  for (const [id, source] of Object.entries(cleanedSources)) if (source.type === 'cad') {
    const cleaned = cleanCadTessellation(source.display);
    if (cleaned.removed.length) cleanedSources[id] = { ...source, display: cleaned.display };
  }
  project = { ...project, geometrySourcesById: cleanedSources };
  const structural = validateProject(project);
  if (structural.length) throw new Error(`Cannot export invalid document: ${structural.map(i => i.message).join('; ')}`);
  const rootObject = project.objectsById[rootId];
  if (!rootObject || !['module', 'assembly'].includes(rootObject.kind)) throw new Error('Select one module or assembly to export.');
  if (!rootObject.exportIncluded) throw new Error('Selected root is excluded from export. Enable Include in export first.');
  const included = new Set<string>();
  const walk = (id: string) => {
    const object = project.objectsById[id];
    if (!object.exportIncluded) return;
    included.add(id);
    object.childIds.forEach(walk);
  };
  walk(rootId);
  const jointNames = new Set([...included].filter(id => project.objectsById[id].kind === 'joint').map(jointNodeName));
  for (const id of included) {
    if (project.objectsById[id].kind !== 'joint' && jointNames.has(project.objectsById[id].name)) {
      throw new Error(`Object "${project.objectsById[id].name}" conflicts with an exported joint node name. Rename it before exporting.`);
    }
  }
  const objectsById: Project['objectsById'] = Object.create(null);
  for (const id of included) {
    const object = structuredClone(project.objectsById[id]);
    object.childIds = object.childIds.filter(child => included.has(child));
    if (id === rootId) {
      object.parentId = null;
      if (object.kind === 'assembly' && !object.module) object.module = { moduleDefinitionId: object.id };
    }
    if (object.connector) for (const point of object.connector.connectionPoints) {
      if (point.physicalObjectId && !included.has(point.physicalObjectId)) delete point.physicalObjectId;
    }
    objectsById[id] = object;
  }
  for (const object of Object.values(objectsById)) {
    const missing = object.skin?.jointIds.find(id => !included.has(id));
    if (missing) throw new Error(`Cannot export skinned mesh "${object.name}": required joint "${missing}" is outside the selected subtree. Export an ancestor containing all skin joints.`);
  }
  const geometrySourcesById: Project['geometrySourcesById'] = Object.create(null);
  const includeSource = (id: string) => {
    if (geometrySourcesById[id]) return;
    const source = project.geometrySourcesById[id];
    geometrySourcesById[id] = source;
    sourceDependencies(source).forEach(includeSource);
  };
  for (const object of Object.values(objectsById)) if (object.sourceId) includeSource(object.sourceId);
  const selected = { ...project, objectsById, geometrySourcesById, rootObjectIds: [rootId] };
  const issues = validateProject(selected, true);
  if (issues.length) throw new Error(`Correct these export issues: ${issues.map(i => i.message).join('; ')}`);
  const root = new Group();
  const hasSkins = Object.values(objectsById).some(object => !!object.skin);
  const scene = hasSkins ? new Group() : root;
  if (hasSkins) scene.add(root);
  const geometryCache = new Map<string, BufferGeometry>();
  const materialCache = new Map<string, MeshStandardMaterial>();
  const orphanResources = new Group();
  const skinBones = new Map<string, Bone>();
  for (const object of Object.values(objectsById)) {
    if (object.kind === 'bone') {
      const bone = new Bone();
      bone.name = object.name;
      bone.userData.__boneObjectId = object.id;
      skinBones.set(object.id, bone);
    }
  }
  for (const object of Object.values(objectsById)) for (const id of object.skin?.jointIds ?? []) {
    if (!skinBones.has(id)) {
      const bone = new Bone();
      bone.name = `skinBone_${id}`;
      skinBones.set(id, bone);
    }
  }
  const skinned: { mesh: SkinnedMesh; skin: NonNullable<SceneObject['skin']> }[] = [];
  let hasTintMask = false;
  const getMaterial = async (id: string | undefined, useVertexColors: boolean) => {
    const key = `${id ?? '__default__'}:${useVertexColors ? 'vc' : 'novc'}`;
    let material = materialCache.get(key);
    if (!material) {
      material = id
        ? await createMaterial(project.materialsById[id], project)
        : new MeshStandardMaterial({ name: 'Default neutral plastic', color: '#59616c', roughness: 0.7, metalness: 0 });
      if (useVertexColors) material.vertexColors = true;
      materialCache.set(key, material);
    }
    return material;
  };
  const build = async (id: string, parent?: Object3D) => {
    const object = project.objectsById[id];
    let node: Object3D = id === rootId ? root : object.kind === 'bone' ? skinBones.get(id)! : new Group();
    if (object.sourceId) {
      const source = project.geometrySourcesById[object.sourceId];
      let sampling = project;
      // Change only directly exported primitives. Boolean inputs and vertex-bound rigs stay native.
      if (profile && !object.skin && source.type === 'primitive' &&
          ['cylinder','cone','sphere','torus','roundedBox'].includes(source.primitive)) {
        const { sides, corners } = exportProfiles[profile];
        const shape = source.primitive === 'roundedBox' ? { ...source, cornerSegments: corners } : { ...source, segments: sides };
        sampling = { ...project, geometrySourcesById: { ...project.geometrySourcesById, [source.id]: shape } };
      }
      const compiled = compileGeometry(object.sourceId, sampling);
      const flatSlots = exportFlatShadingPolicy(compiled, project, object.materialId);
      const normalSlots = exportNormalMappingPolicy(compiled, project, object.materialId);
      const geometryKey = object.skin ? `skin:${id}` : JSON.stringify([object.sourceId, flatSlots, normalSlots]);
      let geometry = geometryCache.get(geometryKey);
      if (!geometry) {
        try {
          if (object.skin) attachSkinAttributes(compiled, object.skin);
          attachMorphTargets(compiled, sourceMorphTargets(project.geometrySourcesById[object.sourceId]));
        } catch (error) { compiled.dispose(); throw error; }
        try { geometry = geometryForExport(compiled, flatSlots, normalSlots); }
        catch (error) { throw new Error(`Export body "${object.name}" (${id}), source ${cadMetadata.get(object.sourceId)?.sourceId ?? object.sourceId}: ${error instanceof Error ? error.message : String(error)}`, { cause: error }); }
        geometryCache.set(geometryKey, geometry);
      } else compiled.dispose();
      const useVertexColors = !!geometry.getAttribute('color');
      if (useVertexColors) hasTintMask = true;
      const materialIds = geometry.userData.materialIds as (string | null)[] | undefined;
      const materials: MeshStandardMaterial | MeshStandardMaterial[] = materialIds ? [] : await getMaterial(object.materialId, useVertexColors);
      if (Array.isArray(materials)) {
        for (const id of materialIds!) materials.push(await getMaterial(id ?? object.materialId, useVertexColors));
      }
      node = object.skin ? new SkinnedMesh(geometry, materials) : new Mesh(geometry, materials);
      if (geometry.morphAttributes.position?.length) (node as Mesh).updateMorphTargets();
      const cad = project.geometrySourcesById[object.sourceId];
      const exportMeta = cadMetadata.get(object.sourceId);
      if (cad.type === 'cad') node.userData.moduleEditorCad = {
        version: 1, sourceId: exportMeta?.sourceId ?? cad.id, topologyId: cad.topologyId, representation: 'tessellation',
        toleranceMeters: exportMeta?.quality.tolerance ?? cad.tolerance,
        angularToleranceRadians: exportMeta?.quality.angularTolerance ?? cad.angularTolerance ?? .2,
        ...(exportMeta ? { originalTopologyId: exportMeta.originalTopologyId, exportQuality: exportMeta.quality } : {}),
        triangleFaceIds: [...cad.display.triangleFaceIds], faces: structuredClone(cad.display.faces),
        faceAppearance: structuredClone(cad.faceAppearance ?? []),
        triangleOrder: 'primitives-in-order',
        edges: cad.display.edges.map(({ id, curve, points }) => ({ id, curve, points: [...points] })),
      };
      if (node instanceof SkinnedMesh) skinned.push({ mesh: node, skin: object.skin! });
    }
    node.name = object.kind === 'joint' ? jointNodeName(id) : object.name;
    if (object.kind !== 'joint' && object.kind !== 'bone') node.userData.moduleEditor = metadata(object, rootId, included);
    const placement = object.kind === 'bone' ? object.transform : effectiveObjectTransform(object);
    node.position.fromArray(placement.position);
    node.quaternion.fromArray(placement.rotation);
    node.scale.fromArray(placement.scale);
    node.visible = true;
    if (id === rootId) {
      // Selection nested under an assembly keeps its authored world placement.
      const matrix = restWorldMatrix(project, id);
      matrix.decompose(node.position, node.quaternion, node.scale);
      const recomposed = new Matrix4().compose(node.position, node.quaternion, node.scale);
      if (matrix.elements.some((n, i) => Math.abs(n - recomposed.elements[i]) > 1e-7) ||
        Math.min(node.scale.x, node.scale.y, node.scale.z) <= 0 ||
        Math.abs(node.scale.x - node.scale.y) > node.scale.x * 1e-6 ||
        Math.abs(node.scale.x - node.scale.z) > node.scale.x * 1e-6) throw new Error('Selected root world transform contains non-uniform scale or shear. Reparent it under uniformly scaled semantic nodes.');
    }
    parent?.add(node);
    const bone = skinBones.get(id);
    if (bone && bone !== node) node.add(bone);
    for (const childId of object.childIds) if (included.has(childId)) await build(childId, bone ?? node);
  };
  try {
    await build(rootId);
    if (hasTintMask) root.userData.tintRegions = structuredClone(TINT_REGION_COLORS);
    root.updateMatrixWorld(true);
    const sharedSkeletons = new Map<string, Skeleton>();
    for (const { mesh, skin } of skinned) {
      mesh.removeFromParent();
      mesh.position.set(0, 0, 0);
      mesh.quaternion.identity();
      mesh.scale.set(1, 1, 1);
      scene.add(mesh);
      let skeleton: Skeleton;
      if (skin.skeletonRootId) {
        const key = JSON.stringify([skin.skeletonRootId, skin.jointIds, skin.inverseBindMatrices]);
        skeleton = sharedSkeletons.get(key) ?? createSkinSkeleton(skin, skinBones);
        sharedSkeletons.set(key, skeleton);
      } else {
        skeleton = createSkinSkeleton(skin, skinBones);
      }
      mesh.bind(skeleton, new Matrix4());
    }
    scene.updateMatrixWorld(true);
    discoverModule(scene);
    return scene;
  } catch (error) {
    // Cover resources compiled before an asynchronous material failure attached a mesh.
    disposeSkinnedSkeletons(scene);
    for (const geometry of geometryCache.values()) orphanResources.add(new Mesh(geometry, []));
    for (const material of materialCache.values()) orphanResources.add(new Mesh(new BufferGeometry(), material));
    disposeObjectResources(orphanResources);
    throw error;
  }
}

function restBoundingBox(geometry: BufferGeometry): void {
  const morphAttributes = geometry.morphAttributes;
  geometry.morphAttributes = {};
  try { geometry.computeBoundingBox(); } finally { geometry.morphAttributes = morphAttributes; }
}

function describe(root: Object3D, fileSize: number): ExportReport {
  const materials = new Set<Material>(), textures = new Set<Texture>();
  let triangles = 0, vertices = 0, drawCalls = 0, objects = 0;
  root.traverse(node => {
    if (node.userData.moduleEditor) objects++;
    if (!(node instanceof Mesh)) return;
    // Loaders pad bounds by blend-shape extents differently; dimensions describe the rest shape.
    if (node.geometry.morphAttributes.position?.length) restBoundingBox(node.geometry);
    triangles += (node.geometry.index?.count ?? node.geometry.getAttribute('position').count) / 3;
    vertices += node.geometry.getAttribute('position').count;
    const meshMaterials = Array.isArray(node.material) ? node.material : [node.material];
    drawCalls += Array.isArray(node.material) ? node.geometry.groups.length : 1;
    for (const material of meshMaterials) {
      materials.add(material);
      for (const value of Object.values(material)) if (value instanceof Texture) textures.add(value);
    }
  });
  const size = new Box3().setFromObject(root).getSize(new Vector3());
  const definition = discoverModule(root);
  return {
    triangles, vertices, drawCalls, materials: materials.size, fileSize,
    dimensions: size.toArray(),
    textures: [...textures].map(texture => {
      const image = texture.image as { width?: number; height?: number } | undefined;
      return { name: texture.name || 'Embedded texture', width: Number(image?.width ?? 0), height: Number(image?.height ?? 0) };
    }),
    validation: {
      reloaded: false, objects, connectors: definition.connectors.size,
      points: [...definition.connectors.values()].reduce((n, c) => n + c.metadata.connectionPoints.length, 0),
      warnings: [],
    },
  };
}

interface RenderBatch { mesh: Mesh; start: number; count: number; material: MeshStandardMaterial }

const omitUnusedPrimitiveTangents: NonNullable<GLTFExporterPlugin['writeMesh']> = (mesh, definition) => {
  const primitives = definition.primitives as { attributes: Record<string, number> }[];
  const meshMaterials = mesh.material;
  const materials = Array.isArray(meshMaterials)
    ? mesh.geometry.groups.map(group => meshMaterials[group.materialIndex ?? 0])
    : [meshMaterials];
  if (!Array.isArray(primitives) || primitives.length !== materials.length) throw new Error('Export primitive/material slots disagree.');
  primitives.forEach((primitive, index) => {
    const material = materials[index];
    if (!(material instanceof MeshStandardMaterial)) throw new Error('Expected a standard PBR export material.');
    if (!material.normalMap && primitive.attributes.TANGENT !== undefined) {
      // Grouped buffers include neutral tangents in unmapped slots. Omitting those
      // avoids GLTFLoader cloning a shared material into mixed tangent variants.
      primitive.attributes = { ...primitive.attributes };
      delete primitive.attributes.TANGENT;
    }
  });
};

/** Loader-created primitive children belong to their nearest semantic object only. */
function renderBatches(node: Object3D): RenderBatch[] {
  const batches: RenderBatch[] = [];
  const walk = (child: Object3D) => {
    if (child !== node && child.userData.moduleEditor) return;
    if (child instanceof Mesh) {
      const count = child.geometry.index?.count ?? child.geometry.getAttribute('position').count;
      if (Array.isArray(child.material)) {
        for (const group of child.geometry.groups) batches.push({
          mesh: child, start: group.start, count: group.count,
          material: child.material[group.materialIndex ?? 0] as MeshStandardMaterial,
        });
      } else batches.push({ mesh: child, start: 0, count, material: child.material as MeshStandardMaterial });
    }
    child.children.forEach(walk);
  };
  walk(node);
  return batches;
}

function compareSkinDeformation(sourceNodes: Map<string, Object3D>, loadedNodes: Map<string, Object3D>, time: string): void {
  for (const [id, source] of sourceNodes) {
    const a = renderBatches(source), b = renderBatches(loadedNodes.get(id)!);
    if (!a.some(batch => batch.mesh instanceof SkinnedMesh)) continue;
    if (a.length !== b.length) throw new Error(`GLB reload changed skinned primitive count for ${id}.`);
    for (let batch = 0; batch < a.length; batch++) {
      const original = a[batch].mesh, restored = b[batch].mesh;
      if (!(original instanceof SkinnedMesh) || !(restored instanceof SkinnedMesh)) {
        throw new Error(`GLB reload lost the skinned mesh for ${id}.`);
      }
      if (original.skeleton.bones.length !== restored.skeleton.bones.length ||
        original.skeleton.bones.some((bone, index) => bone.name !== restored.skeleton.bones[index].name ||
          bone.matrixWorld.elements.some((value, i) =>
            Math.abs(value - restored.skeleton.bones[index].matrixWorld.elements[i]) > 1e-5))) {
        throw new Error(`GLB reload changed skin joints for ${id} at ${time}.`);
      }
      const sourcePosition = original.geometry.getAttribute('position'), loadedPosition = restored.geometry.getAttribute('position');
      for (let corner = 0; corner < a[batch].count; corner++) {
        const ai = original.geometry.index?.getX(a[batch].start + corner) ?? a[batch].start + corner;
        const bi = restored.geometry.index?.getX(b[batch].start + corner) ?? b[batch].start + corner;
        const point = original.applyBoneTransform(ai, new Vector3().fromBufferAttribute(sourcePosition, ai))
          .applyMatrix4(original.matrixWorld);
        const roundTrip = restored.applyBoneTransform(bi, new Vector3().fromBufferAttribute(loadedPosition, bi))
          .applyMatrix4(restored.matrixWorld);
        if (point.distanceTo(roundTrip) > 1e-5 * Math.max(1, point.length())) {
          throw new Error(`GLB reload changed deformed vertex ${id}/${corner} at ${time}.`);
        }
      }
    }
  }
}

function animationTargets(root: Object3D, clip: AnimationClip, indices: ReadonlyMap<Object3D, number>) {
  const targets = new Map<string, KeyframeTrack>();
  for (const track of clip.tracks) {
    const path = PropertyBinding.parseTrackName(track.name);
    if (path.objectName !== undefined || path.propertyIndex !== undefined ||
      !['position', 'quaternion', 'scale'].includes(path.propertyName)) {
      throw new Error(`Animation "${clip.name}" uses an unsupported binding "${track.name}".`);
    }
    const node = PropertyBinding.findNode(root, path.nodeName);
    if (!(node instanceof Object3D) || !indices.has(node)) {
      throw new Error(`Animation "${clip.name}" targets a missing exported node: "${track.name}".`);
    }
    const key = `${indices.get(node)}:${path.propertyName}`;
    if (targets.has(key)) throw new Error(`Animation "${clip.name}" has duplicate writers for ${key}.`);
    if (!track.times.length || track.times[0] < 0 ||
      track.times[track.times.length - 1] > clip.duration * (1 + 1e-6) ||
      Array.from(track.times).some((time, index) => !Number.isFinite(time) || (index > 0 && time <= track.times[index - 1])) ||
      Array.from(track.values).some(value => !Number.isFinite(value))) {
      throw new Error(`Animation "${clip.name}" contains invalid samples for ${key}.`);
    }
    targets.set(key, track);
  }
  return targets;
}

function compareReload(expected: Group, actual: Group, report: ExportReport, clips: AnimationClip[], loadedClips: AnimationClip[],
  sourceIndices: ReadonlyMap<Object3D, number>, loadedIndices: ReadonlyMap<Object3D, number>) {
  const before = createModuleInstance(expected, 'validation'), after = createModuleInstance(actual, 'validation');
  const sourceNodes = new Map<string, Object3D>(), loadedNodes = new Map<string, Object3D>();
  expected.traverse(n => { if (n.userData.moduleEditor) sourceNodes.set(n.userData.moduleEditor.objectId, n); });
  actual.traverse(n => { if (n.userData.moduleEditor) loadedNodes.set(n.userData.moduleEditor.objectId, n); });
  if (sourceNodes.size !== loadedNodes.size) throw new Error('GLB reload changed selectable component count.');
  expected.updateWorldMatrix(true, true); actual.updateWorldMatrix(true, true);
  for (const [id, node] of sourceNodes) {
    const loaded = loadedNodes.get(id);
    if (!loaded || JSON.stringify(node.userData.moduleEditor) !== JSON.stringify(loaded.userData.moduleEditor)) throw new Error(`GLB reload changed metadata for object ${id}.`);
    if (JSON.stringify(node.userData.tintRegions) !== JSON.stringify(loaded.userData.tintRegions)) throw new Error(`GLB reload changed tintRegions metadata for object ${id}.`);
    if (JSON.stringify(node.userData.moduleEditorCad) !== JSON.stringify(loaded.userData.moduleEditorCad)) throw new Error(`GLB reload changed CAD topology mapping for object ${id}.`);
    if (node.matrixWorld.elements.some((value, i) => Math.abs(value - loaded.matrixWorld.elements[i]) > 1e-5)) throw new Error(`GLB reload changed world transform for ${id}.`);
    const parentId = node.parent?.userData.moduleEditor?.objectId;
    if (parentId !== loaded.parent?.userData.moduleEditor?.objectId) throw new Error(`GLB reload changed semantic hierarchy for ${id}.`);
    {
      const sourceBatches = renderBatches(node), loadedBatches = renderBatches(loaded);
      if (sourceBatches.length !== loadedBatches.length) throw new Error(`GLB reload changed material primitive count for ${id}.`);
      for (let batch = 0; batch < sourceBatches.length; batch++) {
        const a = sourceBatches[batch], b = loadedBatches[batch];
        if (a.count !== b.count || a.mesh.matrixWorld.elements.some((value, i) => Math.abs(value - b.mesh.matrixWorld.elements[i]) > 1e-5)) {
          throw new Error(`GLB reload changed mesh primitive placement or triangles for ${id}.`);
        }
        if ((a.mesh instanceof SkinnedMesh) !== (b.mesh instanceof SkinnedMesh)) {
          throw new Error(`GLB reload changed the skin binding for ${id}.`);
        }
        for (const key of ['position', 'normal', 'uv', ...(a.mesh.geometry.getAttribute('color') ? ['color'] : []), ...(a.mesh instanceof SkinnedMesh ? ['skinIndex', 'skinWeight'] : []),
          ...(a.material.normalMap ? ['tangent'] : [])]) {
          const sourceAttribute = a.mesh.geometry.getAttribute(key), loadedAttribute = b.mesh.geometry.getAttribute(key);
          if (!sourceAttribute || !loadedAttribute || sourceAttribute.itemSize !== loadedAttribute.itemSize) throw new Error(`GLB reload lost ${key} for ${id}.`);
          for (let corner = 0; corner < a.count; corner++) {
            const ai = a.mesh.geometry.index?.getX(a.start + corner) ?? a.start + corner;
            const bi = b.mesh.geometry.index?.getX(b.start + corner) ?? b.start + corner;
            for (let component = 0; component < sourceAttribute.itemSize; component++) {
              if (Math.abs(sourceAttribute.getComponent(ai, component) - loadedAttribute.getComponent(bi, component)) > 1e-5) {
                throw new Error(`GLB reload changed ${key} for ${id}.`);
              }
            }
          }
        }
        const sourceTargets = a.mesh.geometry.morphAttributes.position ?? [], loadedTargets = b.mesh.geometry.morphAttributes.position ?? [];
        if (sourceTargets.length !== loadedTargets.length || (loadedTargets.length && !b.mesh.geometry.morphTargetsRelative) ||
          JSON.stringify(a.mesh.morphTargetDictionary ?? {}) !== JSON.stringify(b.mesh.morphTargetDictionary ?? {})) throw new Error(`GLB reload changed blend shapes for ${id}.`);
        sourceTargets.forEach((sourceTarget, target) => {
          for (let corner = 0; corner < a.count; corner++) {
            const ai = a.mesh.geometry.index?.getX(a.start + corner) ?? a.start + corner;
            const bi = b.mesh.geometry.index?.getX(b.start + corner) ?? b.start + corner;
            for (let component = 0; component < 3; component++) {
              if (Math.abs(sourceTarget.getComponent(ai, component) - loadedTargets[target].getComponent(bi, component)) > 1e-5) {
                throw new Error(`GLB reload changed blend shape deltas for ${id}.`);
              }
            }
          }
        });
      }
      const a = sourceBatches.map(batch => batch.material), b = loadedBatches.map(batch => batch.material);
      if (a.length !== b.length || a.some((m, i) => !!m.map !== !!b[i].map || !!m.normalMap !== !!b[i].normalMap ||
        Math.max(Math.abs(m.color.r - b[i].color.r), Math.abs(m.color.g - b[i].color.g), Math.abs(m.color.b - b[i].color.b)) > 1e-5 || Math.abs(m.roughness - b[i].roughness) > 1e-5 ||
        Math.abs(m.metalness - b[i].metalness) > 1e-5)) throw new Error(`GLB reload changed PBR material or texture bindings for ${id}.`);
      for (let i = 0; i < a.length; i++) {
        for (const key of ['map', 'normalMap'] as const) {
          const sourceTexture = a[i][key], loadedTexture = b[i][key];
          if (!sourceTexture || !loadedTexture) continue;
          const sourceImage = sourceTexture.image as { width: number; height: number };
          const loadedImage = loadedTexture.image as { width: number; height: number };
          if (sourceTexture.repeat.distanceTo(loadedTexture.repeat) > 1e-5 || sourceTexture.offset.distanceTo(loadedTexture.offset) > 1e-5 ||
            Math.abs(sourceTexture.rotation - loadedTexture.rotation) > 1e-5 || sourceImage.width !== loadedImage.width ||
            sourceImage.height !== loadedImage.height) throw new Error(`GLB reload changed texture transform or dimensions for ${id}.`);
        }
      }
    }
  }
  compareSkinDeformation(sourceNodes, loadedNodes, 'the authored pose');
  for (const [connectorId, connector] of before.definition.connectors) {
    for (const pointId of [undefined, ...connector.metadata.connectionPoints.map(p => p.pointId)]) {
      const address = { instanceId: 'validation', connectorId, pointId };
      const a = resolveAttachment(before, address), b = resolveAttachment(after, address);
      if (a.position.distanceTo(b.position) > 1e-5 || a.rotation.angleTo(b.rotation) > 1e-5) throw new Error(`GLB reload changed attachment ${connectorId}/${pointId ?? 'origin'}.`);
    }
  }
  const loadedReport = describe(actual, report.fileSize);
  if (report.triangles !== loadedReport.triangles || report.materials !== loadedReport.materials ||
    report.drawCalls !== loadedReport.drawCalls || report.dimensions.some((n, i) => Math.abs(n - loadedReport.dimensions[i]) > 1e-5)) {
    throw new Error(`GLB reload changed triangles, material costs or bounding dimensions: expected ${report.triangles} triangles, ${report.materials} materials, ${report.drawCalls} draws, [${report.dimensions}] m; loaded ${loadedReport.triangles}, ${loadedReport.materials}, ${loadedReport.drawCalls}, [${loadedReport.dimensions}] m.`);
  }
  if (clips.length !== loadedClips.length || clips.some((clip, i) =>
    clip.name !== loadedClips[i].name || clip.tracks.length !== loadedClips[i].tracks.length)) {
    throw new Error('GLB reload changed the joint animation tracks.');
  }
  for (const [index, clip] of clips.entries()) {
    const loadedClip = loadedClips[index];
    const sourceTargets = animationTargets(expected, clip, sourceIndices);
    const loadedTargets = animationTargets(actual, loadedClip, loadedIndices);
    if (sourceTargets.size !== loadedTargets.size || [...sourceTargets].some(([key, track]) => {
      const restored = loadedTargets.get(key);
      return !restored || track.getInterpolation() !== restored.getInterpolation() ||
        track.getValueSize() !== restored.getValueSize();
    })) throw new Error(`GLB reload changed the targets or interpolation of animation "${clip.name}".`);
    if (Math.abs(clip.duration - loadedClip.duration) > clip.duration * 1e-6) {
      throw new Error(`GLB reload changed the duration of animation "${clip.name}".`);
    }
    if (JSON.stringify(clip.userData ?? {}) !== JSON.stringify(loadedClip.userData ?? {})) {
      throw new Error(`GLB reload changed extras metadata of animation "${clip.name}".`);
    }
    const sourceMixer = new AnimationMixer(expected), targetMixer = new AnimationMixer(actual);
    try {
      sourceMixer.clipAction(clip).play();
      targetMixer.clipAction(loadedClip).play();
      const restoredNodes = new Map([...loadedIndices].map(([node, nodeIndex]) => [nodeIndex, node]));
      const duration = Math.min(clip.duration, loadedClip.duration);
      const times = new Set([0, 0.25, 0.5, 0.75, 0.999].map(fraction => fraction * duration));
      for (const track of clip.tracks) {
        const end = track.times[track.times.length - 1];
        times.add(Math.min(end, duration * (1 - 1e-6)));
        if (end < duration * (1 - 1e-6)) times.add((end + duration) / 2);
      }
      for (const time of [...times].sort((a, b) => a - b)) {
        sourceMixer.setTime(time);
        targetMixer.setTime(time);
        expected.updateMatrixWorld(true);
        actual.updateMatrixWorld(true);
        for (const [a, nodeIndex] of sourceIndices) {
          const b = restoredNodes.get(nodeIndex);
          if (!b) throw new Error(`GLB reload lost exported node ${nodeIndex}.`);
          a.updateWorldMatrix(true, false); b.updateWorldMatrix(true, false);
          if (a.matrixWorld.elements.some((value, i) => Math.abs(value - b.matrixWorld.elements[i]) > 1e-5)) {
            throw new Error(`GLB reload changed the pose of node ${nodeIndex} in "${clip.name}" at ${time}s.`);
          }
        }
        for (const [connectorId, connector] of before.definition.connectors) {
          for (const pointId of [undefined, ...connector.metadata.connectionPoints.map(point => point.pointId)]) {
            const address = { instanceId: 'validation', connectorId, pointId };
            const a = resolveAttachment(before, address), b = resolveAttachment(after, address);
            if (a.position.distanceTo(b.position) > 1e-5 || a.rotation.angleTo(b.rotation) > 1e-5) {
              throw new Error(`GLB reload changed posed attachment ${connectorId}/${pointId ?? 'origin'} in "${clip.name}" at ${time}s.`);
            }
          }
        }
        compareSkinDeformation(sourceNodes, loadedNodes, `"${clip.name}" at ${time}s`);
      }
    } finally {
      sourceMixer.stopAllAction(); targetMixer.stopAllAction();
      sourceMixer.uncacheRoot(expected); targetMixer.uncacheRoot(actual);
    }
  }
  report.validation.reloaded = true;
}

export async function exportGlb(project: Project, rootId: string, options: ExportOptions = {}, signal?: AbortSignal): Promise<{ bytes: ArrayBuffer; report: ExportReport; nodeBindings: Record<string, number> }> {
  const resolvedOptions = readExportOptions(options), { optimizeMeshes } = resolvedOptions;
  const structural = validateProject(project);
  if (structural.length) throw new Error(`Cannot export invalid document: ${structural.map(i => i.message).join('; ')}`);
  const prepared = await prepareCadExport(prepareMechanismExportProject(project, rootId), rootId, resolvedOptions, signal);
  const exportProject = prepared.project, cadReport = prepared.reports;
  if (signal?.aborted) throw new Error('CANCELLED: export cancelled.');
  const scene = await buildExportScene(exportProject, rootId, prepared.metadata, resolvedOptions.profile);
  let loaded: Group | undefined;
  try {
    let optimization: ExportReport['optimization'];
    if (optimizeMeshes) {
      const before = describe(scene, 0);
      optimizeExportMeshes(scene);
      const after = describe(scene, 0);
      if (before.triangles !== after.triangles || before.materials !== after.materials ||
        after.drawCalls > before.drawCalls || before.dimensions.some((value, i) => Math.abs(value - after.dimensions[i]) > 1e-5)) {
        throw new Error('Mesh optimization changed geometry bounds, triangles or material costs. Export with Optimize GLB disabled.');
      }
      optimization = { drawCallsBefore: before.drawCalls, drawCallsAfter: after.drawCalls };
    }
    scene.traverse(node => { if (node instanceof Mesh) node.geometry.userData = {}; });
    const exportedBones = new Map<string, Bone>();
    scene.traverse(node => {
      if (node instanceof Bone && typeof node.userData.__boneObjectId === 'string') {
        exportedBones.set(node.userData.__boneObjectId, node);
        delete node.userData.__boneObjectId;
      }
    });
    const characterClips = buildCharacterAnimations(exportProject, exportedBones);
    const clips = [...buildJointAnimation(exportProject, scene), ...buildMechanismAnimations(exportProject, scene), ...characterClips];
    const clipNames = new Set<string>();
    for (const clip of clips) {
      if (clipNames.has(clip.name)) throw new Error(`Duplicate exported animation clip name "${clip.name}".`);
      clipNames.add(clip.name);
    }
    const sourceIndices = new Map<Object3D, number>();
    const exporter = new GLTFExporter().register(writer => {
      registerSharedSkeletonWriter(writer);
      return {
        writeMesh: omitUnusedPrimitiveTangents,
        afterParse: () => {
          if (!('nodeMap' in writer) || !(writer.nodeMap instanceof Map)) throw new Error('GLTFExporter did not provide its node binding map.');
          const mapping: Map<unknown, unknown> = writer.nodeMap;
          for (const [node, index] of mapping) {
            if (!(node instanceof Object3D) || typeof index !== 'number' || !Number.isInteger(index) || index < 0) {
              throw new Error('GLTFExporter returned an invalid node binding.');
            }
            sourceIndices.set(node, index);
          }
        },
      };
    });
    const input = scene.userData.moduleEditor ? scene : scene.children;
    const raw = await exporter.parseAsync(input, {
      binary: true, onlyVisible: false, trs: true, maxTextureSize: Infinity, animations: clips,
    });
    if (!(raw instanceof ArrayBuffer)) throw new Error('GLTFExporter did not produce a binary GLB.');
    const shared = compactGlb(raw);
    const bytes = resolvedOptions.compression === 'meshopt' ? await compressGlb(shared) : shared;
    const report = describe(scene, bytes.byteLength);
    report.efficiency = resourceUsage(bytes, raw.byteLength);
    if (report.triangles > 1_000_000 || report.fileSize > 128 * 1024 * 1024)
      throw new Error('Evaluated GLB exceeds the 1,000,000-triangle / 128 MiB output budget. Select a coarser export preset or export fewer bodies; native CAD is unchanged.');
    if (cadReport.length) {
      report.cad = cadReport;
    }
    report.validation.warnings.push(...prepared.warnings);
    if (optimization) {
      report.optimization = optimization;
      report.validation.warnings.push('Body meshes are batched per material and rigid frame; individual batched body parts are no longer independently mesh-pickable. Connectors, coolant fittings, skins and transparent meshes stay separate.');
    }
    const manager = new LoadingManager();
    manager.setURLModifier(url => {
      if (!url.startsWith('blob:')) throw new Error('Reload attempted an external resource request.');
      return url;
    });
    const loader = new GLTFLoader(manager);
    if (report.efficiency.compression === 'meshopt') loader.setMeshoptDecoder((await import('meshoptimizer')).MeshoptDecoder);
    const gltf = await loader.parseAsync(bytes, '');
    loaded = gltf.scene;
    const loadedIndices = new Map<Object3D, number>();
    loaded.traverse(node => {
      const reference = gltf.parser.associations.get(node);
      if (reference?.nodes !== undefined) loadedIndices.set(node, reference.nodes);
    });
    compareReload(scene, loaded, report, clips, gltf.animations, sourceIndices, loadedIndices);
    if (signal?.aborted) throw new Error('CANCELLED: export discarded.');
    if (report.triangles > 5000) report.validation.warnings.push('Geometry exceeds the provisional 5,000-triangle typical-module budget.');
    if (report.fileSize > 5 * 1024 * 1024) report.validation.warnings.push('GLB exceeds the provisional 5 MiB typical-module budget.');
    const nodeBindings: Record<string, number> = {};
    for (const [node, index] of sourceIndices) {
      const id = node.userData.moduleEditor?.objectId;
      if (typeof id === 'string') nodeBindings[id] = index;
    }
    for (const object of Object.values(exportProject.objectsById)) {
      if (object.kind === 'joint') {
        const node = findJointNode(scene, object.id);
        if (node && sourceIndices.has(node)) nodeBindings[object.id] = sourceIndices.get(node)!;
      } else if (object.kind === 'bone') {
        const bone = exportedBones.get(object.id);
        if (bone && sourceIndices.has(bone)) nodeBindings[object.id] = sourceIndices.get(bone)!;
      }
    }
    return { bytes, report, nodeBindings };
  } finally {
    if (loaded) disposeObjectResources(loaded);
    disposeObjectResources(scene);
  }
}

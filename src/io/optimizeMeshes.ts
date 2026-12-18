import { Bone, BufferAttribute, BufferGeometry, Group, Matrix4, Mesh, Object3D, SkinnedMesh, Vector3, type Material } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { ModuleEditorExtras } from './contract';

function rigidFrame(mesh: Mesh, physicalPins: ReadonlySet<string>): Object3D | undefined {
  let frame: Object3D | undefined;
  for (let node: Object3D | null = mesh; node; node = node.parent) {
    const kind = node.userData.moduleEditor?.kind;
    if (kind === 'connector' || physicalPins.has(node.userData.moduleEditor?.objectId)) return undefined;
    if (!frame && (kind === 'module' || kind === 'assembly' || node instanceof Bone ||
      (!node.userData.moduleEditor && node.name.startsWith('joint_')))) frame = node;
  }
  return frame;
}

function primitiveGeometry(mesh: Mesh, start: number, count: number, material: Material, transform: Matrix4): BufferGeometry {
  const source = mesh.geometry, index = source.index;
  if (!index) throw new Error('Mesh optimization requires prepared indexed geometry.');
  const vertices: number[] = [], remap = new Map<number, number>(), indices: number[] = [];
  for (let corner = start; corner < start + count; corner++) {
    const vertex = index.getX(corner);
    let mapped = remap.get(vertex);
    if (mapped === undefined) { mapped = vertices.length; remap.set(vertex, mapped); vertices.push(vertex); }
    indices.push(mapped);
  }
  const geometry = new BufferGeometry();
  try {
    for (const [name, attribute] of Object.entries(source.attributes)) {
      if (name === 'tangent' && !('normalMap' in material && material.normalMap)) continue;
      if (!(attribute instanceof BufferAttribute)) throw new Error('Mesh optimization requires non-interleaved export attributes.');
      const copy = new BufferAttribute(attribute.array.slice(0, vertices.length * attribute.itemSize), attribute.itemSize, attribute.normalized);
      vertices.forEach((vertex, i) => copy.copyAt(i, attribute, vertex));
      geometry.setAttribute(name, copy);
    }
    geometry.setIndex(indices);
    geometry.applyMatrix4(transform);
    for (const attribute of Object.values(geometry.attributes)) {
      for (const value of attribute.array) if (!Number.isFinite(value)) {
        throw new Error('Mesh optimization exceeded finite vertex precision. Export with Optimize GLB disabled.');
      }
    }
    const position = geometry.getAttribute('position'), a = new Vector3(), b = new Vector3(), c = new Vector3();
    for (let corner = 0; corner < indices.length; corner += 3) {
      a.fromBufferAttribute(position, indices[corner]); b.fromBufferAttribute(position, indices[corner + 1]); c.fromBufferAttribute(position, indices[corner + 2]);
      if (b.sub(a).cross(c.sub(a)).lengthSq() === 0) {
        throw new Error('Mesh optimization collapsed a triangle at export precision. Export with Optimize GLB disabled.');
      }
    }
    return geometry;
  } catch (error) { geometry.dispose(); throw error; }
}

/** Export-only batching. Semantic frames survive; connector subtrees and skins stay untouched. */
export function optimizeExportMeshes(scene: Group): void {
  scene.updateMatrixWorld(true);
  const originals: Mesh[] = [], oldGeometries = new Set<BufferGeometry>();
  const physicalPins = new Set<string>();
  scene.traverse(node => {
    const extras: ModuleEditorExtras | undefined = node.userData.moduleEditor;
    if (extras?.kind === 'connector' && 'connectionPoints' in extras) for (const point of extras.connectionPoints) {
      if (point.physicalObjectId) physicalPins.add(point.physicalObjectId);
    }
  });
  const buckets = new Map<string, { frame: Object3D; material: Material; pieces: BufferGeometry[] }>();
  const pieces: BufferGeometry[] = [], batches: { frame: Object3D; mesh: Mesh }[] = [];
  try {
    scene.traverse(node => {
      if (!(node instanceof Mesh) || node instanceof SkinnedMesh || node.geometry.morphAttributes.position?.length || node.userData.moduleEditor?.kind !== 'mesh' || node.userData.moduleEditorCad) return;
      const frame = rigidFrame(node, physicalPins);
      const materials = Array.isArray(node.material) ? node.material : [node.material];
      // Transparent objects require independent depth sorting; merging changes their appearance.
      if (!frame || materials.some(material => material.transparent)) return;
      const transform = new Matrix4().copy(frame.matrixWorld).invert().multiply(node.matrixWorld);
      if (transform.determinant() <= 0) return;
      originals.push(node); oldGeometries.add(node.geometry);
      const groups = Array.isArray(node.material) ? node.geometry.groups
        : [{ start: 0, count: node.geometry.index!.count, materialIndex: 0 }];
      for (const group of groups) {
        const material = materials[group.materialIndex ?? 0];
        if (!material) throw new Error('Mesh optimization encountered a missing material slot.');
        const geometry = primitiveGeometry(node, group.start, group.count, material, transform);
        pieces.push(geometry);
        const attributes = Object.entries(geometry.attributes).sort(([a], [b]) => a.localeCompare(b))
          .map(([name, attribute]) => [name, attribute.itemSize, attribute.normalized, attribute.array.constructor.name]);
        const key = JSON.stringify([frame.uuid, material.uuid, attributes]);
        let bucket = buckets.get(key);
        if (!bucket) { bucket = { frame, material, pieces: [] }; buckets.set(key, bucket); }
        bucket.pieces.push(geometry);
      }
    });
    for (const bucket of buckets.values()) {
      const geometry = mergeGeometries(bucket.pieces, false);
      if (!geometry) throw new Error('Cannot merge compatible export geometry.');
      const mesh = new Mesh(geometry, bucket.material);
      mesh.name = `Optimized body ${batches.length + 1}`;
      batches.push({ frame: bucket.frame, mesh });
      geometry.computeBoundingBox(); geometry.computeBoundingSphere();
    }
    for (const mesh of originals) {
      const group = new Group();
      group.name = mesh.name; group.userData = mesh.userData;
      group.position.copy(mesh.position); group.quaternion.copy(mesh.quaternion); group.scale.copy(mesh.scale);
      for (const child of [...mesh.children]) group.add(child);
      const parent = mesh.parent!;
      parent.remove(mesh); parent.add(group);
    }
    for (const { frame, mesh } of batches) frame.add(mesh);
    scene.updateMatrixWorld(true);
    const retained = new Set<BufferGeometry>();
    scene.traverse(node => { if (node instanceof Mesh) retained.add(node.geometry); });
    for (const geometry of oldGeometries) if (!retained.has(geometry)) geometry.dispose();
  } finally {
    for (const geometry of pieces) geometry.dispose();
    for (const { mesh } of batches) if (!mesh.parent) mesh.geometry.dispose();
  }
}

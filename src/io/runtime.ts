/** Standalone consumer utilities: no document, editor state, or geometry cache imports. */
import { BufferGeometry, Material, Mesh, Object3D, SkinnedMesh, Texture, type Skeleton } from 'three';

/** SkeletonUtils clones share geometry/materials but own their skeleton GPU data. */
export function disposeSkinnedSkeletons(root: Object3D): void {
  const skeletons = new Set<Skeleton>();
  root.traverse(node => { if (node instanceof SkinnedMesh) skeletons.add(node.skeleton); });
  for (const skeleton of skeletons) skeleton.dispose();
}

/** Disposes resources shared by any number of clones once, including decoded bitmaps. */
export function disposeObjectResources(root: Object3D): void {
  disposeSkinnedSkeletons(root);
  const geometries = new Set<BufferGeometry>(), materials = new Set<Material>(), textures = new Set<Texture>();
  root.traverse(node => {
    if (!(node instanceof Mesh)) return;
    geometries.add(node.geometry);
    for (const material of Array.isArray(node.material) ? node.material : [node.material]) {
      materials.add(material);
      for (const value of Object.values(material)) if (value instanceof Texture) textures.add(value);
    }
  });
  for (const geometry of geometries) geometry.dispose();
  const images = new Set<unknown>();
  for (const texture of textures) {
    texture.dispose();
    const image: unknown = texture.source.data;
    if (!images.has(image) && image && typeof (image as ImageBitmap).close === 'function') (image as ImageBitmap).close();
    images.add(image);
  }
  for (const material of materials) material.dispose();
}

/** Verify binary resources are embedded. This is not a replacement for Khronos validation. */
export function inspectGlb(bytes: ArrayBuffer): Record<string, unknown> {
  const view = new DataView(bytes);
  if (bytes.byteLength < 20 || view.getUint32(0, true) !== 0x46546c67 || view.getUint32(4, true) !== 2 ||
    view.getUint32(8, true) !== bytes.byteLength) throw new Error('Invalid GLB 2.0 container.');
  let json: Record<string, unknown> | undefined;
  let binaryChunks = 0;
  for (let offset = 12; offset < bytes.byteLength;) {
    if (offset + 8 > bytes.byteLength) throw new Error('Truncated GLB chunk.');
    const length = view.getUint32(offset, true), type = view.getUint32(offset + 4, true);
    if (length % 4 || offset + 8 + length > bytes.byteLength) throw new Error('Invalid GLB chunk length.');
    if (offset === 12 && type !== 0x4e4f534a) throw new Error('GLB must begin with a JSON chunk.');
    if (type === 0x4e4f534a) {
      if (json) throw new Error('GLB has multiple JSON chunks.');
      json = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, offset + 8, length))) as Record<string, unknown>;
    } else if (type === 0x004e4942) binaryChunks++;
    offset += length + 8;
  }
  // Meshopt's second buffer is a virtual decompression target, never an external resource.
  const fallback = Array.isArray(json?.buffers) && json.buffers.length === 2 &&
    json.buffers[1]?.extensions?.EXT_meshopt_compression?.fallback === true &&
    Array.isArray(json.extensionsRequired) && json.extensionsRequired.includes('EXT_meshopt_compression') &&
    Array.isArray(json.bufferViews) && json.bufferViews.every(v => v.buffer === 0 ||
      (v.buffer === 1 && v.extensions?.EXT_meshopt_compression?.buffer === 0));
  if (!json || !Array.isArray(json.buffers) || (json.buffers.length !== 1 && !fallback) || binaryChunks !== 1) throw new Error('GLB must contain one embedded binary buffer.');
  for (const buffer of json.buffers as { uri?: string }[]) if (buffer.uri !== undefined) throw new Error('GLB contains a buffer URI; only embedded binary buffers are accepted.');
  if (json.images !== undefined && !Array.isArray(json.images)) throw new Error('Invalid GLB image list.');
  for (const image of (json.images ?? []) as { uri?: string; bufferView?: number }[]) {
    if (image.uri !== undefined || !Number.isInteger(image.bufferView)) throw new Error('GLB texture is not embedded in a binary bufferView.');
  }
  return json;
}

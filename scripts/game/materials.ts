import type { Part } from './lod';
export function consolidate(meshes: Part[], palette = false) {
  const unique = new Map<string, Part['material']>();
  for (const m of meshes) {
    const a = m.material;
    const key = JSON.stringify([
      palette ? null : a.color.toArray(),
      a.metalness,
      a.roughness,
      a.side,
      a.transparent,
      a.opacity,
      a.alphaTest,
      a.vertexColors,
      a.emissive.toArray(),
      a.emissiveIntensity,
      a.flatShading,
    ]);
    if (!unique.has(key)) {
      const mat = a.clone();
      if (palette) mat.color.set(0xffffff);
      unique.set(key, mat);
    }
    m.material = unique.get(key)!;
  }
  return unique.size;
}

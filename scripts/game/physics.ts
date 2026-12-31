import { Vector3 } from 'three';
import type { Part } from './lod';
export function collision(meshes: Part[]) {
  return meshes.map((m) => {
    m.updateWorldMatrix(true, false);
    m.geometry.computeBoundingBox();
    const box = m.geometry.boundingBox!;
    if (box.isEmpty()) throw Error('Empty collider');
    return {
      part: m.name,
      shape: 'box',
      center: box.getCenter(new Vector3()).toArray(),
      size: box.getSize(new Vector3()).toArray(),
      matrix: m.matrixWorld.toArray(),
    };
  });
}

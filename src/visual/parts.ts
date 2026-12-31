import { Group, Mesh, MeshStandardMaterial, Object3D, Vector3, Box3 } from 'three';
import { bodies } from '../qa/geometry';
// Bake selected rigid transforms into a detached display scene.
export function isolate(root: Object3D, ids?: string[]) {
  const scene = new Group(),
    parts = bodies(root),
    wanted = new Set(ids ?? parts.map((p) => p.id));
  for (const { id, mesh } of parts) {
    if (!wanted.delete(id)) continue;
    const material =
      mesh.material instanceof MeshStandardMaterial
        ? mesh.material.clone()
        : new MeshStandardMaterial({ color: 0x6d93b8 });
    const m = new Mesh(mesh.geometry.clone().applyMatrix4(mesh.matrixWorld), material);
    m.name = id;
    scene.add(m);
  }
  if (wanted.size || !scene.children.length) throw Error('Invalid selection: ' + [...wanted].join(','));
  return scene;
}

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
export function explode(scene: Group, factor: number) {
  if (!factor) return scene;
  const bounds = new Box3().setFromObject(scene, true),
    center = bounds.getCenter(new Vector3());
  const step = bounds.getSize(new Vector3()).length() * 0.15 * factor;
  scene.children.forEach((part, i) => {
    const offset = new Box3().setFromObject(part, true).getCenter(new Vector3()).sub(center);
    if (offset.lengthSq() < 1e-18) offset.set(0, i % 2 ? 1 : -1, 0);
    part.position.addScaledVector(offset.normalize(), step);
  });
  scene.updateMatrixWorld(true);
  return scene;
}
import type { Finding } from '../qa/geometry';
export function highlight(scene: Group, issues: Finding[]) {
  const marked: string[] = [];
  for (const mesh of scene.children) {
    if (!(mesh instanceof Mesh)) continue;
    const matches = issues.filter(
      (f) =>
        f.subject === '*' ||
        f.subject === mesh.name ||
        f.subject
          .replace(/^.*@[0-9.]+:/, '')
          .split('/')
          .includes(mesh.name),
    );
    if (matches.length) {
      mesh.material = new MeshStandardMaterial({
        color: matches.some((f) => f.level === 'error') ? 0xff3044 : 0xffa115,
      });
      marked.push(mesh.name);
    }
  }
  return marked;
}

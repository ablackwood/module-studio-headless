import { Box3, Euler, Matrix4, Vector3 } from 'three';
import type { Model } from './layout';
export function partBox(part: Model['parts'][number], origin: Vector3) {
  const dimensions = new Vector3(...part.dimensions);
  if (part.shape === 'cone') dimensions.x = dimensions.z = Math.max(dimensions.x, dimensions.z);
  const [x, y, z] = (part.rotation ?? [0, 0, 0]).map((n) => (n * Math.PI) / 180);
  return new Box3()
    .setFromCenterAndSize(new Vector3(), dimensions)
    .applyMatrix4(new Matrix4().makeRotationFromEuler(new Euler(x, y, z)))
    .translate(origin);
}
const faces = new Map<string, [number, 'min' | 'max']>([
  ['left', [0, 'min']],
  ['right', [0, 'max']],
  ['bottom', [1, 'min']],
  ['top', [1, 'max']],
  ['back', [2, 'min']],
  ['front', [2, 'max']],
  ['leftMount', [2, 'min']],
  ['rightMount', [2, 'max']],
]);
export function feature(box: Box3, label: string) {
  if (box.isEmpty()) throw Error('No geometry for ' + label);
  const p = box.getCenter(new Vector3());
  if (label === 'center') return p;
  const used = new Set();
  for (const word of label.split('-')) {
    const face = faces.get(word);
    if (!face || used.has(face[0])) throw Error('Unknown pin: ' + label);
    used.add(face[0]);
    p.setComponent(face[0], box[face[1]].getComponent(face[0]));
  }
  return p;
}

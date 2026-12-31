import { z } from 'zod';
import type { Object3D } from 'three';
import { renderPreview } from '../io/preview';
export const angle = z.enum(['iso', 'front', 'right', 'top', 'left', 'back', 'bottom', 'reverse']);
export type Angle = z.infer<typeof angle>;
export function picture(scene: Object3D, view: Angle, size = 384, frame?: Box3, fill = 0.86) {
  return renderPreview(scene, view, size, false, { frame, fill });
}
import { Box3, Vector3 } from 'three';
export function automatic(scene: Object3D): Angle[] {
  const size = new Box3().setFromObject(scene, true).getSize(new Vector3());
  const order = (['front', 'right', 'top'] as const).map((view) => ({
    view,
    area: view === 'front' ? size.x * size.y : view === 'top' ? size.x * size.z : size.y * size.z,
  }));
  return ['iso', ...order.sort((a, b) => b.area - a.area).map((x) => x.view)];
}

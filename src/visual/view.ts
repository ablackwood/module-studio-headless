import { z } from 'zod';
import type { Object3D } from 'three';
import { renderPreview } from '../io/preview';
export const angle = z.enum(['iso', 'front', 'right', 'top', 'left', 'back', 'bottom', 'reverse']);
export type Angle = z.infer<typeof angle>;
export function picture(scene: Object3D, view: Angle, size = 384) {
  return renderPreview(scene, view, size);
}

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
import { PNG } from 'pngjs';
export function grid(tiles: Buffer[], columns = 2) {
  if (!tiles.length || columns < 1 || !Number.isInteger(columns)) throw Error('Invalid contact sheet');
  const { width, height } = PNG.sync.read(tiles[0]);
  const image = new PNG({ width: width * columns, height: height * Math.ceil(tiles.length / columns) });
  tiles.forEach((bytes, i) => {
    const p = PNG.sync.read(bytes);
    if (p.width !== width || p.height !== height) throw Error('Mismatched tile size');
    PNG.bitblt(p, image, 0, 0, width, height, (i % columns) * width, Math.floor(i / columns) * height);
  });
  return PNG.sync.write(image);
}
export function sheet(scene: Object3D, views = automatic(scene), size = 384, fill = 0.86) {
  return grid(
    views.map((view) => picture(scene, view, size, undefined, fill)),
    Math.min(2, views.length),
  );
}
export function compare(before: Object3D, after: Object3D, view: Angle, size = 384, fill = 0.86) {
  const frame = new Box3().setFromObject(before, true).expandByObject(after, true);
  const left = picture(before, view, size, frame, fill),
    right = picture(after, view, size, frame, fill);
  const a = PNG.sync.read(left),
    b = PNG.sync.read(right);
  let changed = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    const different = [0, 1, 2].some((k) => Math.abs(a.data[i + k] - b.data[i + k]) > 3);
    if (different) changed++;
    const gray = Math.round(160 + b.data[i + 1] * 0.35);
    b.data.set(different ? [244, 68, 46, 255] : [gray, gray, gray, 255], i);
  }
  return { png: grid([left, right, PNG.sync.write(b)], 3), changed };
}

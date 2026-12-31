import { it, expect } from 'vitest';
import { BoxGeometry, Group, Mesh, PlaneGeometry, AnimationClip, VectorKeyframeTrack } from 'three';
import { bodies, topology } from '../src/qa/geometry';
function box(name: string, x = 0) {
  const m = new Mesh(new BoxGeometry());
  m.name = name;
  m.position.x = x;
  return m;
}
it('welds seams and rejects open or malformed solids', () => {
  expect(topology(bodies(box('cube'))[0], true)).toMatchObject({ shells: 1, issues: [] });
  expect(topology(bodies(new Mesh(new PlaneGeometry()))[0], true).issues[0].code).toBe('boundary');
  const m = box('bad');
  m.geometry.index!.setX(0, 99);
  expect(() => topology(bodies(m)[0])).toThrow(/index/);
  m.geometry.attributes.position.setX(0, NaN);
  expect(() => bodies(m)).toThrow(/Nonfinite/);
});

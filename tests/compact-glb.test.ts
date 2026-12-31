import { it, expect } from 'vitest';
import { compactGlb } from '../src/io/compactGlb';
import { inspectGlb } from '../src/io/runtime';
function fixture() {
  const doc = {
    buffers: [{ byteLength: 12 }],
    bufferViews: [0, 4, 8].map((byteOffset) => ({ buffer: 0, byteOffset, byteLength: 4 })),
    accessors: [0, 1, 2].map((bufferView) => ({ bufferView, type: 'SCALAR', count: 1, componentType: 5126 })),
    images: [{ bufferView: 2 }],
    nodes: [{ mesh: 0 }, { mesh: 1 }],
    meshes: [0, 1].map((i) => ({
      primitives: [{ attributes: { POSITION: i }, indices: 2, targets: [{ POSITION: 1 }] }],
    })),
    skins: [{ inverseBindMatrices: 2 }],
    animations: [{ samplers: [{ input: 1, output: 2 }] }],
  };
  const json = new TextEncoder().encode(JSON.stringify(doc)),
    n = Math.ceil(json.length / 4) * 4;
  const data = new ArrayBuffer(40 + n),
    v = new DataView(data);
  [0x46546c67, 2, data.byteLength, n, 0x4e4f534a].forEach((x, i) => v.setUint32(4 * i, x, true));
  new Uint8Array(data, 20, n).fill(32).set(json);
  v.setUint32(20 + n, 12, true);
  v.setUint32(24 + n, 0x004e4942, true);
  // The last view collides under the rolling hash, but contains different bytes.
  new Uint8Array(data, 28 + n).set([0, 31, 0, 0, 0, 31, 0, 0, 1, 0, 0, 0]);
  return data;
}
it('deduplicates by exact bytes and repairs all core accessor and view references', () => {
  const bytes = compactGlb(fixture());
  expect(inspectGlb(bytes)).toMatchObject({
    buffers: [{ byteLength: 8 }],
    images: [{ bufferView: 1 }],
    skins: [{ inverseBindMatrices: 1 }],
    animations: [{ samplers: [{ input: 0, output: 1 }] }],
  });
  expect(new Uint8Array(bytes).slice(-8)).toEqual(new Uint8Array([0, 31, 0, 0, 1, 0, 0, 0]));
  expect(compactGlb(bytes)).toEqual(bytes);
});
it('reuses mesh definitions after remapping all primitive and morph indices', () => {
  const d = inspectGlb(compactGlb(fixture()));
  expect(d.nodes).toEqual([{ mesh: 0 }, { mesh: 0 }]);
  expect(d.meshes).toEqual([
    { primitives: [{ attributes: { POSITION: 0 }, indices: 1, targets: [{ POSITION: 0 }] }] },
  ]);
});

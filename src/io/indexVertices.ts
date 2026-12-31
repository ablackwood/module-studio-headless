import { BufferAttribute, BufferGeometry } from 'three';

// Operate on export-only geometry after normals, UVs, skinning, morphs and
// tangents are final. Preserve corner order, groups and per-face metadata.
export function indexExactVertices(g: BufferGeometry) {
  const attributes = [...Object.values(g.attributes), ...Object.values(g.morphAttributes).flat()];
  const n = g.getAttribute('position').count;
  if (!g.index || !attributes.every((a): a is BufferAttribute => a instanceof BufferAttribute && a.count === n))
    return;
  const streams = attributes.map((a) => ({
    bytes: new Uint8Array(a.array.buffer, a.array.byteOffset, a.array.byteLength),
    stride: a.itemSize * a.array.BYTES_PER_ELEMENT,
  }));
  const heads = new Map<number, number>(),
    links = new Int32Array(n),
    ids = new Uint32Array(n),
    keep: number[] = [];
  function equal(i: number, j: number) {
    for (const { bytes, stride } of streams)
      for (let k = 0; k < stride; k++) if (bytes[i * stride + k] !== bytes[j * stride + k]) return false;
    return true;
  }
  for (let i = 0; i < n; i++) {
    let hash = 2166136261;
    for (const { bytes, stride } of streams)
      for (let k = i * stride; k < (i + 1) * stride; k++) hash = Math.imul(hash ^ bytes[k], 16777619);
    const head = heads.get(hash) ?? -1;
    let match = head;
    while (match !== -1 && !equal(i, match)) match = links[match];
    if (match !== -1) {
      ids[i] = ids[match];
      continue;
    }
    ids[i] = keep.length;
    keep.push(i);
    links[i] = head;
    heads.set(hash, i);
  }
  if (keep.length === n) return;
  const compact = (a: BufferAttribute) => {
    const copy = new BufferAttribute(a.array.slice(0, keep.length * a.itemSize), a.itemSize, a.normalized);
    keep.forEach((old, i) => copy.copyAt(i, a, old));
    copy.name = a.name;
    copy.gpuType = a.gpuType;
    return copy;
  };
  for (const [key, a] of Object.entries(g.attributes)) g.setAttribute(key, compact(a as BufferAttribute));
  for (const targets of Object.values(g.morphAttributes))
    targets.forEach((a, i) => (targets[i] = compact(a as BufferAttribute)));
  g.setIndex(Array.from(g.index.array, (i) => ids[i]));
}

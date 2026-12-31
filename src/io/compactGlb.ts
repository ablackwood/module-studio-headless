import { inspectGlb } from './runtime';

type View = {
  extensions?: { EXT_meshopt_compression?: { byteLength: number } };
  buffer: number;
  byteOffset?: number;
  byteLength: number;
  byteStride?: number;
  target?: number;
};
type Accessor = {
  bufferView?: number;
  componentType: number;
  count: number;
  type: string;
  byteOffset?: number;
  sparse?: { indices: { bufferView: number }; values: { bufferView: number } };
};
type Attributes = Record<string, number>;
type Document = {
  buffers: { byteLength: number; extensions?: { EXT_meshopt_compression: { fallback: boolean } } }[];
  bufferViews: View[];
  accessors: Accessor[];
  meshes: {
    primitives: { attributes: Attributes; targets?: Attributes[]; indices?: number; mode?: number }[];
  }[];
  nodes: { mesh?: number; extensions?: { EXT_mesh_gpu_instancing?: { attributes: Attributes } } }[];
  images?: { bufferView: number }[];
  skins?: { inverseBindMatrices?: number }[];
  animations?: { samplers: { input: number; output: number }[] }[];
  extensionsRequired?: string[];
  extensionsUsed?: string[];
};
const align = (n: number) => Math.ceil(n / 4) * 4;
function pack(doc: Document, bin: Uint8Array) {
  const json = new TextEncoder().encode(JSON.stringify(doc)),
    size = align(json.length);
  const out = new ArrayBuffer(28 + size + align(bin.length)),
    v = new DataView(out);
  [0x46546c67, 2, out.byteLength, size, 0x4e4f534a].forEach((n, i) => v.setUint32(i * 4, n, true));
  new Uint8Array(out, 20, size).fill(32).set(json);
  v.setUint32(20 + size, align(bin.length), true);
  v.setUint32(24 + size, 0x004e4942, true);
  new Uint8Array(out, 28 + size).set(bin);
  return out;
}
// Return the original-to-unique index map. Hashes only select candidates.
function merge<T>(items: T[], key: (item: T) => string, same: (a: T, b: T) => boolean = () => true) {
  const buckets = new Map<string, number[]>(),
    unique: T[] = [];
  const map = items.map((item) => {
    const k = key(item),
      ids = buckets.get(k) ?? [];
    const found = ids.find((i) => same(item, unique[i]));
    if (found !== undefined) return found;
    const id = unique.push(item) - 1;
    ids.push(id);
    buckets.set(k, ids);
    return id;
  });
  return { unique, map };
}
// Only called on fresh GLTFExporter output, before reload validation.
export function compactGlb(bytes: ArrayBuffer) {
  const d = inspectGlb(bytes) as Document;
  if (
    !d.meshes ||
    !d.bufferViews ||
    !d.accessors ||
    d.extensionsUsed?.some(
      (x) =>
        !x.startsWith('KHR_materials_') &&
        !['EXT_mesh_gpu_instancing', 'KHR_texture_transform', 'KHR_mesh_quantization'].includes(x),
    )
  )
    return bytes;
  const start = 28 + new DataView(bytes).getUint32(12, true);
  const data = (v: View) => new Uint8Array(bytes, start + (v.byteOffset ?? 0), v.byteLength);
  const views = merge(
    d.bufferViews,
    (v) => {
      let h = 0;
      for (const b of data(v)) h = (Math.imul(h, 31) + b) | 0;
      return JSON.stringify({ ...v, byteOffset: 0 }) + ':' + h;
    },
    (a, b) => {
      const other = data(b);
      return data(a).every((v, i) => v === other[i]);
    },
  );
  const bin = new Uint8Array(views.unique.reduce((n, v) => n + align(v.byteLength), 0));
  let cursor = 0;
  d.bufferViews = views.unique.map((v) => {
    bin.set(data(v), cursor);
    const byteOffset = cursor;
    cursor += align(v.byteLength);
    return { ...v, byteOffset };
  });
  d.buffers[0].byteLength = bin.length;
  for (const ref of [...d.accessors, ...(d.images ?? [])]) {
    if (ref.bufferView !== undefined) ref.bufferView = views.map[ref.bufferView];
    if ('sparse' in ref && ref.sparse)
      for (const s of [ref.sparse.indices, ref.sparse.values]) s.bufferView = views.map[s.bufferView];
  }
  const access = merge(d.accessors, (a) => JSON.stringify(a));
  d.accessors = access.unique;
  for (const mesh of d.meshes)
    for (const p of mesh.primitives) {
      for (const attrs of [p.attributes, ...(p.targets ?? [])])
        for (const name in attrs) attrs[name] = access.map[attrs[name]];
      if (p.indices !== undefined) p.indices = access.map[p.indices];
    }
  for (const node of d.nodes ?? []) {
    const attrs = node.extensions?.EXT_mesh_gpu_instancing?.attributes;
    if (attrs) for (const key in attrs) attrs[key] = access.map[attrs[key]];
  }
  for (const anim of d.animations ?? [])
    for (const s of anim.samplers) {
      s.input = access.map[s.input];
      s.output = access.map[s.output];
    }
  for (const skin of d.skins ?? [])
    if (skin.inverseBindMatrices !== undefined)
      skin.inverseBindMatrices = access.map[skin.inverseBindMatrices];
  // Keep node identity, transforms, animation targets and mechanism indices intact.
  const meshes = merge(d.meshes, (mesh) => JSON.stringify(mesh));
  d.meshes = meshes.unique;
  for (const node of d.nodes) if (node.mesh !== undefined) node.mesh = meshes.map[node.mesh];
  return pack(d, bin);
}

const codec = 'EXT_meshopt_compression';
// Keep the uncompressed GLB if compression and extension headers cost more.
export async function compressGlb(bytes: ArrayBuffer) {
  const { MeshoptEncoder } = await import('meshoptimizer');
  await MeshoptEncoder.ready;
  const d = inspectGlb(bytes) as Document;
  const start = 28 + new DataView(bytes).getUint32(12, true);
  const bin = new Uint8Array(bytes, start);
  let written = 0,
    decoded = 0;
  const pieces: Uint8Array[] = [];
  const attrs = new Map<number, Accessor>();
  for (const a of d.accessors) if (a.bufferView !== undefined) attrs.set(a.bufferView, a);
  d.bufferViews = d.bufferViews.map((v, i) => {
    const raw = bin.subarray(v.byteOffset ?? 0, (v.byteOffset ?? 0) + v.byteLength);
    const a = attrs.get(i);
    const offset = written;
    const stride = a ? (v.byteStride ?? v.byteLength / a.count) : 0;
    if (
      a &&
      !a.sparse &&
      !a.byteOffset &&
      stride > 0 &&
      stride <= 256 &&
      stride % 4 === 0 &&
      Number.isInteger(stride) &&
      stride * a.count === v.byteLength &&
      v.target !== 34963
    ) {
      const encoded = MeshoptEncoder.encodeGltfBuffer(raw, a.count, stride, 'ATTRIBUTES');
      if (encoded.length + 160 < raw.length) {
        pieces.push(encoded);
        written += align(encoded.length);
        const byteOffset = decoded;
        decoded += align(v.byteLength);
        return {
          ...v,
          buffer: 1,
          byteOffset,
          extensions: {
            [codec]: {
              buffer: 0,
              byteOffset: offset,
              byteLength: encoded.length,
              byteStride: stride,
              count: a.count,
              mode: 'ATTRIBUTES',
            },
          },
        };
      }
    }
    pieces.push(raw);
    written += align(raw.length);
    return { ...v, byteOffset: offset };
  });
  if (!decoded) return bytes;
  d.buffers = [{ byteLength: written }, { byteLength: decoded, extensions: { [codec]: { fallback: true } } }];
  d.extensionsUsed = [...(d.extensionsUsed ?? []), codec];
  d.extensionsRequired = [...(d.extensionsRequired ?? []), codec];
  const data = new Uint8Array(written);
  let offset = 0;
  for (const part of pieces) {
    data.set(part, offset);
    offset += align(part.length);
  }
  const result = pack(d, data);
  return result.byteLength < bytes.byteLength ? result : bytes;
}

export function resourceUsage(bytes: ArrayBuffer, originalBytes: number) {
  const d = inspectGlb(bytes) as Document;
  const geometry = new Set<number>(),
    animation = new Set<number>();
  function add(set: Set<number>, i?: number) {
    if (i === undefined) return;
    const a = d.accessors[i];
    if (a.bufferView !== undefined) set.add(a.bufferView);
    if (a.sparse) {
      set.add(a.sparse.indices.bufferView);
      set.add(a.sparse.values.bufferView);
    }
  }
  for (const mesh of d.meshes ?? [])
    for (const p of mesh.primitives) {
      add(geometry, p.indices);
      for (const attrs of [p.attributes, ...(p.targets ?? [])])
        for (const i of Object.values(attrs)) add(geometry, i);
    }
  for (const skin of d.skins ?? []) add(geometry, skin.inverseBindMatrices);
  for (const anim of d.animations ?? [])
    for (const s of anim.samplers) {
      add(animation, s.input);
      add(animation, s.output);
    }
  const total = (ids: Set<number>, decoded = false) =>
    Array.from(ids).reduce((sum, i) => {
      const v = d.bufferViews[i];
      return sum + ((!decoded && v.extensions?.[codec]?.byteLength) || v.byteLength);
    }, 0);
  return {
    originalBytes,
    savedBytes: originalBytes - bytes.byteLength,
    meshDefinitions: d.meshes?.length ?? 0,
    meshInstances: d.nodes.filter((n) => n.mesh !== undefined).length,
    geometryBytes: total(geometry),
    animationBytes: total(animation),
    estimatedGeometryGpuBytes: total(geometry, true),
    decodedBufferBytes: d.bufferViews.reduce((n, v) => n + v.byteLength, 0),
    compression: d.extensionsRequired?.includes(codec) ? 'meshopt' : 'none',
  };
}

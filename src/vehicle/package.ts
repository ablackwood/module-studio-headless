import { mechanismAssetHash, mechanismGlbNodes } from '../io/mechanism';
import type { Profile } from './compiler';
import { declaration } from './schema';
import { type Sweep } from './clearance';
function encode(v: unknown) {
  return new TextEncoder().encode(
    JSON.stringify(v, (_, value) => {
      if (typeof value === 'number' && !Number.isFinite(value)) throw Error('Nonfinite motion data');
      return value;
    }),
  ).buffer;
}
function bindings(p: Profile, bytes: ArrayBuffer) {
  const { nodes, parents } = mechanismGlbNodes(bytes);
  const map: Record<string, number> = Object.create(null);
  for (const part of p.pieces) {
    const ids = nodes.flatMap((n, i) => (n.name === part.id ? [i] : []));
    if (ids.length !== 1) throw Error('Missing or ambiguous mesh ' + part.id);
    let index = ids[0],
      parent = part.parent;
    map[part.id] = index;
    for (let depth = 0; parent; depth++) {
      const f = p.frames.find((f) => f.id === parent);
      const next = parents.get(index);
      if (
        !f ||
        depth >= p.frames.length ||
        next === undefined ||
        (map[parent] !== undefined && map[parent] !== next)
      )
        throw Error('Rig mismatch ' + parent);
      const node = nodes[next];
      if (
        node.scale?.some((x) => x !== 1) ||
        f.position.some((x, i) => Math.abs(x - (node.translation?.[i] ?? 0)) > p.v.toleranceM)
      )
        throw Error('Frame transform mismatch ' + parent);
      map[parent] = index = next;
      parent = f.parent;
    }
  }
  if (new Set(Object.values(map)).size !== p.pieces.length + p.frames.length) throw Error('Incomplete rig');
  return map;
}
export async function vehicleSidecar(profile: Profile, bytes: ArrayBuffer) {
  const asset = { byteLength: bytes.byteLength, sha256: await mechanismAssetHash(bytes) };
  const data = { profile, asset, nodes: bindings(profile, bytes) };
  return { ...data, sha256: await mechanismAssetHash(encode(data)) };
}
export async function verifyVehicle(bytes: ArrayBuffer, text: string) {
  if (text.length > 4000000) throw Error('Oversize profile');
  const side = JSON.parse(text) as Awaited<ReturnType<typeof vehicleSidecar>>;
  const p = side.profile;
  if (
    p.schema !== 'vehicle-motion/v1' ||
    p.solver !== 1 ||
    p.missing.length ||
    p.pieces.length > 96 ||
    p.frames.length > 88
  )
    throw Error('Unsupported vehicle');
  declaration.parse(p.v);
  const expected = await vehicleSidecar(p, bytes);
  if (
    expected.sha256 !== side.sha256 ||
    JSON.stringify(side.asset) !== JSON.stringify(expected.asset) ||
    JSON.stringify(side.nodes) !== JSON.stringify(expected.nodes)
  )
    throw Error('Stale vehicle or rig');
  return expected;
}
// Part order follows the verified profile. Two times plus six coordinates per part.
export async function packSweep(result: Sweep, profileHash: string) {
  if (result.status !== 'feasible' || !result.slices.length) throw Error('Cannot persist failed motion');
  const count = result.slices.length,
    stride = 8 * (2 + 6 * result.bounds.length),
    buffer = new ArrayBuffer(count * stride),
    view = new DataView(buffer);
  let offset = 0;
  for (const slice of result.slices)
    for (const value of [slice.fromS, slice.toS, ...slice.boxes.flatMap((b) => [...b.min, ...b.max])]) {
      if (!Number.isFinite(value)) throw Error('Invalid sweep');
      view.setFloat64(offset, value, true);
      offset += 8;
    }
  return {
    buffer,
    header: {
      schema: 'sweeps/v1',
      profileHash,
      count,
      stride,
      offset: 0,
      byteOrder: 'LE',
      sha256: await mechanismAssetHash(buffer),
    },
  };
}
export async function unpackSweep(
  p: Profile,
  profileHash: string,
  header: Awaited<ReturnType<typeof packSweep>>['header'],
  buffer: ArrayBuffer,
) {
  if (
    header.schema !== 'sweeps/v1' ||
    header.profileHash !== profileHash ||
    header.byteOrder !== 'LE' ||
    header.offset !== 0 ||
    header.stride !== 8 * (2 + 6 * p.pieces.length) ||
    !Number.isInteger(header.count) ||
    header.count < 1 ||
    header.count > 30000 ||
    header.count * header.stride !== buffer.byteLength ||
    header.sha256 !== (await mechanismAssetHash(buffer))
  )
    throw Error('Stale sweep');
  const view = new DataView(buffer);
  let offset = 0;
  function read() {
    const v = view.getFloat64(offset, true);
    offset += 8;
    if (!Number.isFinite(v)) throw Error('Invalid sweep');
    return v;
  }
  return Array.from({ length: header.count }, () => ({
    fromS: read(),
    toS: read(),
    boxes: p.pieces.map(({ id, layer }) => ({
      id,
      layer,
      min: [read(), read(), read()],
      max: [read(), read(), read()],
    })),
  }));
}

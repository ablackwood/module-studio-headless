import { PNG } from 'pngjs';
import { BufferAttribute } from 'three';
import type { Part } from './lod';
import { consolidate } from './materials';
export function atlas(meshes: Part[]) {
  const colors = [...new Set(meshes.map((m) => m.material.color.getHex()))];
  if (colors.length > 4096) throw Error('Palette exceeds 4096 colors');
  const png = new PNG({ width: colors.length, height: 1 });
  const uv = new Map<number, number>();
  colors.forEach((c, i) => {
    png.data.writeUInt32BE(c * 256 + 255, i * 4);
    uv.set(c, (i + 0.5) / colors.length);
  });
  for (const m of meshes) {
    const a = new BufferAttribute(new Float32Array(2 * m.geometry.getAttribute('position').count), 2);
    const u = uv.get(m.material.color.getHex())!;
    for (let i = 0; i < a.count; i++) a.setXY(i, u, 0.5);
    m.geometry.setAttribute('uv', a);
  }
  consolidate(meshes, true);
  return PNG.sync.write(png);
}
// Embed an sRGB nearest-sampled palette without browser canvas APIs.
export function embed(bytes: ArrayBuffer, png: Buffer) {
  const src = Buffer.from(bytes),
    end = 20 + src.readUInt32LE(12);
  const d = JSON.parse(src.toString('utf8', 20, end));
  const data = src.subarray(end + 8);
  d.images = [{ mimeType: 'image/png', bufferView: d.bufferViews.length }];
  d.bufferViews.push({ buffer: 0, byteOffset: data.length, byteLength: png.length });
  d.samplers = [{ magFilter: 9728, minFilter: 9728, wrapS: 33071, wrapT: 33071 }];
  d.textures = [{ source: 0, sampler: 0 }];
  for (const m of d.materials) (m.pbrMetallicRoughness ??= {}).baseColorTexture = { index: 0 };
  d.buffers[0].byteLength = data.length + png.length;
  const json = Buffer.from(JSON.stringify(d));
  const size = Math.ceil(json.length / 4) * 4,
    bin = Math.ceil(d.buffers[0].byteLength / 4) * 4;
  const out = Buffer.alloc(28 + size + bin);
  src.copy(out, 0, 0, 20);
  out.writeUInt32LE(out.length, 8);
  out.writeUInt32LE(size, 12);
  out.fill(32, 20, 20 + size);
  json.copy(out, 20);
  out.writeUInt32LE(bin, 20 + size);
  out.write('BIN\0', 24 + size);
  data.copy(out, 28 + size);
  png.copy(out, 28 + size + data.length);
  return out;
}

import { MeshStandardMaterial, NoColorSpace, RepeatWrapping, SRGBColorSpace, Texture } from 'three';
import type { Asset, MaterialDefinition, Project } from '../model/types';

export const IMAGE_LIMITS = { maxBytes: 8 * 1024 * 1024, maxDimension: 4096, maxPixels: 16 * 1024 * 1024 } as const;

function assertDimensions(width: number, height: number): void {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0 ||
    width > IMAGE_LIMITS.maxDimension || height > IMAGE_LIMITS.maxDimension || width * height > IMAGE_LIMITS.maxPixels) {
    throw new Error('Image is too large or has invalid dimensions. Resize to at most 4096 × 4096 pixels before importing.');
  }
}

/** Inspect dimensions before handing compressed input to the browser decoder. */
function imageHeader(data: Uint8Array): { mimeType: Asset['mimeType']; width: number; height: number } {
  if (!data.length || data.length > IMAGE_LIMITS.maxBytes) throw new Error('Image must be nonempty and at most 8 MiB. Compress or resize it before importing.');
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (data.length >= 24 && [137, 80, 78, 71, 13, 10, 26, 10].every((v, i) => data[i] === v) &&
    view.getUint32(8) === 13 && view.getUint32(12) === 0x49484452) {
    const width = view.getUint32(16), height = view.getUint32(20);
    assertDimensions(width, height);
    return { mimeType: 'image/png', width, height };
  }
  if (data[0] === 0xff && data[1] === 0xd8) {
    let offset = 2;
    while (offset + 3 < data.length) {
      if (data[offset++] !== 0xff) break;
      while (data[offset] === 0xff) offset++;
      const marker = data[offset++];
      if (marker === 0xd9 || marker === 0xda) break;
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (offset + 2 > data.length) break;
      const length = view.getUint16(offset);
      if (length < 2 || offset + length > data.length) break;
      if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
        if (length < 8) break;
        const height = view.getUint16(offset + 3), width = view.getUint16(offset + 5);
        assertDimensions(width, height);
        return { mimeType: 'image/jpeg', width, height };
      }
      offset += length;
    }
  }
  throw new Error('Unsupported or damaged image. Choose a valid PNG or JPEG file (not SVG, GIF, or WebP).');
}

async function decode(data: Uint8Array, colorSpaceConversion: ColorSpaceConversion = 'default'): Promise<{ image: ImageBitmap; mimeType: Asset['mimeType']; width: number; height: number }> {
  const header = imageHeader(data);
  if (typeof createImageBitmap !== 'function') throw new Error('Image decoding requires a supported desktop browser with createImageBitmap.');
  let image: ImageBitmap;
  try {
    image = await createImageBitmap(new Blob([new Uint8Array(data)], { type: header.mimeType }), { imageOrientation: 'none', premultiplyAlpha: 'none', colorSpaceConversion });
  } catch {
    throw new Error('The browser could not decode this PNG/JPEG. Re-save it as a standard PNG or JPEG and try again.');
  }
  try {
    assertDimensions(image.width, image.height);
    if (image.width !== header.width || image.height !== header.height) throw new Error('Decoded image dimensions do not match its header. Re-save the image without orientation metadata.');
    return { image, ...header };
  } catch (error) {
    image.close();
    throw error;
  }
}

export { assertDimensions as assertImageDimensions, imageHeader as readImageHeader, decode as decodeImage };

export async function importImage(file: File): Promise<Asset> {
  if (file.size > IMAGE_LIMITS.maxBytes || file.size <= 0) throw new Error('Image must be nonempty and at most 8 MiB. Compress or resize it before importing.');
  const data = new Uint8Array(await file.arrayBuffer());
  const decoded = await decode(data);
  decoded.image.close();
  return { id: crypto.randomUUID(), filename: file.name, mimeType: decoded.mimeType, data, width: decoded.width, height: decoded.height };
}

/**
 * Returns an independently owned asset; never replaces or edits the original.
 * Normal maps use area-weighted, unpremultiplied, non-color vector sampling,
 * then normalization (zero-vector averages fall back to +Z). No green flip:
 * normalFlipY remains exclusively a material/export-derived pixel operation.
 */
export async function resizeImageAsset(asset: Asset, maxDimension: number, normalMap = false): Promise<Asset> {
  if (!Number.isInteger(maxDimension) || maxDimension < 1 || maxDimension > IMAGE_LIMITS.maxDimension) {
    throw new Error('Maximum image dimension must be an integer from 1 to 4096.');
  }
  if (typeof normalMap !== 'boolean') throw new Error('Normal map choice must be boolean.');
  const decoded = await decode(asset.data, normalMap ? 'none' : 'default');
  try {
    if (asset.width !== decoded.width || asset.height !== decoded.height || asset.mimeType !== decoded.mimeType) {
      throw new Error('Asset metadata does not match its image header.');
    }
    const scale = Math.min(1, maxDimension / Math.max(decoded.width, decoded.height));
    if (scale === 1) return { ...asset, id: crypto.randomUUID(), data: new Uint8Array(asset.data) };
    if (typeof document === 'undefined') throw new Error('Image resizing requires a browser canvas.');
    const width = Math.max(1, Math.round(decoded.width * scale)), height = Math.max(1, Math.round(decoded.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width; canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Canvas rendering is unavailable; enable browser graphics to resize images.');
    if (normalMap) {
      const input = document.createElement('canvas');
      input.width = decoded.width; input.height = decoded.height;
      const reader = input.getContext('2d', { willReadFrequently: true });
      if (!reader) throw new Error('Canvas pixel access is unavailable for normal map resizing.');
      reader.drawImage(decoded.image, 0, 0);
      const pixels = reader.getImageData(0, 0, input.width, input.height).data;
      const result = context.createImageData(width, height);
      const sx = input.width / width, sy = input.height / height;
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const left = x * sx, right = (x + 1) * sx, top = y * sy, bottom = (y + 1) * sy;
        let nx = 0, ny = 0, nz = 0, alpha = 0, weight = 0;
        for (let iy = Math.floor(top); iy < Math.min(input.height, Math.ceil(bottom)); iy++) {
          for (let ix = Math.floor(left); ix < Math.min(input.width, Math.ceil(right)); ix++) {
            const w = (Math.min(right, ix + 1) - Math.max(left, ix)) * (Math.min(bottom, iy + 1) - Math.max(top, iy));
            const offset = (iy * input.width + ix) * 4;
            let vx = pixels[offset] / 127.5 - 1, vy = pixels[offset + 1] / 127.5 - 1, vz = pixels[offset + 2] / 127.5 - 1;
            const length = Math.hypot(vx, vy, vz);
            if (length > 1e-8) { vx /= length; vy /= length; vz /= length; }
            else { vx = vy = 0; vz = 1; }
            nx += vx * w; ny += vy * w; nz += vz * w;
            alpha += pixels[offset + 3] * w; weight += w;
          }
        }
        const length = Math.hypot(nx, ny, nz);
        if (length > weight * 1e-8) { nx /= length; ny /= length; nz /= length; }
        else { nx = ny = 0; nz = 1; }
        const offset = (y * width + x) * 4;
        result.data[offset] = Math.round((nx + 1) * 127.5);
        result.data[offset + 1] = Math.round((ny + 1) * 127.5);
        result.data[offset + 2] = Math.round((nz + 1) * 127.5);
        result.data[offset + 3] = Math.round(alpha / weight);
      }
      context.putImageData(result, 0, 0);
    } else {
      context.imageSmoothingEnabled = true;
      context.imageSmoothingQuality = 'high';
      context.drawImage(decoded.image, 0, 0, width, height);
    }
    const blob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(value => value ? resolve(value) : reject(new Error('Could not encode the resized image as PNG.')), 'image/png'));
    const data = new Uint8Array(await blob.arrayBuffer()), header = imageHeader(data);
    if (header.mimeType !== 'image/png' || header.width !== width || header.height !== height) throw new Error('Resized image encoding returned unexpected dimensions or format.');
    return { id: crypto.randomUUID(), filename: `${asset.filename.replace(/\.[^.]+$/, '')}-${width}x${height}.png`,
      mimeType: 'image/png', width, height, data };
  } finally { decoded.image.close(); }
}

export async function createLabelAsset(text: string): Promise<Asset> {
  if (typeof document === 'undefined') throw new Error('Text labels require a browser canvas.');
  if (!text.trim()) throw new Error('Enter some text for the label.');
  if (text.length > 512) throw new Error('Labels are limited to 512 characters. Split longer text into multiple labels.');
  const canvas = document.createElement('canvas');
  canvas.width = 1024; canvas.height = 512;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas rendering is unavailable; enable browser graphics to create labels.');
  ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  let fontSize = 64;
  let lines: string[] = [];
  // Character wrapping also bounds single long words and part numbers.
  for (; fontSize >= 12; fontSize -= 2) {
    ctx.font = `600 ${fontSize}px sans-serif`;
    lines = [];
    for (const paragraph of text.split(/\r?\n/)) {
      let line = '';
      for (const character of paragraph) {
        if (line && ctx.measureText(line + character).width > 960) { lines.push(line); line = ''; }
        line += character;
      }
      lines.push(line);
    }
    if (lines.length * fontSize * 1.25 <= 448) break;
  }
  if (lines.length * fontSize * 1.25 > 448 || fontSize < 12) throw new Error('Label has too many lines. Shorten it or use fewer line breaks.');
  ctx.fillStyle = '#111111'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  const lineHeight = fontSize * 1.25;
  lines.forEach((line, i) => ctx.fillText(line, 512, 256 + (i - (lines.length - 1) / 2) * lineHeight));
  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(value => value ? resolve(value) : reject(new Error('Could not encode the label as PNG.')), 'image/png'));
  return { id: crypto.randomUUID(), filename: 'label.png', mimeType: 'image/png', width: 1024, height: 512, data: new Uint8Array(await blob.arrayBuffer()) };
}

export async function createMaterial(definition: MaterialDefinition, project: Project): Promise<MeshStandardMaterial> {
  if (![definition.roughness, definition.metalness].every(v => Number.isFinite(v) && v >= 0 && v <= 1)) {
    throw new Error('Material roughness and metalness must be between zero and one.');
  }
  if (![...definition.textureRepeat, ...definition.textureOffset, definition.textureRotation].every(Number.isFinite)) {
    throw new Error('Texture repeat, offset, and rotation must be finite numbers.');
  }
  const material = new MeshStandardMaterial({
    name: definition.name, color: definition.color, roughness: definition.roughness,
    metalness: definition.metalness, flatShading: definition.flatShading,
    transparent: definition.alphaMode === 'blend',
  });
  const texture = async (id: string, color: boolean): Promise<Texture> => {
    const asset = project.assetsById[id];
    if (!asset) throw new Error(`Texture asset "${id}" is missing. Reimport the image or clear the texture assignment.`);
    const { image } = await decode(asset.data, color ? 'default' : 'none');
    // Canvas preserves ordinary Texture.flipY behavior in both WebGL and GLTFExporter.
    // Three ignores flipY for ImageBitmap textures, which can disagree with export.
    let canvas: HTMLCanvasElement;
    try {
      canvas = document.createElement('canvas');
      canvas.width = image.width; canvas.height = image.height;
      const context = canvas.getContext('2d', { willReadFrequently: !color && definition.normalFlipY });
      if (!context) throw new Error('Canvas rendering is unavailable; enable browser graphics to use textures.');
      context.drawImage(image, 0, 0);
      if (!color && definition.normalFlipY) {
        // glTF's normal scale is scalar: its exporter ignores normalScale.y.
        // Bake green inversion into derived pixels, never the persisted original asset.
        const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
        for (let i = 1; i < pixels.data.length; i += 4) pixels.data[i] = 255 - pixels.data[i];
        context.putImageData(pixels, 0, 0);
      }
    } finally {
      image.close();
    }
    const map = new Texture(canvas);
    map.colorSpace = color ? SRGBColorSpace : NoColorSpace;
    map.wrapS = map.wrapT = RepeatWrapping;
    map.repeat.fromArray(definition.textureRepeat);
    map.offset.fromArray(definition.textureOffset);
    map.rotation = definition.textureRotation;
    map.needsUpdate = true;
    return map;
  };
  try {
    if (definition.baseColorAssetId) material.map = await texture(definition.baseColorAssetId, true);
    if (definition.normalAssetId) material.normalMap = await texture(definition.normalAssetId, false);
    material.normalScale.set(1, 1);
    return material;
  } catch (error) {
    disposeMaterial(material);
    throw error;
  }
}

export function disposeMaterial(material: MeshStandardMaterial): void {
  const textures = new Set([material.map, material.normalMap]);
  for (const texture of textures) {
    if (!texture) continue;
    texture.dispose();
    const image = texture.image as { close?: () => void } | undefined;
    image?.close?.();
  }
  material.map = null;
  material.normalMap = null;
  material.dispose();
}

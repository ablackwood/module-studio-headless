import type { Asset } from '../model/types';
import { assertImageDimensions, decodeImage, IMAGE_LIMITS, readImageHeader } from './materials';

export interface HeightNormalOptions {
  strength: number;
  channel: 'luminance' | 'alpha';
  boundary: 'clamp' | 'wrap';
}

function checkedOptions(options: HeightNormalOptions): HeightNormalOptions {
  if (!options || typeof options !== 'object' || !Number.isFinite(options.strength) ||
    options.strength < 0 || options.strength > 100) {
    throw new Error('Height normal strength must be a finite number from 0 to 100.');
  }
  if (options.channel !== 'luminance' && options.channel !== 'alpha') {
    throw new Error('Height channel must be luminance or alpha.');
  }
  if (options.boundary !== 'clamp' && options.boundary !== 'wrap') {
    throw new Error('Height boundary must be clamp or wrap.');
  }
  return { strength: options.strength, channel: options.channel, boundary: options.boundary };
}

const linearSRGB = Float64Array.from({ length: 256 }, (_, value) => {
  const encoded = value / 255;
  return encoded <= 0.04045 ? encoded / 12.92 : ((encoded + 0.055) / 1.055) ** 2.4;
});

/**
 * RGBA rows run top to bottom. RGB is sRGB-encoded: luminance is linear-light
 * Rec.709 (0.2126 R + 0.7152 G + 0.0722 B), ignoring alpha; alpha is linear A/255.
 * Centered differences sample immediate neighbors with clamped or periodic
 * addressing. Clamp duplicates the edge sample (half the interior ramp slope).
 * Texel spacing is 1/width, 1/height: the whole image spans a unit UV square,
 * independently of aspect ratio. Strength is height per UV unit, not per pixel;
 * equivalent sampled UV slopes therefore agree across resolutions/aspect ratios.
 * +X points right, tangent +Y points up, and +Z points out of the surface.
 * Thus normalize(-strength*dH/du, +strength*dH/dRasterV, 1).
 * Encode non-color XYZ as round((n+1)*127.5), with opaque alpha. Quantization
 * introduces at most sqrt(3)/255 vector error; no material green flip is baked.
 */
export function heightPixelsToNormal(data: Uint8ClampedArray, width: number, height: number,
  options: HeightNormalOptions): Uint8ClampedArray {
  const { strength, channel, boundary } = checkedOptions(options);
  assertImageDimensions(width, height);
  if (!(data instanceof Uint8ClampedArray) || data.length !== width * height * 4) {
    throw new Error('Height pixels must be a Uint8ClampedArray of exactly width × height × 4 RGBA bytes.');
  }
  const result = new Uint8ClampedArray(data.length);
  const sample = (x: number, y: number): number => {
    const offset = (y * width + x) * 4;
    return channel === 'alpha' ? data[offset + 3] / 255 :
      0.2126 * linearSRGB[data[offset]] + 0.7152 * linearSRGB[data[offset + 1]] + 0.0722 * linearSRGB[data[offset + 2]];
  };
  for (let y = 0; y < height; y++) {
    const top = y > 0 ? y - 1 : boundary === 'wrap' ? height - 1 : 0;
    const bottom = y + 1 < height ? y + 1 : boundary === 'wrap' ? 0 : height - 1;
    for (let x = 0; x < width; x++) {
      const left = x > 0 ? x - 1 : boundary === 'wrap' ? width - 1 : 0;
      const right = x + 1 < width ? x + 1 : boundary === 'wrap' ? 0 : width - 1;
      const nx = strength === 0 ? 0 : -strength * width * (sample(right, y) - sample(left, y)) / 2;
      const ny = strength === 0 ? 0 : strength * height * (sample(x, bottom) - sample(x, top)) / 2;
      const length = Math.hypot(nx, ny, 1), offset = (y * width + x) * 4;
      result[offset] = Math.round((nx / length + 1) * 127.5);
      result[offset + 1] = Math.round((ny / length + 1) * 127.5);
      result[offset + 2] = Math.round((1 / length + 1) * 127.5);
      result[offset + 3] = 255;
    }
  }
  return result;
}

/** Explicit height-field conversion, never inferred geometry from a photograph.
 * Browser decoding/canvas use their default sRGB color management for the
 * luminance input. Output vectors are written directly, without a color transfer.
 * Snapshot options/metadata before awaiting; copy bytes through the shared decoder
 * so immutable EditorStore proxies never reach Blob APIs. The source is untouched.
 */
export async function generateNormalAsset(asset: Asset, options: HeightNormalOptions): Promise<Asset> {
  const settings = checkedOptions(options);
  if (!asset || typeof asset !== 'object' || !(asset.data instanceof Uint8Array) ||
    typeof asset.filename !== 'string' || typeof asset.id !== 'string' ||
    (asset.mimeType !== 'image/png' && asset.mimeType !== 'image/jpeg')) {
    throw new Error('Height input must be a PNG or JPEG asset with Uint8Array bytes and valid metadata.');
  }
  const source = { ...asset };
  assertImageDimensions(source.width, source.height);
  const decoded = await decodeImage(source.data);
  try {
    if (source.width !== decoded.width || source.height !== decoded.height || source.mimeType !== decoded.mimeType) {
      throw new Error('Asset metadata does not match its image header.');
    }
    if (typeof document === 'undefined') throw new Error('Height normal generation requires a browser canvas.');
    const canvas = document.createElement('canvas');
    canvas.width = decoded.width; canvas.height = decoded.height;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('Canvas pixel access is unavailable for height normal generation.');
    context.drawImage(decoded.image, 0, 0);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    const result = context.createImageData(canvas.width, canvas.height);
    result.data.set(heightPixelsToNormal(pixels, canvas.width, canvas.height, settings));
    context.putImageData(result, 0, 0);
    const blob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(value => value ? resolve(value) : reject(new Error('Could not encode the generated normal map as PNG.')), 'image/png'));
    if (blob.size <= 0 || blob.size > IMAGE_LIMITS.maxBytes) {
      throw new Error('Generated normal PNG must be nonempty and at most 8 MiB. Resize the height input first.');
    }
    const data = new Uint8Array(await blob.arrayBuffer()), header = readImageHeader(data);
    if (header.mimeType !== 'image/png' || header.width !== decoded.width || header.height !== decoded.height) {
      throw new Error('Generated normal encoding returned unexpected dimensions or format.');
    }
    return { id: crypto.randomUUID(), filename: `${source.filename.replace(/\.[^.]+$/, '')}-normal.png`,
      mimeType: 'image/png', width: decoded.width, height: decoded.height, data };
  } finally {
    decoded.image.close();
  }
}

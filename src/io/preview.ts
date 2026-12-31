import { PNG } from 'pngjs';
import { Box3, Color, Matrix3, Matrix4, Mesh, MeshStandardMaterial, Object3D, SkinnedMesh, Vector3 } from 'three';

export const previewViews = ['iso', 'front', 'right', 'top', 'sheet'] as const;
export type PreviewView = typeof previewViews[number];
export interface PreviewLighting {
  frame?: Box3;
  fill?: number;
  shading?: 'flat' | 'smooth';
  shadows?: boolean;
}
const directions = {
  iso: new Vector3(1, 1, 1),
  front: new Vector3(0, 0, 1),
  right: new Vector3(1, 0, 0),
  top: new Vector3(0, 1, 0),
  bottom: new Vector3(0, -1, 0),
  left: new Vector3(-1, 0, 0),
  back: new Vector3(0, 0, -1),
  reverse: new Vector3(-1, 1, -1),
};
const light = new Vector3(-0.45, 0.8, 0.55).normalize();
const halfVector = light.clone().add(new Vector3(0, 0, 1)).normalize();
const lightRotation = new Matrix4().lookAt(light, new Vector3(), new Vector3(0, 1, 0)).transpose();
const linearToSrgb = Uint8Array.from({ length: 4097 }, (_, i) => new Color(i / 4096, 0, 0).getHex() >> 16);
function channel(linear: number) {
  return linearToSrgb[Math.round(Math.min(1, Math.max(0, linear)) * 4096)];
}

type Shader = (x: number, y: number, z: number, u: number, v: number) => number;

function triangle(a: Vector3, b: Vector3, c: Vector3, size: number,
  depth: Float64Array | Float32Array, pixels?: Uint32Array, shade?: Shader) {
  const ab = new Vector3().subVectors(b, a);
  const ac = new Vector3().subVectors(c, a);
  const area = ab.x * ac.y - ab.y * ac.x;
  if (Math.abs(area) < 1e-9) return;
  const left = Math.max(0, Math.ceil(Math.min(a.x, b.x, c.x)));
  const right = Math.min(size - 1, Math.floor(Math.max(a.x, b.x, c.x)));
  const bottom = Math.max(0, Math.ceil(Math.min(a.y, b.y, c.y)));
  const top = Math.min(size - 1, Math.floor(Math.max(a.y, b.y, c.y)));
  for (let y = bottom; y <= top; y++) {
    for (let x = left; x <= right; x++) {
      const u = ((x - a.x) * ac.y - (y - a.y) * ac.x) / area;
      const v = ((y - a.y) * ab.x - (x - a.x) * ab.y) / area;
      if (u < -1e-9 || v < -1e-9 || u + v > 1 + 1e-9) continue;
      const z = a.z + u * ab.z + v * ac.z;
      const i = (size - 1 - y) * size + x;
      if (z <= depth[i]) continue;
      depth[i] = z;
      if (pixels && shade) pixels[i] = shade(x, y, z, u, v);
    }
  }
}

// The light sees the same fitted model from a different orthographic direction.
// All coordinates are in supersampled pixels, independent of the model's units.
class ShadowMap {
  private readonly depth: Float32Array;
  private readonly center: number;
  private readonly scale: number;

  constructor(private readonly size: number, radius: number) {
    this.center = (size - 1) / 2;
    this.scale = (this.center - 4) / radius;
    this.depth = new Float32Array(size * size).fill(-Infinity);
  }

  add(mesh: Mesh, vertices: Vector3[]) {
    const offset = new Vector3(this.center, this.center, 0);
    const points = vertices.map(p => new Vector3(p.x - this.center, p.y - this.center, p.z)
      .applyMatrix4(lightRotation).multiplyScalar(this.scale).add(offset));
    const index = mesh.geometry.index;
    const point = (i: number) => points[index ? index.getX(i) : i];
    for (let i = 0; i < (index?.count ?? points.length); i += 3) {
      triangle(point(i), point(i + 1), point(i + 2), this.size, this.depth);
    }
  }

  // The floor is only a backdrop. Filter its shadow separately so a broad soft
  // edge never bleeds into a part, an inspection view or the transparent mask.
  floorShadow(ground: Vector3, level: number, depth: Float64Array, pixels: Uint32Array) {
    const shadow = this.receiver(ground);
    const size = this.size;
    const mid = (size - 1) / 2, tile = size / 2;
    const mask = new Float32Array(tile * tile);
    for (let y = 0; y < tile; y++) {
      for (let x = 0; x < tile; x++) {
        const sx = 2 * x + 0.5, sy = size - 1.5 - 2 * y;
        const z = (level - ground.x * (sx - mid) - ground.y * (sy - mid)) / ground.z;
        mask[y * tile + x] = shadow(sx, sy, z);
      }
    }
    const radius = Math.max(1, Math.round(tile * 0.012));
    const temp = new Float32Array(mask.length);
    function blurRows(input: Float32Array, output: Float32Array) {
      for (let y = 0; y < tile; y++) {
        let sum = 0;
        for (let x = -radius; x < tile; x++) {
          if (x + radius < tile) sum += input[y * tile + x + radius];
          if (x > radius) sum -= input[y * tile + x - radius - 1];
          if (x >= 0) output[x * tile + y] = sum / (2 * radius + 1);
        }
      }
    }
    // Each pass transposes the result, so the next pass blurs the other axis.
    for (let pass = 0; pass < 2; pass++) {
      blurRows(mask, temp);
      blurRows(temp, mask);
    }
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const i = y * size + x;
        if (depth[i] !== -Infinity) continue;
        const edge = Math.min(x, y, size - 1 - x, size - 1 - y);
        const fade = Math.min(1, edge / (0.13 * size));
        const shade = Math.round(40 * fade * fade * (3 - 2 * fade) * mask[(y >> 1) * tile + (x >> 1)]);
        pixels[i] -= shade * 0x010101;
      }
    }
  }

  receiver(normal: Vector3) {
    const n = normal.clone().transformDirection(lightRotation);
    if (n.z <= 0.02) return () => 0;
    // Compare against the receiver plane at each tap, not the center depth.
    // This keeps grazing faces from casting striped shadows onto themselves.
    const slopeX = -n.x / n.z, slopeY = -n.y / n.z;
    const m = lightRotation.elements;
    return (x: number, y: number, z: number) => {
      x -= this.center;
      y -= this.center;
      const sx = (m[0] * x + m[4] * y + m[8] * z) * this.scale + this.center;
      const sy = (m[1] * x + m[5] * y + m[9] * z) * this.scale + this.center;
      const sz = (m[2] * x + m[6] * y + m[10] * z) * this.scale;
      const cx = Math.round(sx), cy = Math.round(sy);
      if (cx < 2 || cy < 2 || cx >= this.size - 2 || cy >= this.size - 2) return 0;
      let occluded = 0, weight = 0;
      for (let j = cy - 2; j <= cy + 2; j++) {
        const row = (this.size - 1 - j) * this.size;
        const wy = 2.5 - Math.abs(j - sy);
        const plane = sz + (j - sy) * slopeY + 0.25;
        for (let i = cx - 2; i <= cx + 2; i++) {
          const w = wy * (2.5 - Math.abs(i - sx));
          if (this.depth[row + i] > plane + (i - sx) * slopeX) occluded += w;
          weight += w;
        }
      }
      return occluded / weight;
    };
  }
}

function surface(material: MeshStandardMaterial, face: Vector3, normals: Vector3[] | undefined,
  a: number, b: number, c: number, shadows?: ShadowMap, tint?: Color): Shader {
  const shadow = shadows?.receiver(face);
  const color = tint ?? material.color;
  const flat = color.clone().multiplyScalar(0.4 + 0.85 * Math.max(0, face.dot(light)));
  const rgb = flat.getHex();
  if (!normals && !shadow) return () => rgb;
  const normal = new Vector3();
  const exponent = 8 + 120 * (1 - material.roughness) ** 2;
  const gloss = (0.08 + 0.5 * material.metalness) * (1 - 0.65 * material.roughness);
  return (x, y, z, u, v) => {
    const visibility = shadow ? 1 - shadow(x, y, z) : 1;
    if (!normals && visibility === 1) return rgb;
    if (normals) {
      normal.copy(normals[a]).multiplyScalar(1 - u - v)
        .addScaledVector(normals[b], u).addScaledVector(normals[c], v).normalize();
      if (normal.dot(face) < 0) normal.negate();
    } else normal.copy(face);
    const key = Math.max(0, normal.dot(light));
    const fill = normals ? 0.34 + 0.1 * normal.y + 0.1 * (1 - Math.abs(normal.z)) : 0.4;
    const diffuse = fill + 0.85 * key * visibility;
    const specular = normals && key > 0
      ? gloss * visibility * Math.pow(Math.max(0, normal.dot(halfVector)), exponent) : 0;
    return (channel(color.r * diffuse + specular) << 16)
      | (channel(color.g * diffuse + specular) << 8) | channel(color.b * diffuse + specular);
  };
}

function drawView(scene: Object3D, view: keyof typeof directions, image: PNG, tile: number, x0: number, y0: number,
  transparent: boolean, lighting: PreviewLighting) {
  const up = view === 'bottom' ? new Vector3(0, 0, 1) : view === 'top' ? new Vector3(0, 0, -1) : new Vector3(0, 1, 0);
  const rotation = new Matrix4().lookAt(directions[view], new Vector3(), up).transpose();
  const bounds = new Box3();
  const meshes: { mesh: Mesh; vertices: Vector3[]; normals?: Vector3[] }[] = [];
  const smooth = lighting.shading !== 'flat';
  let floor = Infinity;
  scene.traverseVisible(mesh => {
    if (!(mesh instanceof Mesh)) return;
    const vertices = Array.from({ length: mesh.geometry.getAttribute('position').count }, (_, index) => {
      const point = mesh.getVertexPosition(index, new Vector3()).applyMatrix4(mesh.matrixWorld);
      floor = Math.min(floor, point.y);
      point.applyMatrix4(rotation);
      bounds.expandByPoint(point);
      return point;
    });
    const attribute = mesh.geometry.getAttribute('normal');
    const deformed = mesh instanceof SkinnedMesh || mesh.morphTargetInfluences?.some(weight => weight !== 0);
    const matrix = new Matrix3().getNormalMatrix(new Matrix4().multiplyMatrices(rotation, mesh.matrixWorld));
    const normals = smooth && attribute && !deformed
      ? vertices.map((_, i) => new Vector3().fromBufferAttribute(attribute, i).applyNormalMatrix(matrix))
      : undefined;
    meshes.push({ mesh, vertices, normals });
  });
  if (lighting.frame) bounds.copy(lighting.frame).applyMatrix4(rotation);
  const span = bounds.getSize(new Vector3());
  const extent = Math.max(span.x, span.y);
  if (!Number.isFinite(extent) || extent <= 0) throw new Error(`No renderable geometry in ${view} view.`);

  // Rasterize at twice the output resolution for four coverage samples per pixel.
  const size = tile * 2;
  const depth = new Float64Array(size * size).fill(-Infinity);
  const pixels = new Uint32Array(size * size);
  if (!transparent) pixels.fill(0xf1f4f8);
  const center = bounds.getCenter(new Vector3());
  const scale = (lighting.fill ?? 0.86) * size / extent;
  const shadows = (lighting.shadows ?? smooth) ? new ShadowMap(size, span.length() * scale / 2) : undefined;
  for (const { mesh, vertices } of meshes) {
    for (const point of vertices) {
      point.sub(center).multiplyScalar(scale);
      point.x += (size - 1) / 2;
      point.y += (size - 1) / 2;
    }
    shadows?.add(mesh, vertices);
  }
  for (const { mesh, vertices, normals } of meshes) {
    const { index, groups } = mesh.geometry;
    const vertex = (i: number) => index ? index.getX(i) : i;
    const ranges = Array.isArray(mesh.material) ? groups : [{ start: 0, count: index?.count ?? vertices.length }];
    for (const range of ranges) {
      const material = Array.isArray(mesh.material) ? mesh.material[range.materialIndex ?? 0] : mesh.material;
      if (!(material instanceof MeshStandardMaterial)) throw new Error('Expected a standard export material.');
      for (let i = range.start; i < range.start + range.count; i += 3) {
        const a = vertex(i), b = vertex(i + 1), c = vertex(i + 2);
        const face = new Vector3().subVectors(vertices[b], vertices[a])
          .cross(new Vector3().subVectors(vertices[c], vertices[a])).normalize();
        if (face.z < 0) face.negate();
        const colors = material.vertexColors && mesh.geometry.getAttribute('color');
        // Faceted assets store the same linear tint on each corner.
        const tint = colors ? new Color().fromBufferAttribute(colors, a).multiply(material.color) : undefined;
        const shade = surface(material, face, material.flatShading ? undefined : normals, a, b, c, shadows, tint);
        triangle(vertices[a], vertices[b], vertices[c], size, depth, pixels, shade);
      }
    }
  }
  if (!depth.some(z => z > -Infinity)) throw new Error(`No visible triangles in ${view} view.`);
  if (shadows && !transparent && view === 'iso') {
    const ground = new Vector3(0, 1, 0).transformDirection(rotation);
    shadows.floorShadow(ground, (floor - center.dot(ground)) * scale, depth, pixels);
  }
  const covered = (index: number) => depth[index] === -Infinity ? 0 : 1;
  for (let y = 0; y < tile; y++) {
    for (let x = 0; x < tile; x++) {
      const p = 2 * (y * size + x);
      const offset = ((y0 + y) * image.width + x0 + x) * 4;
      // PNG uses straight alpha: average only covered samples on transparent edges.
      const samples = transparent ? covered(p) + covered(p + 1) + covered(p + size) + covered(p + size + 1) : 4;
      if (!samples) {
        image.data.fill(0, offset, offset + 4);
        continue;
      }
      for (let channel = 0; channel < 3; channel++) {
        const shift = 16 - 8 * channel;
        const sum = ((pixels[p] >> shift) & 255) + ((pixels[p + 1] >> shift) & 255)
          + ((pixels[p + size] >> shift) & 255) + ((pixels[p + size + 1] >> shift) & 255);
        image.data[offset + channel] = Math.round(sum / samples);
      }
      image.data[offset + 3] = Math.round(255 * samples / 4);
    }
  }
}

export function renderPreview(scene: Object3D, view: PreviewView | keyof typeof directions, size: number, transparent = false,
  lighting: PreviewLighting = {}) {
  scene.updateMatrixWorld(true);
  const image = new PNG({ width: size, height: size });
  if (view === 'sheet') {
    const tile = size / 2;
    drawView(scene, 'iso', image, tile, 0, 0, transparent, lighting);
    drawView(scene, 'front', image, tile, tile, 0, transparent, lighting);
    drawView(scene, 'right', image, tile, 0, tile, transparent, lighting);
    drawView(scene, 'top', image, tile, tile, tile, transparent, lighting);
  } else {
    drawView(scene, view, image, size, 0, 0, transparent, lighting);
  }
  return PNG.sync.write(image);
}

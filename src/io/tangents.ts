import { BufferGeometry, Float32BufferAttribute, Matrix3, Vector2, Vector3 } from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import * as MikkTSpace from 'three/addons/libs/mikktspace.module.js';
import type { Project } from '../model/types';

// Three ships the WASM as an embedded data URI: no network service/dependency.
// Module initialization keeps synchronous geometryStats on the exact export path.
await MikkTSpace.ready;

export type NormalUvPolicy = {
  repeat: [number, number]; offset: [number, number]; rotation: number;
} | null;

export function exportNormalMappingPolicy(geometry: BufferGeometry, project: Project, materialId?: string): NormalUvPolicy[] {
  const slots = geometry.userData.materialIds as (string | null)[] | undefined;
  return (slots ?? [null]).map(id => {
    const effectiveId = id ?? materialId, material = effectiveId ? project.materialsById[effectiveId] : undefined;
    return material?.normalAssetId ? {
      repeat: [...material.textureRepeat], offset: [...material.textureOffset], rotation: material.textureRotation,
    } : null;
  });
}

/**
 * Consumes owned geometry. Mikk requires corners, not a welded index. Generate
 * separately per material slot, using that normal map's transformed UVs; keep
 * authored UV0 and KHR texture transforms untouched. Reindex *after* tangents so
 * mirrored UV handedness, hard normals, UV seams and slot policies cannot weld.
 */
export function prepareTangents(source: BufferGeometry, policies: readonly NormalUvPolicy[]): BufferGeometry {
  if (!policies.some(Boolean)) return source;
  let geometry = source;
  try {
    if (!MikkTSpace.isReady) throw new Error('Portable MikkTSpace tangent generation is unavailable.');
    const corners = geometry.index ? geometry.toNonIndexed() : geometry.clone();
    corners.userData = structuredClone(geometry.userData);
    geometry.dispose(); geometry = corners;
    delete geometry.userData.topology;
    const position = geometry.getAttribute('position'), normal = geometry.getAttribute('normal'), uv = geometry.getAttribute('uv');
    if (!position || !normal || !uv) throw new Error('Normal maps require positions, normals and nondegenerate UVs.');
    const tangent = new Float32Array(position.count * 4);
    const groups = geometry.groups.length ? geometry.groups : [{ start: 0, count: position.count, materialIndex: 0 }];
    const n = new Vector3(), t = new Vector3(), point = new Vector2();
    for (const group of groups) {
      const policy = policies[group.materialIndex ?? 0];
      if (!policy) {
        // glTF attributes cover the entire geometry, including untextured slots.
        for (let i = group.start; i < group.start + group.count; i++) {
          n.fromBufferAttribute(normal, i).normalize();
          t.set(Math.abs(n.x) < 0.9 ? 1 : 0, Math.abs(n.x) < 0.9 ? 0 : 1, 0).addScaledVector(n, - (Math.abs(n.x) < 0.9 ? n.x : n.y)).normalize();
          tangent.set([t.x, t.y, t.z, 1], i * 4);
        }
        continue;
      }
      if (![...policy.repeat, ...policy.offset, policy.rotation].every(Number.isFinite) || policy.repeat.some(value => value === 0)) {
        throw new Error('Normal-map texture repeat must be nonzero and its UV transform finite.');
      }
      const matrix = new Matrix3().setUvTransform(...policy.offset, ...policy.repeat, policy.rotation, 0, 0);
      const positions = new Float32Array(group.count * 3), normals = new Float32Array(group.count * 3), texcoords = new Float32Array(group.count * 2);
      for (let i = 0; i < group.count; i++) {
        const corner = group.start + i;
        positions.set([position.getX(corner), position.getY(corner), position.getZ(corner)], i * 3);
        normals.set([normal.getX(corner), normal.getY(corner), normal.getZ(corner)], i * 3);
        point.set(uv.getX(corner), uv.getY(corner)).applyMatrix3(matrix);
        texcoords.set([point.x, point.y], i * 2);
      }
      for (let i = 0; i < group.count; i += 3) {
        const a = i * 2, b = a + 2, c = a + 4;
        const ux = texcoords[b] - texcoords[a], uy = texcoords[b + 1] - texcoords[a + 1];
        const vx = texcoords[c] - texcoords[a], vy = texcoords[c + 1] - texcoords[a + 1];
        const determinant = ux * vy - uy * vx;
        if (!Number.isFinite(determinant) || Math.abs(determinant) <= 1e-7 * Math.hypot(ux, uy) * Math.hypot(vx, vy)) {
          throw new Error('Normal-mapped triangles have degenerate UVs. Reproject UVs or repair the texture transform before export.');
        }
      }
      const generated = MikkTSpace.generateTangents(positions, normals, texcoords);
      if (generated.length !== group.count * 4) throw new Error('MikkTSpace returned incomplete tangents.');
      for (let i = 0; i < group.count; i++) {
        const offset = i * 4;
        t.fromArray(generated, offset); n.fromBufferAttribute(normal, group.start + i);
        if (![t.x, t.y, t.z, generated[offset + 3]].every(Number.isFinite) ||
          Math.abs(t.length() - 1) > 1e-4 || Math.abs(n.dot(t)) > 1e-4 || Math.abs(generated[offset + 3]) !== 1) {
          throw new Error('MikkTSpace could not generate finite orthonormal tangent frames.');
        }
        // UVs stay V-up; export flips image rows, not UVs or vector components.
        // Negating Mikk's sign here reverses green relative to viewport derivatives.
        tangent.set([t.x, t.y, t.z, generated[offset + 3]], (group.start + i) * 4);
      }
    }
    geometry.setAttribute('tangent', new Float32BufferAttribute(tangent, 4));
    const indexed = mergeVertices(geometry, 1e-8);
    indexed.userData = structuredClone(geometry.userData);
    geometry.dispose(); geometry = indexed;
    geometry.setDrawRange(0, geometry.index!.count);
    geometry.computeBoundingBox(); geometry.computeBoundingSphere();
    return geometry;
  } catch (error) { geometry.dispose(); throw error; }
}

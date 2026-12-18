import { z } from 'zod';
import { Vector3 } from 'three';
import type { GeometrySource, EditableMeshSource } from '../model/types';
import { newId } from '../model/helpers';
import { rebuildEdges, validateEditableMesh, createEditablePrimitive } from '../topology';
import { compileGeometry } from '../geometry/compile';
import { createProject } from '../model/document';
import { validateCadFeature } from '../cad/validation';

const coordinate = z.number().finite().min(-10).max(10);
const length = z.number().min(.00001).max(10);
const vec3 = z.tuple([coordinate, coordinate, coordinate]);
const segments = z.number().int().min(4).max(64).default(8);
export const modelingMeshFeatureInput = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('mesh-primitive'), primitive: z.enum(['box', 'cylinder', 'profile']),
    dimensions: z.tuple([length, length, length]), segments,
    profile: z.array(z.tuple([coordinate, coordinate])).min(3).max(32).optional() }).strict(),
  z.object({ kind: z.literal('mesh-revolve'),
    profile: z.array(z.tuple([z.number().min(0).max(10), coordinate])).min(3).max(32),
    segments }).strict(),
  z.object({ kind: z.literal('mesh-tube-path'), points: z.array(vec3).min(2).max(32),
    radii: z.array(length).min(2).max(32), segments: segments.default(6) }).strict(),
]);
export type ModelingMeshFeature = z.infer<typeof modelingMeshFeatureInput>;
export function isModelingMeshFeature(value: { kind: string }): value is ModelingMeshFeature {
  return ['mesh-primitive', 'mesh-revolve', 'mesh-tube-path'].includes(value.kind);
}
export const lightweightRecipeInput = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('primitive'), primitive: z.enum(['box', 'cylinder', 'profile']),
    dimensions: z.tuple([length, length, length]), segments,
    profile: z.array(z.tuple([coordinate, coordinate])).min(3).max(32).optional() }).strict(),
  z.object({ kind: z.literal('stepped-revolve'),
    profile: z.array(z.tuple([z.number().min(0).max(10), coordinate])).min(3).max(32), segments }).strict(),
  z.object({ kind: z.literal('tube-path'), points: z.array(vec3).min(2).max(32),
    radii: z.array(length).min(2).max(32), segments: segments.default(6) }).strict(),
]);

/** Small reusable geometry through the normal editable-mesh validator, never BREP/history. */
export function createModelingMesh(value: ModelingMeshFeature): GeometrySource {
  const f = modelingMeshFeatureInput.parse(value);
  if (f.kind === 'mesh-primitive') {
    if (f.primitive === 'profile' && !f.profile) throw new Error('Mesh profile requires an explicit closed XY contour.');
    if (f.primitive !== 'profile' && f.profile) throw new Error('Only the profile primitive accepts a contour.');
    if (f.profile) for (const axis of [0, 1]) {
      const coordinates = f.profile.map(p => p[axis]);
      if (Math.abs(Math.max(...coordinates) - Math.min(...coordinates) - f.dimensions[axis]) > 1e-9)
        throw new Error('Mesh profile span must match explicit X/Y dimensions; no silent scaling.');
    }
    const source = { id: newId(), type: 'primitive' as const, primitive: f.primitive, dimensions: f.dimensions,
      ...(f.primitive === 'box' ? {} : { segments: f.segments }), ...(f.profile ? { profile: f.profile } : {}) };
    // Do not accept the renderer's fallback as proof of valid editable geometry.
    createEditablePrimitive(source);
    return source;
  }
  const positions: number[][] = [], faces: number[][] = [];
  const rings: number[][] = [];
  if (f.kind === 'mesh-revolve') {
    validateCadFeature({ kind: 'revolve', profile: f.profile, angle: 360 });
    if (f.profile[0].every((v, i) => v === f.profile.at(-1)![i])) throw new Error('Do not repeat the closed revolve endpoint.');
    // Require an oriented simple [radius,Z] profile. Positive signed area puts outer
    // surfaces outward for the ordered polygon-to-ring traversal.
    let area = f.profile.reduce((a, p, i) => {
      const next = f.profile[(i + 1) % f.profile.length]; return a + p[0] * next[1] - next[0] * p[1];
    }, 0);
    if (Math.abs(area) < 1e-15) throw new Error('Revolve profile has no cross-sectional area.');
    const profile = area < 0 ? [...f.profile].reverse() : f.profile;
    for (const [radius, z] of profile) {
      const ring: number[] = [];
      for (let i = 0; i < (radius === 0 ? 1 : f.segments); i++) {
        ring.push(positions.length); positions.push([radius * Math.cos(i * 2 * Math.PI / f.segments),
          radius * Math.sin(i * 2 * Math.PI / f.segments), z]);
      }
      rings.push(ring);
    }
    for (let k = 0; k < rings.length; k++) {
      const a = rings[k], b = rings[(k + 1) % rings.length];
      if (a.length === 1 && b.length === 1) continue;
      for (let i = 0; i < f.segments; i++) {
        const j = (i + 1) % f.segments;
        faces.push(a.length === 1 ? [a[0], b[j], b[i]] : b.length === 1 ? [a[i], a[j], b[0]] : [a[i], a[j], b[j], b[i]]);
      }
    }
  } else {
    if (f.points.length !== f.radii.length) throw new Error('Tube radii must match path station count.');
    const points = f.points.map(p => new Vector3(...p));
    if (points[0].distanceTo(points.at(-1)!) < 1e-8) throw new Error('Tube recipe is an open route, not a blindly fitted closed loop.');
    if (points.some((p, i) => i && p.distanceTo(points[i - 1]) < 1e-8)) throw new Error('Tube path has duplicate adjacent stations.');
    let u: Vector3 | undefined;
    for (let k = 0; k < points.length; k++) {
      const tangent = (k === 0 ? points[1].clone().sub(points[0]) : k === points.length - 1 ?
        points[k].clone().sub(points[k - 1]) : points[k + 1].clone().sub(points[k - 1])).normalize();
      if (tangent.lengthSq() < .5) throw new Error('Tube path reverses at a station.');
      if (!u) u = new Vector3(Math.abs(tangent.y) < .9 ? 0 : 1, Math.abs(tangent.y) < .9 ? 1 : 0, 0).cross(tangent).normalize();
      else u.addScaledVector(tangent, -u.dot(tangent)).normalize();
      if (u.lengthSq() < .5) throw new Error('Tube frame is singular; choose fewer/nonreversing stations.');
      const w = tangent.clone().cross(u);
      const ring: number[] = [];
      for (let i = 0; i < f.segments; i++) {
        ring.push(positions.length);
        positions.push(points[k].clone().addScaledVector(u, f.radii[k] * Math.cos(i * 2 * Math.PI / f.segments))
          .addScaledVector(w, f.radii[k] * Math.sin(i * 2 * Math.PI / f.segments)).toArray());
      }
      rings.push(ring);
    }
    for (let k = 0; k < rings.length - 1; k++) for (let i = 0; i < f.segments; i++) {
      const j = (i + 1) % f.segments, a = rings[k], b = rings[k + 1];
      faces.push([a[i], a[j], b[j]], [a[i], b[j], b[i]]);
    }
    faces.push([...rings[0]].reverse(), rings.at(-1)!);
  }
  const mesh: EditableMeshSource = { id: newId(), type: 'editableMesh',
    vertices: positions.map(p => ({ id: newId(), position: p as [number, number, number] })),
    faces: faces.map(indices => ({ id: newId(), vertexIds: indices.map(i => '') })), edges: [] };
  faces.forEach((indices, i) => { mesh.faces[i].vertexIds = indices.map(j => mesh.vertices[j].id); });
  rebuildEdges(mesh);
  const issues = validateEditableMesh(mesh);
  if (issues.length) throw new Error(`Invalid coarse geometry: ${issues.join('; ')}`);
  return mesh;
}
export function modelingMeshTriangles(feature: ModelingMeshFeature): number {
  const source = createModelingMesh(feature), project = createProject();
  project.geometrySourcesById[source.id] = source;
  const geometry = compileGeometry(source.id, project);
  try { return (geometry.index?.count ?? geometry.getAttribute('position').count) / 3; }
  finally { geometry.dispose(); }
}
export function expandLightweightRecipe(value: unknown) {
  const r = lightweightRecipeInput.parse(value);
  const { kind, ...parameters } = r;
  const feature = modelingMeshFeatureInput.parse({ ...parameters,
    kind: kind === 'primitive' ? 'mesh-primitive' : kind === 'stepped-revolve' ? 'mesh-revolve' : 'mesh-tube-path' });
  const triangles = modelingMeshTriangles(feature);
  return { operations: [{ id: 'coarse', feature, required: true, dependsOn: [],
    evidence: { kind: 'proposal' as const, confidence: 1, reason: 'Explicit coarse recipe parameters; no automatic source fitting or manufacturing interior.' } }],
    estimatedTriangles: triangles };
}

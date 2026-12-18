import { z } from 'zod';
import type { JSONSchema } from './schema';
import { CAD_LIMITS } from '../cad/validation';
import { sketchConstraintInput } from '../engineering/schema';

const meters = z.number().min(.00001).max(10).describe('Meters (UI displays millimeters).');
const component = z.number().finite();
const vec3 = z.tuple([component, component, component]);
const scale = z.number().positive().max(1e6);
const extrusionOptions = {
  tiltAngle: z.number().gt(-90).lt(90).optional().describe('Degrees away from the face/sketch normal; zero is straight. Distance is measured along this direction.'),
  tiltDirection: z.number().min(-360).max(360).optional().describe('Degrees in the profile plane: zero is sketch X, or the inspected face sketchPlane X.'),
  endScale: scale.optional().describe('End profile scale about its area centroid; 1 is unchanged. Symmetric extrusion scales both end caps from the original middle profile.'),
};
const logicalId = z.string().min(1).max(199).describe('Snapshot-local logical ID; inspect native faces/edges, never triangle indices.');
const coordinate = z.number().min(-10).max(10);
const point = z.tuple([coordinate, coordinate]);
export const sketchContourInput = z.object({
  closed: z.literal(true),
  start: point,
  segments: z.array(z.union([
    z.object({ id: z.string().min(1).max(100), kind: z.literal('line'), end: point }).strict(),
    z.object({ id: z.string().min(1).max(100), kind: z.literal('arc'), via: point, end: point }).strict(),
  ])).min(2).max(64),
}).strict();
export const cadSketchInput = sketchContourInput.extend({
  version: z.literal(1),
  plane: z.object({ origin: z.tuple([coordinate, coordinate, coordinate]), x: vec3, y: vec3 }).strict(),
  holes: z.array(sketchContourInput).max(16).optional(),
  constraints: z.array(sketchConstraintInput).max(128).optional(),
}).strict().describe('Exact meter sketch: orthonormal plane, connected lines/three-point circular arcs. Final endpoint equals start. One outer contour and up to 16 non-touching holes, at most 64 total entities with unique stable IDs. Optional persistent solved line/arc constraints; expressions retain canonical meters/radians and explicit parameter identities.');
const profile = z.array(z.tuple([coordinate, coordinate])).min(3).max(64)
  .describe('One simple closed polyline in meters; omit repeated endpoint. No holes/arcs/constraints. Extrude XY; revolve [nonnegative radius,z] around Z.');
const primitiveVariants = [
  z.object({ kind: z.enum(['box']), dimensions: z.tuple([meters, meters, meters]) }).strict(),
  z.object({ kind: z.enum(['cylinder']), radius: meters, height: meters }).strict(),
  z.object({ kind: z.literal('sphere'), radius: meters }).strict(),
  z.object({ kind: z.literal('torus'), majorRadius: meters.describe('Center of the torus to the tube center, around Z.'),
    minorRadius: meters.describe('Tube radius; at least .00001 meters smaller than majorRadius.') }).strict(),
  z.object({ kind: z.enum(['extrude']), profile, depth: meters, ...extrusionOptions, sketchId: z.string().min(1).max(128).optional(),
    direction: z.enum(['positive', 'negative', 'symmetric']).optional() }).strict(),
  z.object({ kind: z.enum(['revolve']), profile: z.array(z.tuple([z.number().min(0).max(10), coordinate])).min(3).max(64)
    .describe('One simple closed [radius,z] polyline in meters. Nonnegative radius, fixed Z axis, no repeated endpoint/holes/arcs.'),
    angle: z.number().positive().max(360).describe('Degrees, (0,360]; fixed Z axis.'), sketchId: z.string().min(1).max(128).optional() }).strict(),
  z.object({ kind: z.literal('extrude'), sketch: cadSketchInput, depth: meters, ...extrusionOptions, sketchId: z.string().min(1).max(128).optional(),
    direction: z.enum(['positive', 'negative', 'symmetric']).optional() }).strict(),
  z.object({ kind: z.literal('revolve'), sketch: cadSketchInput,
    angle: z.number().positive().max(360).describe('Degrees; sketch plane Y is the revolution axis through plane origin, X is radius.'), sketchId: z.string().min(1).max(128).optional() }).strict(),
] as const;
const origins = z.array(z.string().min(1).max(512)).max(128);
const edgeReference = z.object({
  version: z.literal(1), edgeId: logicalId, curve: z.string().max(64), closed: z.boolean(),
  reliable: z.boolean(), faces: origins, vertices: z.array(origins).max(2),
}).strict();
const topology = z.object({ version: z.literal(1),
  faces: z.array(z.object({ id: logicalId, origins: origins.min(1), surface: z.string().max(64) }).strict()).max(CAD_LIMITS.topology),
  edges: z.array(edgeReference).max(CAD_LIMITS.topology),
}).strict();
export const cadFeatureInput = z.union([
  ...primitiveVariants,
  z.object({ kind: z.enum(['face-extrude']), selectedFaceIds: z.array(logicalId).length(1), ...extrusionOptions,
    distance: z.union([z.number().min(.00001).max(10), z.number().min(-10).max(-.00001)])
      .describe('Signed scene meters: positive outward Add, negative inward Cut; magnitude >= .00001. One planar native face.') }).strict(),
  z.object({ kind: z.literal('face-offset'), selectedFaceIds: z.array(logicalId).length(1),
    distance: z.union([z.number().min(.00001).max(10), z.number().min(-10).max(-.00001)])
      .describe('Signed scene meters along varying outward surface normals: positive adds material, negative removes it. One native face; no tilt or end scaling. Rejects invalid/collapsed offsets without editing the body.') }).strict(),
  z.object({ kind: z.enum(['face-split']), selectedFaceIds: z.array(logicalId).length(1),
    profile: z.array(z.tuple([coordinate, coordinate])).min(2).max(64),
    closed: z.boolean().describe('True: simple interior closed contour (3-64 points, omit repeated endpoint). False: straight boundary-to-boundary cut (2 points). Coordinates in source-local meters relative to the input face area centroid; use inspectCadBody faces[].sketchPlane axes. Does not change volume.') }).strict(),
  z.object({ kind: z.enum(['transform']), scale }).strict(),
  z.object({ kind: z.enum(['resize']), shape: z.enum(['box', 'cylinder']),
    scale: z.tuple([scale, scale, scale]).describe('Positive scales; circular Cylinder requires equal X/Y. Unsupported distortions reject.') }).strict(),
  z.object({ kind: z.enum(['boolean']), operation: z.enum(['union', 'subtract', 'intersect']),
    tool: z.union([...primitiveVariants, z.object({ kind: z.enum(['brep']),
      brep: z.string().min(1).max(CAD_LIMITS.snapshotBytes), topology: topology.optional() }).strict()]),
    position: z.tuple([z.number().min(-10).max(10), z.number().min(-10).max(10), z.number().min(-10).max(10)]),
    rotation: z.tuple([component, component, component, component]).optional().describe('Normalized quaternion [x,y,z,w].'),
    toolScale: scale.optional(),
  }).strict(),
  z.object({ kind: z.enum(['fillet', 'chamfer']), radius: meters.describe('Scene meters for new features; node-local meters for history edits. Chamfer tangency setback; Fillet radius.'),
    edgeIds: z.array(logicalId).min(1).max(128).describe('Distinct verified logical edges. Duplicate/stale IDs reject.') }).strict(),
]);

// Discovery, the JSON facade and MCP all consume this single generated shape.
export const cadFeatureSchema = z.toJSONSchema(cadFeatureInput) as JSONSchema;

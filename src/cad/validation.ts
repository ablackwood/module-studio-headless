import type { CadDetail, CadEdgeReference, CadFaceReference, CadFeature, CadPrimitive, CadSource, CadTopology } from './types';
import { validateCadProfile } from './profile';
import { validateCadSketch } from './sketch';

export const CAD_LIMITS = { snapshotBytes: 4_000_000, historyBytes: 16_000_000, packetBytes: 16_000_000, heapBytes: 512 * 1024 * 1024,
  history: 16, triangles: 100_000, topology: 4096, timeoutMs: 60_000 };
export function validateCadTolerance(tolerance: number) {
  if (!Number.isFinite(tolerance) || tolerance < 1e-6 || tolerance > .001) throw new Error('CAD tessellation tolerance must be 0.001–1 mm.');
}
export function validateCadAngle(angle: number) {
  if (!Number.isFinite(angle) || angle < .01 || angle > 1) throw new Error('Surface detail angle must be 0.01–1 radians (0.573–57.296 degrees).');
}
export function readCadDetail(value: unknown): CadDetail {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
    Object.keys(value).some(k => !['tolerance', 'angularTolerance'].includes(k))) throw new Error('Surface detail requires only tolerance (meters) and angularTolerance (radians).');
  const detail = value as CadDetail;
  validateCadTolerance(detail.tolerance); validateCadAngle(detail.angularTolerance);
  return { tolerance: detail.tolerance, angularTolerance: detail.angularTolerance };
}
function dimension(n: number) {
  if (!Number.isFinite(n) || n < 1e-5 || n > 10) throw new Error('CAD sizes must be 0.01–10000 mm.');
}
export function validateCadExtrusion(options: import('./types').CadExtrusionOptions): void {
  if (options.tiltAngle !== undefined && (!Number.isFinite(options.tiltAngle) || Math.abs(options.tiltAngle) >= 90))
    throw new Error('Tilt angle must be between -90 and 90 degrees, excluding both limits.');
  if (options.tiltDirection !== undefined && (!Number.isFinite(options.tiltDirection) || Math.abs(options.tiltDirection) > 360))
    throw new Error('Tilt direction must be between -360 and 360 degrees.');
  if (options.endScale !== undefined && (!Number.isFinite(options.endScale) || options.endScale <= 0 || options.endScale > 1e6))
    throw new Error('End face scale must be positive and at most 100000000%.');
}
export function isCadPrimitive(feature: CadFeature): feature is CadPrimitive {
  return ['box', 'cylinder', 'sphere', 'torus', 'extrude', 'revolve', 'loft', 'sweep'].includes(feature.kind);
}
export function validateCadPrimitive(p: CadPrimitive): void {
  if (!p || typeof p !== 'object') throw new Error('CAD primitive required.');
  if ((p.kind === 'extrude' || p.kind === 'revolve') && p.sketchId !== undefined &&
    (typeof p.sketchId !== 'string' || !p.sketchId || p.sketchId.length > 128)) throw new Error('Invalid persistent sketch ID.');
  if (p.kind === 'loft') {
    if (!Array.isArray(p.sections) || p.sections.length < 2 || p.sections.length > 8) throw Error('Provide 2–8 sections.');
    p.sections.forEach(({z,points},i)=>{
      validateCadProfile(points);
      if (!Number.isFinite(z) || Math.abs(z)>10 || (i && z-p.sections[i-1].z < 1e-5)) throw Error('Loft elevations must increase.');
    });
    return;
  }
  if (p.kind === 'sweep') {
    validateCadProfile(p.points);
    if (!Array.isArray(p.path) || p.path.length<2 || p.path.length>16 ||
        p.path.some(v=>!Array.isArray(v)||v.length!==3||v.some(n=>!Number.isFinite(n)||Math.abs(n)>10)) ||
        p.path[0].some(Boolean) || p.path[1][0] || p.path[1][1]) throw Error('Start sweep at origin along Z.');
    for(let i=1;i<p.path.length;i++) dimension(Math.hypot(...p.path[i].map((n,k)=>n-p.path[i-1][k])));
    return;
  }
  if (p.kind === 'box') {
    if (!Array.isArray(p.dimensions) || p.dimensions.length !== 3) throw new Error('CAD box dimensions required.');
    p.dimensions.forEach(dimension);
  } else if (p.kind === 'cylinder') { dimension(p.radius); dimension(p.height); }
  else if (p.kind === 'sphere') dimension(p.radius);
  else if (p.kind === 'torus') {
    dimension(p.majorRadius); dimension(p.minorRadius);
    if (p.majorRadius < p.minorRadius + .00001) throw new Error('Tube radius must be at least 0.01 mm smaller than the major radius.');
  }
  else if (p.kind === 'extrude') {
    validateCadExtrusion(p);
    if (p.sketch) { if (p.profile !== undefined) throw new Error('Choose exact sketch or legacy profile, not both.'); validateCadSketch(p.sketch); }
    else validateCadProfile(p.profile);
    dimension(p.depth);
    if (p.direction !== undefined && !['positive', 'negative', 'symmetric'].includes(p.direction)) throw new Error('Extrude direction must be positive, negative or symmetric.');
  } else if (p.kind === 'revolve') {
    if (p.sketch) { if (p.profile !== undefined) throw new Error('Choose exact sketch or legacy profile, not both.'); validateCadSketch(p.sketch, true); }
    else validateCadProfile(p.profile, true);
    if (!Number.isFinite(p.angle) || p.angle <= 0 || p.angle > 360) throw new Error('Revolve angle must be (0,360] degrees.');
  } else throw new Error('Unsupported CAD primitive.');
}
export function validateCadFeature(f: CadFeature): void {
  if (!f || typeof f !== 'object') throw new Error('CAD feature required.');
  if (f.kind === 'face-extrude' || f.kind === 'face-offset') {
    if (f.kind === 'face-extrude') validateCadExtrusion(f);
    dimension(Math.abs(f.distance));
    if (!Array.isArray(f.selectedFaceIds) || f.selectedFaceIds.length !== 1 ||
      !f.selectedFaceIds.every(id => typeof id === 'string' && id.length > 0 && id.length < 200))
      throw new Error('Select exactly one CAD face. Multiple-face push/pull is not supported.');
  } else if (f.kind === 'face-split') {
    if (!Array.isArray(f.selectedFaceIds) || f.selectedFaceIds.length !== 1 ||
      !f.selectedFaceIds.every(id => typeof id === 'string' && id.length > 0 && id.length < 200))
      throw new Error('Split Face requires exactly one verified planar CAD face.');
    if (typeof f.closed !== 'boolean') throw new Error('Split Face must specify closed contour or straight boundary cut.');
    if (f.closed) validateCadProfile(f.profile);
    else if (!Array.isArray(f.profile) || f.profile.length !== 2 ||
      !f.profile.every(p => Array.isArray(p) && p.length === 2 && p.every(n => Number.isFinite(n) && Math.abs(n) <= 10)) ||
      Math.hypot(f.profile[1][0] - f.profile[0][0], f.profile[1][1] - f.profile[0][1]) <= 1e-9)
      throw new Error('An open split is one straight line with two distinct boundary endpoints, in face-local meters.');
  } else if (f.kind === 'transform') {
    if (!Number.isFinite(f.scale) || f.scale <= 0 || f.scale > 1e6) throw new Error('Body scale must be positive and finite (at most 1000000).');
  } else if (f.kind === 'resize') {
    if (!['box', 'cylinder'].includes(f.shape) || !Array.isArray(f.scale) || f.scale.length !== 3 ||
      !f.scale.every(n => Number.isFinite(n) && n > 0 && n <= 1e6) ||
      f.shape === 'cylinder' && Math.abs(f.scale[0] - f.scale[1]) > 1e-8 * Math.max(f.scale[0], f.scale[1])) {
      throw new Error('Native nonuniform resizing supports positive Box scales or circular Cylinder scales with equal X/Y.');
    }
  } else if (f.kind === 'boolean') {
    if (!['union', 'subtract', 'intersect'].includes(f.operation)) throw new Error('Invalid CAD Boolean operation.');
    if (f.tool?.kind === 'brep') {
      if (typeof f.tool.brep !== 'string' || !f.tool.brep.length || f.tool.brep.length > CAD_LIMITS.snapshotBytes) throw new Error('CAD tool snapshot budget exceeded.');
      if (f.tool.topology) validateCadTopology(f.tool.topology);
    } else validateCadPrimitive(f.tool);
    if (!Array.isArray(f.position) || f.position.length !== 3 || !f.position.every(n => Number.isFinite(n) && Math.abs(n) <= 10)) throw new Error('Invalid local CAD tool position.');
    if (f.rotation && (!Array.isArray(f.rotation) || f.rotation.length !== 4 || !f.rotation.every(Number.isFinite) ||
      Math.abs(Math.hypot(...f.rotation) - 1) > 1e-7)) throw new Error('CAD tool rotation must be a normalized quaternion.');
    if (f.toolScale !== undefined && (!Number.isFinite(f.toolScale) || f.toolScale <= 0 || f.toolScale > 1e6)) throw new Error('CAD tool scale must be positive and finite.');
  } else if (f.kind === 'fillet' || f.kind === 'chamfer') {
    dimension(f.radius);
    if (!Array.isArray(f.edgeIds) || !f.edgeIds.length || f.edgeIds.length > 128 ||
      new Set(f.edgeIds).size !== f.edgeIds.length || !f.edgeIds.every(id => typeof id === 'string' && id.length < 200)) throw new Error('Select 1–128 distinct logical CAD edges.');
  } else validateCadPrimitive(f);
}
export function validateCadFaceReference(r: CadFaceReference): void {
  if (!r || r.version !== 1 || typeof r.faceId !== 'string' || !r.faceId || r.faceId.length > 200 ||
    typeof r.surface !== 'string' || !r.surface || r.surface.length > 64 || !Array.isArray(r.origins) || !r.origins.length || r.origins.length > 128 ||
    !r.origins.every(s => typeof s === 'string' && s.length > 0 && s.length <= 512) ||
    JSON.stringify([...new Set(r.origins)].sort()) !== JSON.stringify(r.origins) ||
    r.surface === 'PLANE' && r.outwardNormal === undefined ||
    r.outwardNormal !== undefined && (!Array.isArray(r.outwardNormal) || r.outwardNormal.length !== 3 || !r.outwardNormal.every(Number.isFinite) ||
      Math.abs(Math.hypot(...r.outwardNormal) - 1) > 1e-7)) throw new Error('Invalid CAD persistent face reference.');
}
export function validateCadReference(r: CadEdgeReference): void {
  const labels = (a: unknown): a is string[] => Array.isArray(a) && a.length <= 128 &&
    a.every(s => typeof s === 'string' && s.length > 0 && s.length <= 512) &&
    new Set(a).size === a.length && JSON.stringify([...a].sort()) === JSON.stringify(a);
  if (!r || r.version !== 1 || typeof r.edgeId !== 'string' || r.edgeId.length > 200 ||
    typeof r.curve !== 'string' || r.curve.length > 64 || typeof r.closed !== 'boolean' || typeof r.reliable !== 'boolean' ||
    !labels(r.faces) || !Array.isArray(r.vertices) || r.vertices.length > 2 || !r.vertices.every(labels)) throw new Error('Invalid CAD persistent reference descriptor.');
}
export function validateCadTopology(t: CadTopology): void {
  if (!t || t.version !== 1 || !Array.isArray(t.faces) || !Array.isArray(t.edges) ||
    t.faces.length > CAD_LIMITS.topology || t.edges.length > CAD_LIMITS.topology) throw new Error('Invalid CAD reference topology budget.');
  t.edges.forEach(validateCadReference);
  for (const f of t.faces) {
    if (!f || typeof f.id !== 'string' || f.id.length > 200 || typeof f.surface !== 'string' || f.surface.length > 64 ||
      !Array.isArray(f.origins) || !f.origins.length || f.origins.length > 128 ||
      !f.origins.every(s => typeof s === 'string' && s.length > 0 && s.length <= 512) ||
      JSON.stringify([...new Set(f.origins)].sort()) !== JSON.stringify(f.origins)) throw new Error('Invalid CAD face provenance.');
  }
  if (new Set(t.faces.map(f => f.id)).size !== t.faces.length || new Set(t.edges.map(e => e.edgeId)).size !== t.edges.length) throw new Error('Duplicate CAD reference topology.');
}
export function validateCadSource(value: unknown): asserts value is CadSource {
  const s = value as CadSource;
  if (!s || s.type !== 'cad' || s.version !== 1 || s.kernel !== 'replicad-occt@1.1.0') throw new Error('Unsupported CAD source.');
  if (typeof s.topologyId !== 'string' || !s.topologyId.length || s.topologyId.length > 128) throw new Error('CAD topology namespace required.');
  const brep = (b: string) => {
    if (typeof b !== 'string' || b.length === 0 || b.length > CAD_LIMITS.snapshotBytes) throw new Error('CAD BREP snapshot exceeds budget or is empty.');
  };
  brep(s.brep);
  validateCadTolerance(s.tolerance);
  if (s.angularTolerance !== undefined) validateCadAngle(s.angularTolerance);
  if (s.exportDetail !== undefined) readCadDetail(s.exportDetail);
  if (!Array.isArray(s.history) || !s.history.length || s.history.length > CAD_LIMITS.history) throw new Error('CAD history exceeds 16 features.');
  if (new TextEncoder().encode(JSON.stringify(s.history)).byteLength > CAD_LIMITS.historyBytes) throw new Error('CAD history snapshot budget exceeds 16 MB.');
  for (const h of s.history) {
    if (typeof h.id !== 'string' || !h.id || h.id.length > 128) throw new Error('Invalid CAD feature identity.');
    validateCadFeature(h.feature); brep(h.brep);
    if (h.topology) validateCadTopology(h.topology);
    if (h.references) {
      if (!Array.isArray(h.references) || h.references.length > 128 || !['fillet', 'chamfer'].includes(h.feature.kind)) throw new Error('Invalid CAD feature references.');
      h.references.forEach(validateCadReference);
      if ('edgeIds' in h.feature && JSON.stringify(h.references.map(r => r.edgeId)) !== JSON.stringify(h.feature.edgeIds)) throw new Error('CAD selectors and reference descriptors disagree.');
    }
    if (h.faceReferences) {
      if (!Array.isArray(h.faceReferences) || h.faceReferences.length !== 1 || !('selectedFaceIds' in h.feature))
        throw new Error('Invalid CAD feature face references.');
      h.faceReferences.forEach(validateCadFaceReference);
      if (JSON.stringify(h.faceReferences.map(r => r.faceId)) !== JSON.stringify(h.feature.selectedFaceIds))
        throw new Error('CAD face selectors and reference descriptors disagree.');
    }
  }
  if (new Set(s.history.map(h => h.id)).size !== s.history.length) throw new Error('Duplicate CAD feature identity.');
  if (s.topology) validateCadTopology(s.topology);
  if (s.topology && s.history.some(h => !h.topology || ('edgeIds' in h.feature && !h.references))) throw new Error('CAD reference-aware history must be complete.');
  if (s.history.some(h => 'selectedFaceIds' in h.feature && !h.faceReferences)) throw new Error('CAD face features require retained input references.');
  if (s.topology && new TextEncoder().encode(JSON.stringify({ id: s.topologyId, brep: s.brep, inputTopology: s.topology,
    verifyHistory: s.history, tolerance: s.tolerance })).byteLength > CAD_LIMITS.packetBytes) throw new Error('CAD native history verification exceeds 16 MB worker packet budget.');
  if (s.history.at(-1)!.brep !== s.brep) throw new Error('CAD snapshot and history disagree.');
  const d = s.display;
  if (!d || !Array.isArray(d.positions) || !d.positions.length || d.positions.length % 3 ||
      d.positions.length > CAD_LIMITS.triangles * 9 || !d.positions.every(Number.isFinite) ||
      !Array.isArray(d.normals) || d.normals.length !== d.positions.length || !d.normals.every(Number.isFinite) ||
      !Array.isArray(d.indices) || !d.indices.length || d.indices.length % 3 || d.indices.length > CAD_LIMITS.triangles * 3 ||
      !d.indices.every(i => Number.isInteger(i) && i >= 0 && i < d.positions.length / 3) ||
      !Number.isFinite(d.volume) || d.volume <= 1e-15) throw new Error('Invalid CAD display or signed volume.');
  if (!Array.isArray(d.faces) || !Array.isArray(d.edges) || d.faces.length > CAD_LIMITS.topology || d.edges.length > CAD_LIMITS.topology) throw new Error('CAD topology exceeds budget.');
  if (!d.faces.every(f => f && typeof f.id === 'string' && f.id.length > 0 && f.id.length < 200 && typeof f.surface === 'string') ||
    !d.edges.every(e => e && typeof e.id === 'string' && e.id.length > 0 && e.id.length < 200 && typeof e.curve === 'string')) throw new Error('Invalid CAD topology identities.');
  for (const face of d.faces) for (const frame of [face.frame, face.offsetFrame]) if (frame && (
    !Array.isArray(frame.center) || frame.center.length !== 3 || !frame.center.every(Number.isFinite) ||
    !Array.isArray(frame.normal) || frame.normal.length !== 3 || !frame.normal.every(Number.isFinite) ||
    Math.abs(Math.hypot(...frame.normal) - 1) > 1e-7)) throw new Error('Invalid native face frame.');
  const ids = new Set(d.faces.map(f => f.id));
  if (d.uvs !== undefined && (!Array.isArray(d.uvs) || d.uvs.length !== d.positions.length / 3 * 2 ||
    !d.uvs.every(n => Number.isFinite(n) && Math.abs(n) <= 1e6))) throw new Error('Invalid native face texture coordinates.');
  if (s.faceAppearance !== undefined) {
    if (!Array.isArray(s.faceAppearance) || s.faceAppearance.length > CAD_LIMITS.topology ||
      new Set(s.faceAppearance.map(a => a.faceId)).size !== s.faceAppearance.length) throw new Error('Invalid face appearance budget or duplicates.');
    for (const a of s.faceAppearance) {
      const face = s.topology?.faces.find(f => f.id === a.faceId);
      if (!a || !ids.has(a.faceId) || typeof a.materialId !== 'string' || !a.materialId || a.materialId.length > 200 ||
        !face || a.surface !== face.surface || JSON.stringify(a.origins) !== JSON.stringify(face.origins)) throw new Error('Face appearance must match verified logical surface provenance.');
    }
  }
  if (s.appearanceDiagnostics !== undefined && (!Array.isArray(s.appearanceDiagnostics) ||
    s.appearanceDiagnostics.length > CAD_LIMITS.topology || !s.appearanceDiagnostics.every(d =>
      d && typeof d.faceId === 'string' && d.faceId.length <= 200 && typeof d.materialId === 'string' && d.materialId.length <= 200 &&
      typeof d.reason === 'string' && d.reason.length <= 512))) throw new Error('Invalid surface appearance diagnostics.');
  if (!d.faces.every((f, i) => f.id === `${s.topologyId}:face:${i}`) ||
    !d.edges.every(e => e.id.startsWith(`${s.topologyId}:edge:`) && /^\d+$/.test(e.id.split(':edge:')[1]))) throw new Error('CAD logical IDs do not match their topology namespace.');
  if (ids.size !== d.faces.length || !Array.isArray(d.triangleFaceIds) || d.triangleFaceIds.length !== d.indices.length / 3 ||
      !d.triangleFaceIds.every(id => ids.has(id))) throw new Error('Invalid logical CAD face mapping.');
  for (const e of d.edges) if (!Array.isArray(e.points) || e.points.length % 6 || e.points.length > CAD_LIMITS.triangles * 6 || !e.points.every(Number.isFinite)) throw new Error('Invalid CAD edge display.');
  for (const edge of d.edges) if (edge.anchors !== undefined) {
    if (!edge.anchors || typeof edge.anchors !== 'object' || Array.isArray(edge.anchors) ||
      Object.entries(edge.anchors).some(([key, point]) => !['start', 'end', 'midpoint', 'center'].includes(key) ||
        !Array.isArray(point) || point.length !== 3 || !point.every(Number.isFinite)) ||
      (edge.anchors.center && edge.curve !== 'CIRCLE') ||
      (edge.anchors.midpoint && !['LINE', 'CIRCLE'].includes(edge.curve))) throw new Error('Invalid native edge anchors.');
  }
  if (new Set(d.edges.map(e => e.id)).size !== d.edges.length) throw new Error('Duplicate CAD edge identity.');
  if (s.topology && (JSON.stringify(s.topology.faces.map(f => f.id)) !== JSON.stringify(d.faces.map(f => f.id)) ||
    !d.edges.every(display => s.topology!.edges.some(e => e.edgeId === display.id)))) throw new Error('CAD reference topology and display disagree.');
}

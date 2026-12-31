import * as cad from 'replicad';
import { Vector3 } from 'three';
import type { OpenCascadeInstance } from 'replicad-opencascadejs';
import type { CadDisplay, CadJob, CadPrimitive, CadResult } from './types';
import { CAD_LIMITS, validateCadAngle, validateCadFeature, validateCadTolerance, validateCadTopology } from './validation';
import { describeTopology, historyOrigins, primitiveOrigins } from './provenance';
import { qualityDetail, readCadExportQuality, validateExportDetail } from './exportQuality';
import { cleanCadTessellation } from './tessellation';
import { evaluateExportVariant } from './exportVariant';
import { filletChamferSetback } from './filletSetback';
import { splitCadFace } from './splitFace';
import { faceCentroid, scaledFaceExtrusion } from './extrusion';
import { extrusionDirection } from './plane';
import { planarFaceNormal, validateFaceOffset } from './faceGeometry';
import { extractCadFaceSketch } from './faceSketch';
import { sketchContours } from './sketch';
import { analyzeNativeBody } from './analysis';
import { nativeMinimumDistance } from './minimumDistance';

// CAD kernel uses millimeters; scene coordinates and reported volume use meters.
const mm = (n: number) => n * 1000;
const frameNumber = (n: number) => Math.round(n * 1e12) / 1e12 || 0;
function extrudeSketch(sketch: cad.Sketch | cad.CompoundSketch, p: Extract<CadPrimitive, { kind: 'extrude' }>, normal: [number, number, number], x?: [number, number, number]): cad.Shape3D {
  const direction = extrusionDirection(normal, p, x), scale = p.endScale ?? 1;
  const distance = mm(p.depth) * (p.direction === 'negative' ? -1 : 1);
  const vector = new Vector3(...direction).multiplyScalar(distance);
  if (scale === 1) {
    const shape = sketch.extrude(distance, { extrusionDirection: direction });
    if (p.direction !== 'symmetric') return shape;
    try { return shape.translate(vector.multiplyScalar(-.5).toArray()); } finally { shape.delete(); }
  }
  const face = sketch.face();
  try {
    if (p.direction !== 'symmetric') return scaledFaceExtrusion(face, vector.toArray(), scale);
    const half = vector.multiplyScalar(.5), positive = scaledFaceExtrusion(face, half.toArray(), scale);
    try {
      const negative = scaledFaceExtrusion(face, half.negate().toArray(), scale);
      try { return positive.fuse(negative); } finally { negative.delete(); }
    } finally { positive.delete(); }
  } finally { face.delete(); }
}
function primitive(p: CadPrimitive): cad.Shape3D {
  if (p.kind === 'loft' || p.kind === 'sweep') {
    const resources: { delete(): void }[] = [];
    function track<T extends {delete():void}>(obj:T) { resources.push(obj); return obj; }
    const wire = (points: [number,number][], z: number) => {
      const draw = new cad.Sketcher('XY', mm(z)).movePointerTo(points[0].map(mm) as [number,number]);
      for (const pt of points.slice(1)) draw.lineTo(pt.map(mm) as [number,number]);
      return track(draw.close()).wire;
    };
    try {
      if (p.kind === 'loft') return cad.loft(p.sections.map(s => wire(s.points,s.z)), { ruled: true });
      const path = p.path.map(v => v.map(mm) as [number,number,number]);
      const spine = track(cad.assembleWire(path.slice(1).map((end,i)=>track(cad.makeLine(path[i],end)))));
      return cad.genericSweep(wire(p.points,0),spine,{transitionMode:'right'});
    } finally { for (const obj of resources.reverse()) obj.delete(); }
  }
  if (p.kind === 'box') {
    const [x, y, z] = p.dimensions.map(mm);
    return cad.makeBox([-x / 2, -y / 2, -z / 2], [x / 2, y / 2, z / 2]);
  }
  if (p.kind === 'cylinder') return cad.makeCylinder(mm(p.radius), mm(p.height), [0, 0, -mm(p.height) / 2]);
  if (p.kind === 'sphere') return cad.makeSphere(mm(p.radius));
  if (p.kind === 'torus') {
    const circle = cad.sketchCircle(mm(p.minorRadius), { plane: 'XZ', origin: [mm(p.majorRadius), 0, 0] });
    try { return circle.revolve([0, 0, 1], { origin: [0, 0, 0] }); }
    finally { circle.delete(); }
  }
  if (p.sketch) {
    const data = p.sketch, normal = new Vector3(...data.plane.x).cross(new Vector3(...data.plane.y)).toArray();
    const plane = new cad.Plane(data.plane.origin.map(mm) as [number, number, number], data.plane.x, normal);
    const sketches = sketchContours(data).map(contour => {
      const builder = new cad.Sketcher(plane).movePointerTo(contour.start.map(mm) as [number, number]);
      contour.segments.forEach(segment => {
        const end = segment.end.map(mm) as [number, number];
        if (segment.kind === 'arc') builder.threePointsArcTo(end, segment.via.map(mm) as [number, number]);
        else builder.lineTo(end);
      });
      return builder.done();
    });
    const sketch = sketches.length === 1 ? sketches[0] : new cad.CompoundSketch(sketches);
    try {
      if (p.kind === 'revolve') return sketch.revolve(data.plane.y, { origin: data.plane.origin.map(mm) as [number, number, number], angle: p.angle });
      return extrudeSketch(sketch, p, normal, data.plane.x);
    } finally { sketch.delete(); plane.delete(); }
  }
  const sketcher = new cad.Sketcher(p.kind === 'extrude' ? 'XY' : 'XZ');
  const sketch = sketcher.movePointerTo(p.profile![0].map(mm) as [number, number]);
  p.profile!.slice(1).forEach(point => sketch.lineTo(point.map(mm) as [number, number]));
  if (p.kind === 'extrude') {
    const profile = sketch.close();
    try { return extrudeSketch(profile, p, [0, 0, 1], [1, 0, 0]); } finally { profile.delete(); }
  }
  return sketch.close().revolve([0, 0, 1], { angle: p.angle });
}
export function evaluateCad(oc: OpenCascadeInstance, job: CadJob): CadResult {
  cad.setOC(oc);
  if (job.exportVariant) return evaluateExportVariant(oc, job);
  const nativeSnapshot = (brep: string) => {
    if (!brep || brep.length > CAD_LIMITS.snapshotBytes) throw new Error('CAD snapshot budget exceeded.');
    const shape = cad.deserializeShape(brep);
    try {
      oc.BRepTools.Clean(shape.wrapped, true);
      // Meshing invalidates OCCT's cached Checked bit on faces. It is not topology
      // or design intent; actual validity is independently checked on replay.
      shape.wrapped.Checked(false);
      for (const kind of ['vertex', 'edge', 'wire', 'face', 'shell', 'solid', 'solidCompound', 'compound'] as const) {
        for (const raw of cad.iterTopo(shape.wrapped, kind)) {
          try { raw.Checked(false); } finally { raw.delete(); }
        }
      }
      return shape.serialize();
    }
    finally { shape.delete(); }
  };
  if (job.verifyHistory) {
    if (!job.verifyHistory.length || job.verifyHistory.length > CAD_LIMITS.history ||
      new TextEncoder().encode(JSON.stringify(job.verifyHistory)).byteLength > CAD_LIMITS.historyBytes) throw new Error('CAD verification history budget exceeded.');
    let previous: CadResult | undefined, inputId: string | undefined;
    for (const h of job.verifyHistory) {
      const id = h.topology?.faces[0]?.id.split(':face:')[0] ?? h.id;
      const result = evaluateCad(oc, { id, operationId: h.id, feature: h.feature, brep: previous?.brep,
        inputId, inputTopology: previous?.topology, tolerance: job.tolerance });
      const references = 'edgeIds' in h.feature ? h.feature.edgeIds.map(edgeId => previous?.topology?.edges.find(e => e.edgeId === edgeId)) : undefined;
      const faceReferences = 'selectedFaceIds' in h.feature ? h.feature.selectedFaceIds.map(faceId => {
        const face = previous?.topology?.faces.find(f => f.id === faceId);
        const normal = previous?.display.faces.find(value => value.id === faceId)?.frame?.normal;
        return face && { version: 1, faceId, surface: face.surface, origins: face.origins,
          ...(normal ? { outwardNormal: normal } : {}) };
      }) : undefined;
      const mismatches = [
        ...(nativeSnapshot(result.brep) !== nativeSnapshot(h.brep) ? ['native snapshot'] : []),
        ...(h.topology && JSON.stringify(h.topology) !== JSON.stringify(result.topology) ? ['topology provenance'] : []),
        ...(h.references && JSON.stringify(h.references) !== JSON.stringify(references) ? ['edge references'] : []),
        ...(h.faceReferences && JSON.stringify(h.faceReferences) !== JSON.stringify(faceReferences) ? ['face references'] : []),
      ];
      if (mismatches.length) throw new Error(`CAD_HISTORY_UNVERIFIED: feature ${h.id}: ${mismatches.join(', ')} does not reproduce.`);
      previous = result; inputId = id;
    }
    if (!job.brep || nativeSnapshot(previous!.brep) !== nativeSnapshot(job.brep)) throw new Error('CAD_HISTORY_UNVERIFIED: current snapshot differs from history.');
    const topology = structuredClone(previous!.topology!);
    topology.faces.forEach(f => { f.id = `${job.id}:face:${f.id.split(':face:')[1]}`; });
    topology.edges.forEach(e => { e.edgeId = `${job.id}:edge:${e.edgeId.split(':edge:')[1]}`; });
    if (JSON.stringify(topology) !== JSON.stringify(job.inputTopology)) throw new Error('CAD_HISTORY_UNVERIFIED: current topology provenance differs.');
    return evaluateCad(oc, { ...job, verifyHistory: undefined });
  }
  if (job.exportOnly) validateExportDetail({ tolerance: job.tolerance, angularTolerance: job.angularTolerance ?? .2 });
  else { validateCadTolerance(job.tolerance); validateCadAngle(job.angularTolerance ?? .2); }
  if (job.exportSampling) readCadExportQuality(job.exportSampling);
  if (job.feature) validateCadFeature(job.feature);
  if (job.inputTopology) validateCadTopology(job.inputTopology);
  let shape: cad.Shape3D | undefined;
  const owned: { delete(): void }[] = [];
  const own = <T extends { delete(): void }>(s: T): T => { owned.push(s); return s; };
  let origins: string[][] | undefined;
  let edgeMap: Record<string, string> | undefined;
  let faceMap: Record<string, string> | undefined;
  let faceSplits: Record<string, string[]> | undefined;
  let inputExtrudeVolume: number | undefined;
  const featureChanges: NonNullable<NonNullable<CadResult['exportInfo']>['features']> = [];
  const prefix = job.operationId ?? job.id;
  try {
    if (job.brep) {
      if (job.brep.length > CAD_LIMITS.snapshotBytes) throw new Error('CAD snapshot budget exceeded.');
      shape = own(cad.deserializeShape(job.brep)) as cad.Shape3D;
    }
    const f = job.feature;
    if (f?.kind === 'face-split') {
      if (!shape || !job.inputTopology) throw new Error('Split Face requires a verified native CAD body.');
      const split = splitCadFace(oc, shape, f, job.inputTopology, job.id, prefix, own);
      shape = split.shape; origins = split.origins; faceSplits = split.faceSplits;
    } else if (f?.kind === 'face-offset') {
      if (!shape || !job.inputTopology) throw new Error('Offset Face requires a verified native solid.');
      const inputFaces = shape.faces; inputFaces.forEach(own);
      const index = job.inputTopology.faces.findIndex(face => face.id === f.selectedFaceIds[0]);
      if (index < 0 || job.inputTopology.faces[index].id !== `${job.inputId}:face:${index}` || !inputFaces[index])
        throw new Error('Selected face is stale. Select the face again.');
      const face = inputFaces[index], inputProperties = own(new oc.GProp_GProps());
      validateFaceOffset(oc, face, mm(f.distance));
      oc.BRepGProp.VolumeProperties(shape.wrapped, inputProperties, true, false, false);
      inputExtrudeVolume = inputProperties.Mass() / 1e9;
      // Simple offset modifies shared face topology; isolate it from the input solid.
      const copy = own(new oc.BRepBuilderAPI_Transform(face.wrapped, own(new oc.gp_Trsf()), true, false));
      const inputFace = own(cad.cast(own(copy.Shape())));
      if (!(inputFace instanceof cad.Face)) throw new Error('Cannot copy the selected native face.');
      const boundary = inputFace.edges; boundary.forEach(own);
      const closed = boundary.every(edge => oc.BRep_Tool.Degenerated(edge.wrapped) || oc.BRep_Tool.IsClosed(edge.wrapped, inputFace.wrapped));
      let tool: cad.Shape3D, toolOrigins: string[][];
      if (closed) {
        const offset = own(new oc.BRepOffsetAPI_MakeOffsetShape());
        offset.PerformBySimple(inputFace.wrapped, mm(f.distance));
        if (!offset.IsDone()) throw new Error('Cannot offset this closed face. Reduce the distance; the solid is unchanged.');
        const moved = own(cad.cast(own(offset.Shape())));
        if (!(moved instanceof cad.Face || moved instanceof cad.Shell)) throw new Error('The offset did not produce a closed native surface.');
        const enclose = (value: cad.Face | cad.Shell) => {
          const shell = value instanceof cad.Shell ? value.wrapped : own(new oc.TopoDS_Shell());
          if (value instanceof cad.Face) {
            const builder = own(new oc.TopoDS_Builder()); builder.MakeShell(shell); builder.Add(shell, value.wrapped);
          }
          return own(cad.cast(own(own(new oc.ShapeFix_Solid()).SolidFromShell(shell)))) as cad.Shape3D;
        };
        const originalSolid = enclose(inputFace), movedSolid = enclose(moved);
        const originalVolume = cad.measureVolume(originalSolid), movedVolume = cad.measureVolume(movedSolid);
        const cut = own(movedVolume > originalVolume ? new oc.BRepAlgoAPI_Cut(movedSolid.wrapped, originalSolid.wrapped) :
          new oc.BRepAlgoAPI_Cut(originalSolid.wrapped, movedSolid.wrapped));
        cut.Build();
        if (!cut.IsDone()) throw new Error('Cannot form a solid between the offset surfaces.');
        tool = own(cad.cast(own(cut.Shape()))) as cad.Shape3D;
        const movedFaces = movedSolid.faces; movedFaces.forEach(own);
        const originalFaces = originalSolid.faces; originalFaces.forEach(own);
        const movedOrigins = historyOrigins(oc, offset, movedFaces, [{ faces: [inputFace], origins: [[`${prefix}/face-offset/cap`]] }], prefix, own);
        const values = tool.faces; values.forEach(own);
        toolOrigins = historyOrigins(oc, cut, values, [
          { faces: movedFaces, origins: movedOrigins },
          { faces: originalFaces, origins: originalFaces.map(() => [`${prefix}/face-offset/base`]) },
        ], prefix, own);
      } else {
        const offset = own(new oc.BRepOffsetAPI_MakeThickSolid());
        offset.MakeThickSolidBySimple(inputFace.wrapped, mm(f.distance));
        if (!offset.IsDone()) throw new Error('Cannot offset this face by that distance. Reduce the distance; the solid is unchanged.');
        tool = own(cad.cast(own(offset.Shape()))) as cad.Shape3D;
        const values = tool.faces; values.forEach(own);
        toolOrigins = historyOrigins(oc, offset, values,
          [{ faces: [inputFace], origins: [[`${prefix}/face-offset/cap`]] }], prefix, own);
      }
      const toolSolids = tool.solids; toolSolids.forEach(own);
      if (toolSolids.length !== 1 || !oc.BRepLib.OrientClosedSolid(toolSolids[0].wrapped))
        throw new Error('The offset cannot form one consistently oriented solid. Reduce the distance; the body is unchanged.');
      tool = toolSolids[0];
      if (!own(new oc.BRepCheck_Analyzer(tool.wrapped, true, false, false)).IsValid(tool.wrapped))
        throw new Error('The offset produces invalid native surfaces. Reduce the distance; the solid is unchanged.');
      const toolFaces = tool.faces; toolFaces.forEach(own);
      const builder = own(f.distance > 0 ? new oc.BRepAlgoAPI_Fuse(shape.wrapped, tool.wrapped) :
        new oc.BRepAlgoAPI_Cut(shape.wrapped, tool.wrapped));
      builder.SetNonDestructive(true);
      builder.Build(); builder.SimplifyResult(true, true, .001);
      if (!builder.IsDone()) throw new Error('Cannot join the offset to this solid. Reduce the distance; the solid is unchanged.');
      shape = own(cad.cast(own(builder.Shape()))) as cad.Shape3D;
      const outputFaces = shape.faces; outputFaces.forEach(own);
      origins = historyOrigins(oc, builder, outputFaces, [
        { faces: inputFaces, origins: job.inputTopology.faces.map(value => value.origins) },
        { faces: toolFaces, origins: toolOrigins },
      ], prefix, own);
      const caps = origins.flatMap((labels, i) => labels.length === 1 && labels[0] === `${prefix}/face-offset/cap` ? [i] : []);
      if (caps.length === 1) faceMap = { [f.selectedFaceIds[0]]: `${job.id}:face:${caps[0]}` };
    } else if (f?.kind === 'face-extrude') {
      if (!shape || !job.inputTopology) throw new Error('Face Extrude requires a verified native CAD body.');
      const inputFaces = shape.faces; inputFaces.forEach(own);
      const index = job.inputTopology.faces.findIndex(face => face.id === f.selectedFaceIds[0]);
      if (index < 0 || job.inputTopology.faces[index].id !== `${job.inputId}:face:${index}` || !inputFaces[index])
        throw new Error('Selected CAD face is stale. Select the planar face again.');
      const face = inputFaces[index];
      const normal = planarFaceNormal(oc, face);
      if (!normal) throw new Error('This face is curved. Use Offset Face to move it along its surface normals.');
      const length = Math.hypot(...normal);
      if (!(length > 0) || !Number.isFinite(length)) throw new Error('The selected face has no reliable outward normal.');
      const direction = extrusionDirection(normal.map(n => n / length) as [number, number, number], f);
      const displacement = direction.map(n => n * mm(f.distance)) as [number, number, number];
      const vector = own(new oc.gp_Vec(...displacement));
      const inputProperties = own(new oc.GProp_GProps());
      oc.BRepGProp.VolumeProperties(shape.wrapped, inputProperties, true, false, false);
      inputExtrudeVolume = inputProperties.Mass() / 1e9;
      // Sweeping the actual trimmed face keeps every analytic outer and inner wire.
      const prism = (f.endScale ?? 1) === 1 ? own(new oc.BRepPrimAPI_MakePrism(face.wrapped, vector, true, true)) : undefined;
      const tool = prism ? own(cad.cast(own(prism.Shape()))) as cad.Shape3D : own(scaledFaceExtrusion(face, displacement, f.endScale!));
      const toolFaces = tool.faces; toolFaces.forEach(own);
      const centroid = new Vector3(...faceCentroid(face));
      const capAt = (point: Vector3) => {
        const matches = toolFaces.filter(value => {
          const capNormal = planarFaceNormal(oc, value);
          return capNormal && Math.abs(new Vector3(...capNormal).dot(new Vector3(...normal).normalize())) > 1 - 1e-8 &&
            new Vector3(...faceCentroid(value)).distanceTo(point) < 1e-5;
        });
        if (matches.length !== 1) throw new Error('Cannot identify a unique extrusion cap. The body is unchanged.');
        return matches[0].wrapped;
      };
      const first = prism ? own(prism.FirstShape()) : capAt(centroid);
      const last = prism ? own(prism.LastShape()) : capAt(centroid.clone().add(new Vector3(...displacement)));
      const toolOrigins = toolFaces.map(toolFace => toolFace.wrapped.IsSame(first) ? [`${prefix}/face-extrude/base`] :
        toolFace.wrapped.IsSame(last) ? [`${prefix}/face-extrude/cap`] : [`${prefix}/face-extrude/side/unresolved`]);
      const inputEdges = shape.edges; inputEdges.forEach(own);
      const profileEdges = face.edges; profileEdges.forEach(own);
      const keys = new Set<string>();
      for (const edge of profileEdges) {
        const edgeIndex = inputEdges.findIndex(value => value.isSame(edge)), reference = job.inputTopology.edges[edgeIndex];
        if (!reference?.reliable) continue;
        const signature = JSON.stringify([reference.curve, reference.closed, reference.faces, reference.vertices]);
        let hash = 2166136261;
        for (const character of signature) hash = Math.imul(hash ^ character.charCodeAt(0), 16777619);
        const key = (hash >>> 0).toString(16);
        if (keys.has(key)) continue;
        keys.add(key);
        if (!prism) {
          for (const side of toolFaces) {
            if (side.wrapped.IsSame(first) || side.wrapped.IsSame(last)) continue;
            const edges = side.edges; edges.forEach(own);
            if (edges.some(value => value.isSame(edge))) toolOrigins[toolFaces.indexOf(side)] = [`${prefix}/face-extrude/side/${key}`];
          }
          continue;
        }
        const generated = own(new oc.NCollection_List_TopoDS_Shape(own(prism.Generated(edge.wrapped))));
        while (!generated.IsEmpty()) {
          const raw = own(generated.First()), side = toolFaces.findIndex(value => value.wrapped.IsSame(raw));
          if (side >= 0) toolOrigins[side] = [`${prefix}/face-extrude/side/${key}`];
          generated.RemoveFirst();
        }
      }
      const builder = own(f.distance > 0 ? new oc.BRepAlgoAPI_Fuse(shape.wrapped, tool.wrapped) :
        new oc.BRepAlgoAPI_Cut(shape.wrapped, tool.wrapped));
      builder.Build(); builder.SimplifyResult(true, true, .001);
      shape = own(cad.cast(own(builder.Shape()))) as cad.Shape3D;
      const outputFaces = shape.faces; outputFaces.forEach(own);
      origins = historyOrigins(oc, builder, outputFaces, [
        { faces: inputFaces, origins: job.inputTopology.faces.map(value => value.origins) },
        { faces: toolFaces, origins: toolOrigins },
      ], prefix, own);
      const capFaces = new Set(outputFaces.flatMap((value, i) => value.wrapped.IsSame(last) ? [i] : []));
      for (const list of [builder.Modified(last), builder.Generated(last)]) {
        const generated = own(new oc.NCollection_List_TopoDS_Shape(own(list)));
        while (!generated.IsEmpty()) {
          const raw = own(generated.First()), i = outputFaces.findIndex(value => value.wrapped.IsSame(raw));
          if (i >= 0) capFaces.add(i);
          generated.RemoveFirst();
        }
      }
      if (capFaces.size === 1) {
        const cap = [...capFaces][0];
        if (JSON.stringify(origins[cap]) === JSON.stringify([`${prefix}/face-extrude/cap`]))
          faceMap = { [f.selectedFaceIds[0]]: `${job.id}:face:${cap}` };
      }
    } else if (f?.kind === 'transform' || f?.kind === 'resize') {
      if (!shape || !job.inputTopology) throw new Error('Native resize requires an upstream body and topology.');
      const inputFaces = shape.faces, inputEdges = shape.edges; inputFaces.forEach(own); inputEdges.forEach(own);
      if (f.kind === 'transform') {
        const trsf = own(new oc.gp_Trsf()), center = own(new oc.gp_Pnt(0, 0, 0));
        trsf.SetScale(center, f.scale);
        const builder = own(new oc.BRepBuilderAPI_Transform(shape.wrapped, trsf, true, false));
        shape = own(cad.cast(own(builder.Shape()))) as cad.Shape3D;
        const outputFaces = shape.faces, outputEdges = shape.edges; outputFaces.forEach(own); outputEdges.forEach(own);
        origins = historyOrigins(oc, builder, outputFaces, [{ faces: inputFaces, origins: job.inputTopology.faces.map(face => face.origins) }], prefix, own);
        faceMap = {};
        inputFaces.forEach((face, i) => {
          const modified = own(builder.ModifiedShape(face.wrapped));
          const index = outputFaces.findIndex(value => value.wrapped.IsSame(modified));
          if (index < 0) throw new Error('Native scale could not preserve a face. Undo scaling and retry.');
          faceMap![job.inputTopology!.faces[i].id] = `${job.id}:face:${index}`;
        });
        edgeMap = {};
        inputEdges.forEach((edge, i) => {
          const modified = own(builder.ModifiedShape(edge.wrapped));
          const index = outputEdges.findIndex(value => value.wrapped.IsSame(modified));
          if (index < 0) throw new Error('Native scale could not preserve an edge. Undo scaling and retry.');
          edgeMap![`${job.inputId}:edge:${i}`] = `${job.id}:edge:${index}`;
        });
      } else {
        const seed = job.inputTopology.faces[0]?.origins[0]?.split(`/${f.shape}/`)[0];
        if (!seed || job.inputTopology.faces.some(face => face.origins.length !== 1 || !face.origins[0].startsWith(`${seed}/${f.shape}/`))) {
          throw new Error('Nonuniform resize requires an unchanged analytic Box or circular Cylinder. Edit primitive dimensions in Body history instead.');
        }
        const [min, max] = own(shape.boundingBox).bounds;
        const nominal: CadPrimitive = f.shape === 'box' ?
          { kind: 'box', dimensions: max.map((n, i) => (n - min[i]) / 1000) as [number, number, number] } :
          { kind: 'cylinder', radius: (max[0] - min[0]) / 2000, height: (max[2] - min[2]) / 1000 };
        const roles = primitiveOrigins(inputFaces, nominal, seed, own);
        const inputProperties = own(new oc.GProp_GProps());
        oc.BRepGProp.VolumeProperties(shape.wrapped, inputProperties, true, false, false);
        const expectedVolume = nominal.kind === 'box' ? nominal.dimensions.reduce((a, b) => a * b, 1) :
          nominal.kind === 'cylinder' ? Math.PI * nominal.radius ** 2 * nominal.height : 0;
        if (inputFaces.length !== (f.shape === 'box' ? 6 : 3) ||
          roles.some((role, i) => JSON.stringify(role) !== JSON.stringify(job.inputTopology!.faces[i]?.origins)) ||
          new Set(roles.flat()).size !== inputFaces.length ||
          min.some((n, i) => Math.abs(n + max[i]) > 1e-6) ||
          Math.abs(inputProperties.Mass() / 1e9 - expectedVolume) > expectedVolume * 1e-9) {
          throw new Error('This native body is no longer an unchanged centered Box or circular Cylinder. Use uniform Scale or edit its original dimensions in history; nonuniform reconstruction would change its shape.');
        }
        const dimensions = max.map((n, i) => (n - min[i]) / 1000 * f.scale[i]) as [number, number, number];
        const resized: CadPrimitive = f.shape === 'box' ? { kind: 'box', dimensions } :
          { kind: 'cylinder', radius: dimensions[0] / 2, height: dimensions[2] };
        shape = own(primitive(resized));
        const outputFaces = shape.faces; outputFaces.forEach(own);
        origins = primitiveOrigins(outputFaces, resized, seed, own);
      }
    } else if (f?.kind === 'boolean') {
      if (!shape) throw new Error('CAD Boolean requires a CAD target.');
      let tool = own(f.tool.kind === 'brep' ? cad.deserializeShape(f.tool.brep) as cad.Shape3D : primitive(f.tool));
      const toolSeedFaces = tool.faces; toolSeedFaces.forEach(own);
      if (f.tool.kind === 'brep' && f.tool.topology && f.tool.topology.faces.length !== toolSeedFaces.length) throw new Error('CAD tool snapshot topology does not match its native faces.');
      const toolOrigins = f.tool.kind === 'brep' && f.tool.topology ?
        f.tool.topology.faces.map(face => face.origins.map(origin => `${prefix}/${f.operation}/tool/${origin}`)) :
        primitiveOrigins(toolSeedFaces, f.tool.kind === 'brep' ? undefined : f.tool, `${prefix}/${f.operation}/tool`, own);
      if (f.toolScale !== undefined) tool = own(tool.scale(f.toolScale));
      if (f.rotation) {
        const [x, y, z, w] = f.rotation, length = Math.hypot(x, y, z);
        if (length > 1e-10) tool = own(tool.rotate(2 * Math.atan2(length, w) * 180 / Math.PI, [0, 0, 0], [x / length, y / length, z / length]));
      }
      tool = own(tool.translate(f.position.map(mm) as [number, number, number]));
      const toolChecker = own(new oc.BRepCheck_Analyzer(tool.wrapped, true, false, false));
      if (!toolChecker.IsValid(tool.wrapped)) throw new Error('Invalid CAD tool BREP.');
      const inputFaces = shape.faces, toolFaces = tool.faces; inputFaces.forEach(own); toolFaces.forEach(own);
      const builder = own(f.operation === 'union' ? new oc.BRepAlgoAPI_Fuse(shape.wrapped, tool.wrapped) :
        f.operation === 'subtract' ? new oc.BRepAlgoAPI_Cut(shape.wrapped, tool.wrapped) : new oc.BRepAlgoAPI_Common(shape.wrapped, tool.wrapped));
      builder.Build();
      builder.SimplifyResult(true, true, .001);
      shape = own(cad.cast(own(builder.Shape()))) as cad.Shape3D;
      const outputFaces = shape.faces; outputFaces.forEach(own);
      origins = historyOrigins(oc, builder, outputFaces, [
        { faces: inputFaces, origins: inputFaces.map((_, i) => job.inputTopology?.faces[i]?.origins ?? [`${prefix}/unresolved`]) },
        { faces: toolFaces, origins: toolOrigins },
      ], prefix, own);
    } else if (f?.kind === 'fillet' || f?.kind === 'chamfer') {
      if (!shape) throw new Error('CAD edge feature requires a CAD target.');
      const edges = shape.edges; edges.forEach(own);
      const selected = f.edgeIds.map(id => {
        const index = edges.findIndex((_, i) => id === `${job.inputId}:edge:${i}`);
        if (index < 0) throw new Error(`Stale or unknown CAD edge ${id}.`);
        return edges[index];
      });
      const inputFaces = shape.faces; inputFaces.forEach(own);
      const convert = f.kind === 'fillet' && job.replaceFilletWithChamfer;
      const setbacks: number[] = [];
      const builder = own(f.kind === 'fillet' && !convert ? new oc.BRepFilletAPI_MakeFillet(shape.wrapped, oc.ChFi3d_FilletShape.ChFi3d_Rational) :
        new oc.BRepFilletAPI_MakeChamfer(shape.wrapped));
      selected.forEach(edge => {
        let setback = f.radius;
        if (convert) {
          const adjacent = inputFaces.filter(face => {
            const values = face.edges; values.forEach(own);
            return values.some(value => value.isSame(edge));
          });
          setback = filletChamferSetback(oc, edge, adjacent, f.radius, own);
          setbacks.push(setback);
        }
        builder.Add(mm(setback), edge.wrapped);
      });
      if (convert) featureChanges.push({ featureId: prefix, action: 'fillet-to-chamfer', setbacks });
      shape = own(cad.cast(own(builder.Shape()))) as cad.Shape3D;
      const outputFaces = shape.faces; outputFaces.forEach(own);
      origins = historyOrigins(oc, builder, outputFaces, [
        { faces: inputFaces, origins: inputFaces.map((_, i) => job.inputTopology?.faces[i]?.origins ?? [`${prefix}/unresolved`]) },
      ], prefix, own);
    } else if (f) {
      if (shape) throw new Error('Primitive replacement requires history replay.');
      shape = own(primitive(f));
      const seedFaces = shape.faces; seedFaces.forEach(own);
      origins = primitiveOrigins(seedFaces, f, prefix, own);
    }
    if (!shape) throw new Error('No CAD shape.');
    const checker = own(new oc.BRepCheck_Analyzer(shape.wrapped, true, false, false));
    if (!checker.IsValid(shape.wrapped)) throw new Error('OCCT rejected invalid BREP.');
    const solids = shape.solids; solids.forEach(own);
    if (solids.length !== 1) {
      if (f?.kind === 'boolean' && f.operation === 'union' && solids.length > 1) throw new Error('Union/Add needs one connected solid. Move the bodies until they touch or overlap, then retry. Your body is unchanged.');
      if (f?.kind === 'boolean' && f.operation === 'intersect' && !solids.length) throw new Error('These bodies have no shared solid volume. Move them to overlap before Intersect. Your body is unchanged.');
      throw new Error('This action must leave one connected solid. Reduce or move the tool so it does not remove all material or split the target. Your body is unchanged.');
    }
    const properties = own(new oc.GProp_GProps());
    oc.BRepGProp.VolumeProperties(shape.wrapped, properties, true, false, false);
    const volume = properties.Mass() / 1e9;
    if (!Number.isFinite(volume) || volume <= 1e-15) throw new Error('CAD feature has empty or nonpositive signed volume.');
    if ((f?.kind === 'face-extrude' || f?.kind === 'face-offset') && inputExtrudeVolume !== undefined &&
      (volume - inputExtrudeVolume) * Math.sign(f.distance) <= Math.max(1e-15, inputExtrudeVolume * 1e-12))
      throw new Error(f.kind === 'face-offset' ?
        'The native kernel could not resolve this face offset. Try a smaller distance or another face; the solid is unchanged.' :
        'This face edit adds/removes no measurable material. Change the signed distance or select another face; your body is unchanged.');
    const faces = shape.faces, edges = shape.edges; faces.forEach(own); edges.forEach(own);
    if (faces.length > CAD_LIMITS.topology || edges.length > CAD_LIMITS.topology) throw new Error('CAD topology budget exceeded.');
    // A loaded BREP may contain a finer cached mesh. Rebuild independently for this request.
    oc.BRepTools.Clean(shape.wrapped, true);
    // New authored snapshots contain native surfaces only. Legacy snapshots may carry
    // cached triangulations; verification ignores only those derived caches.
    const nativeBrep = shape.serialize();
    if (job.expectedBrep && nativeSnapshot(nativeBrep) !== nativeSnapshot(job.expectedBrep)) throw new Error(`CAD_HISTORY_UNVERIFIED: feature ${prefix} does not reproduce its retained native surfaces.`);
    const brep = !job.feature && job.brep ? job.brep : nativeBrep;
    const faceSketch = job.sketchFaceId ? extractCadFaceSketch(oc, shape, job.inputTopology, job.sketchFaceId, own) : undefined;
    const radii = new Map<number, number>();
    faces.forEach((face, i) => {
      if (face.geomType === 'CYLINDRE') {
        const adaptor = own(new oc.BRepAdaptor_Surface(face.wrapped, true));
        radii.set(i, own(adaptor.Cylinder()).Radius() / 1000);
      }
    });
    const detail = job.exportSampling && job.exportSampling.preset !== 'native' ?
      qualityDetail(job.exportSampling, radii.size ? Math.min(...radii.values()) : undefined) :
      { tolerance: job.tolerance, angularTolerance: job.angularTolerance ?? .2 };
    const mesh = shape.mesh({ tolerance: mm(detail.tolerance), angularTolerance: detail.angularTolerance });
    const edgeMesh = shape.meshEdges({ tolerance: mm(detail.tolerance), angularTolerance: detail.angularTolerance });
    if (mesh.triangles.length > CAD_LIMITS.triangles * 3) throw new Error('CAD tessellation budget exceeded.');
    const faceByHash = new Map(faces.map((f, i) => [f.hashCode, `${job.id}:face:${i}`]));
    const edgeByHash = new Map(edges.map((e, i) => [e.hashCode, `${job.id}:edge:${i}`]));
    const positions: number[] = [], normals: number[] = [], uvs: number[] = [], indices: number[] = [], triangleFaceIds: string[] = [];
    for (const face of faces) {
      const id = faceByHash.get(face.hashCode)!;
      const location = own(new oc.TopLoc_Location());
      const triangulation = own(oc.BRep_Tool.Triangulation(face.wrapped, location, 0));
      const part = face.triangulation(positions.length / 3);
      if (!part || !triangulation.HasUVNodes()) throw new Error(`Surface ${id} has no reliable texture coordinates.`);
      const bounds = face.UVBounds;
      const du = bounds.uMax - bounds.uMin, dv = bounds.vMax - bounds.vMin;
      if (!(du > 0 && dv > 0)) throw new Error(`Surface ${id} has degenerate texture bounds.`);
      for (const n of part.vertices) positions.push(n / 1000);
      for (const n of part.verticesNormals) normals.push(n);
      for (const n of part.trianglesIndexes) indices.push(n);
      for (let i = 0; i < part.trianglesIndexes.length / 3; i++) triangleFaceIds.push(id);
      // UVNode retains the seam-side parameter; projecting positions back onto a periodic
      // surface would collapse 0 and 2π onto one side and interpolate across the wrap.
      for (let i = 1; i <= triangulation.NbNodes(); i++) {
        const uv = triangulation.UVNode(i);
        try { uvs.push((uv.X() - bounds.uMin) / du, (uv.Y() - bounds.vMin) / dv); }
        finally { uv.delete(); }
      }
    }
    if (brep.length > CAD_LIMITS.snapshotBytes) throw new Error('CAD BREP snapshot budget exceeded.');
    if (oc.wasmMemory.buffer.byteLength > CAD_LIMITS.heapBytes) throw new Error('CAD worker heap exceeds 512 MiB budget.');
    const topology = describeTopology(job.id, faces, edges, origins ?? faces.map((_, i) =>
      job.inputTopology?.faces[i]?.origins ?? [`${prefix}/unresolved`]), own);
    const cleaned = cleanCadTessellation({
      positions, normals, uvs, indices, triangleFaceIds,
      faces: faces.map((f, i) => {
        const normal = planarFaceNormal(oc, f);
        if (!normal) {
          const point = own(f.pointOnSurface(.37, .47)), direction = own(f.normalAt(point)).toTuple(), length = Math.hypot(...direction);
          if (!Number.isFinite(length) || length < 1e-12) throw new Error('The curved face has no reliable native normal.');
          return { id: `${job.id}:face:${i}`, surface: f.geomType, offsetFrame: {
            center: point.toTuple().map(n => frameNumber(n / 1000)) as [number, number, number],
            normal: direction.map(n => frameNumber(n / length)) as [number, number, number],
          } };
        }
        const properties = own(new oc.GProp_GProps());
        oc.BRepGProp.SurfaceProperties(f.wrapped, properties, false, false);
        const center = own(properties.CentreOfMass()), length = Math.hypot(...normal);
        return { id: `${job.id}:face:${i}`, surface: f.geomType, frame: {
          center: [center.X(), center.Y(), center.Z()].map(n => frameNumber(n / 1000)) as [number, number, number],
          normal: normal.map(n => frameNumber(n / length)) as [number, number, number],
        } };
      }),
      edges: edgeMesh.edgeGroups.map(g => {
        const edge = edges.find(e => e.hashCode === g.edgeId)!;
        const meters = (point: { toTuple(): [number, number, number] }) =>
          point.toTuple().map(n => frameNumber(n / 1000)) as [number, number, number];
        const anchors: NonNullable<CadDisplay['edges'][number]['anchors']> = {};
        if (!edge.isClosed) {
          anchors.start = meters(own(edge.startPoint)); anchors.end = meters(own(edge.endPoint));
        }
        if (edge.geomType === 'LINE' || (edge.geomType === 'CIRCLE' && !edge.isClosed)) anchors.midpoint = meters(own(edge.pointAt(.5)));
        if (edge.geomType === 'CIRCLE') {
          const adaptor = own(new oc.BRepAdaptor_Curve(edge.wrapped));
          const center = own(own(adaptor.Circle()).Location());
          anchors.center = [center.X(), center.Y(), center.Z()].map(n => frameNumber(n / 1000)) as [number, number, number];
        }
        return { id: edgeByHash.get(g.edgeId)!, curve: edge.geomType, anchors,
          points: edgeMesh.lines.slice(g.start * 3, (g.start + g.count) * 3).map(n => n / 1000) };
      }),
      volume,
    });
    const roundFaces = [...radii].map(([i, radius]) => {
      const faceId = `${job.id}:face:${i}`, stations = new Set<number>();
      const used = new Set(cleaned.display.indices.flatMap((index, corner) => cleaned.display.triangleFaceIds[Math.floor(corner / 3)] === faceId ? [index] : []));
      used.forEach(index => stations.add(Math.round(cleaned.display.uvs![index * 2] * 1e9)));
      const bounds = faces[i].UVBounds;
      const inner = own(faces[i].clone()).innerWires(); inner.forEach(own);
      const outer = own(own(faces[i].clone()).outerWire()), boundary = outer.edges; boundary.forEach(own);
      const full = Math.abs(bounds.uMax - bounds.uMin - 2 * Math.PI) < 1e-8 && inner.length === 0 &&
        (boundary.length === 3 || boundary.length === 4) && boundary.filter(e => e.geomType === 'CIRCLE').length === 2 &&
        [...used].every(index => {
          const v = cleaned.display.uvs![index * 2 + 1];
          return Math.abs(v) < 1e-8 || Math.abs(v - 1) < 1e-8;
        });
      const ordered = [...stations].sort((a, b) => a - b);
      const maxStep = Math.max(...ordered.slice(1).map((u, i) => (u - ordered[i]) / 1e9 * (bounds.uMax - bounds.uMin)));
      return { faceId, radius, angularStations: stations.size, ...(full ? {
        fullCircleFacets: stations.size - 1, analyticChordDeviation: radius * (1 - Math.cos(maxStep / 2)),
      } : {}) };
    });
    const analysis = job.analysisMatrix ? analyzeNativeBody(oc, shape, faces, edges, job.id, job.analysisMatrix, own) : undefined;
    const minimumDistance = job.minimumDistance ? nativeMinimumDistance(oc, job.minimumDistance, own) : undefined;
    return { ...(minimumDistance ? { minimumDistance } : {}), brep, topology, ...(analysis ? { analysis } : {}), ...(faceSketch ? { faceSketch } : {}), ...(edgeMap ? { edgeMap } : {}), ...(faceMap ? { faceMap } : {}), ...(faceSplits ? { faceSplits } : {}), display: cleaned.display,
      exportInfo: { tolerance: detail.tolerance, angularTolerance: detail.angularTolerance,
        ...('facets' in detail ? { targetFacets: detail.facets } : {}), redundantTriangles: cleaned.removed,
        roundFaces, ...(featureChanges.length ? { features: featureChanges } : {}) } };
  } catch (error) {
    if (error instanceof Error && !/StdFail|Standard_|ChFi|BRep_API|BindingError/.test(error.message)) throw error;
    if (job.minimumDistance) throw new Error('Cannot calculate native minimum distance for the selected geometry.', { cause: error });
    const action = job.feature?.kind;
    throw new Error(action === 'face-split' ?
      'Cannot split this planar face. Use an interior closed contour or a straight boundary-to-boundary cut; your body is unchanged.' :
      action === 'face-extrude' ?
      'Cannot push/pull this planar face into one valid solid. Reduce the signed distance; do not erase or split the body. Your body is unchanged.' :
      action === 'face-offset' ?
      'Cannot offset this face into one valid solid. Reduce the distance to avoid collapsed or intersecting surfaces. Your body is unchanged.' :
      action === 'fillet' || action === 'chamfer' ?
      `Cannot build this ${action} on the selected boundary. Reduce the radius/setback or select a different edge; seams and some corner combinations are unsupported. Your body is unchanged.` :
      'Cannot combine these bodies into a valid native solid. Check that they overlap and share material volume; try a simpler tool. Your body is unchanged.', { cause: error });
  } finally {
    for (const item of owned.reverse()) { try { item.delete(); } catch { /* Some consuming kernel methods delete their input. */ } }
  }
}

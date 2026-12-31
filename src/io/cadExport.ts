import type { Project } from '../model/types';
import type { CadDetail, CadResult, CadSource } from '../cad/types';
import type { CadExportQuality } from '../cad/exportQuality';
import { cleanCadTessellation } from '../cad/tessellation';
import { runCadJob } from '../cad/jobs';
import { inheritCadAppearance } from '../cad/appearance';
import type { GeometrySimplification } from './export';

export interface CadExportBodyReport {
  bodyId: string; bodyName: string; sourceId: string; displayTriangles: number; exportTriangles: number;
  tolerance: number; angularTolerance: number; preset: string; originalVolume: number; exportVolume: number;
  targetFacets?: number; redundantTriangles: { triangle: number; faceId: string }[];
  roundFaces: NonNullable<CadResult['exportInfo']>['roundFaces'];
  features: NonNullable<NonNullable<CadResult['exportInfo']>['features']>;
}
export interface CadExportMetadata {
  sourceId: string; originalTopologyId: string; quality: CadExportBodyReport;
}
export class CadExportError extends Error {
  readonly code = 'CAD_EXPORT_FAILED';
  constructor(readonly details: { bodyId: string; sourceId: string; preset: string; featureIds: string[] }, message: string, cause: unknown) {
    super(message, { cause });
  }
}
export async function prepareCadExport(project: Project, rootId: string, options: {
  cadDetail?: CadDetail; cadQuality?: CadExportQuality; bodyQuality?: Record<string, CadExportQuality>;
  profile?: string;
  geometrySimplification?: GeometrySimplification;
}, signal?: AbortSignal) {
  const bodies: string[] = [];
  const visited = new Set<string>();
  const walk = (id: string) => {
    if (visited.has(id)) throw new Error('Invalid export hierarchy.');
    visited.add(id);
    const object = project.objectsById[id];
    if (!object) throw new Error('Select an existing module or assembly.');
    if (!object.exportIncluded) return;
    if (object.sourceId) bodies.push(id);
    object.childIds.forEach(walk);
  };
  walk(rootId);
  for (const id of Object.keys(options.bodyQuality ?? {})) {
    if (!bodies.includes(id)) throw new Error(`Body quality override "${id}" is not an included body in this export.`);
    if (project.geometrySourcesById[project.objectsById[id].sourceId!]?.type !== 'cad')
      throw new Error(`Body "${project.objectsById[id].name}" (${id}) is a mesh, not native CAD. Mesh LOD is not implemented; remove this override.`);
  }
  const sources = { ...project.geometrySourcesById }, objects = { ...project.objectsById };
  const reports: CadExportBodyReport[] = [], warnings: string[] = [];
  const metadata = new Map<string, CadExportMetadata>();
  const memo = new Map<string, Promise<CadResult>>();
  for (const bodyId of bodies) {
    const object = objects[bodyId], source = sources[object.sourceId!];
    if (source.type !== 'cad') {
      if (!options.profile && options.cadQuality && options.cadQuality.preset !== 'native') warnings.push(`Mesh "${object.name}" (${bodyId}) is unchanged: CAD quality does not implement mesh LOD.`);
      continue;
    }
    const quality = options.bodyQuality?.[bodyId] ?? options.cadQuality ?? { preset: 'native' };
    const variant = options.geometrySimplification === undefined
      ? quality.preset === 'ultraLow' || quality.preset === 'low' ? quality.preset : undefined
      : options.geometrySimplification === 'suppressBlends' ? 'ultraLow'
        : options.geometrySimplification === 'filletsToChamfers' ? 'low' : undefined;
    const shapeChange = variant !== undefined;
    const native = quality.preset === 'native';
    const detail = native ? options.cadDetail ?? source.exportDetail ?? {
      tolerance: source.tolerance, angularTolerance: source.angularTolerance ?? .2,
    } : { tolerance: source.tolerance, angularTolerance: source.angularTolerance ?? .2 };
    const namespace = shapeChange ? `export-${source.topologyId}-${variant}` : source.topologyId;
    let evaluated: CadSource = source, result: CadResult | undefined;
    try {
      const cached = cleanCadTessellation(source.display);
      const needsKernel = shapeChange || !native || !!options.cadDetail || !!source.exportDetail || !source.display.uvs || !!cached.removed.length;
      if (needsKernel) {
        const key = JSON.stringify([source.id, quality, detail, variant]);
        let pending = memo.get(key);
        if (!pending) {
          pending = runCadJob({ id: namespace, inputId: source.topologyId, brep: source.brep,
            inputTopology: source.topology, ...detail,
            ...(shapeChange || !native ? { exportOnly: true } : {}),
            ...(!native ? { exportSampling: quality } : {}),
            ...(variant ? { exportVariant: { history: source.history, preset: variant } } : {}),
          }, signal, { waitForIdle: true });
          memo.set(key, pending);
        }
        result = await pending;
        if (!shapeChange && (source.topology && JSON.stringify(result.topology) !== JSON.stringify(source.topology) ||
          Math.abs(result.display.volume - source.display.volume) > Math.max(1e-15, source.display.volume * 1e-7)))
          throw new Error('Sampling changed the native surface contract.');
        // Native BREP/history remain original even in the detached export scene.
        // Only display and variant face provenance are projected into this private view.
        evaluated = { ...source, topologyId: namespace, display: result.display, topology: result.topology };
        if (shapeChange) {
          inheritCadAppearance(source, evaluated);
          const newlyUnresolved = (evaluated.appearanceDiagnostics ?? []).slice((source.appearanceDiagnostics ?? []).length);
          if (newlyUnresolved.length) throw new Error(`Per-face finishes cannot follow altered features uniquely: ${JSON.stringify(newlyUnresolved)}. Use Native/Medium/High, or remove only the export override. Authoring assignments are preserved.`);
        }
      }
      const cleaned = cleanCadTessellation(evaluated.display);
      evaluated = { ...evaluated, display: cleaned.display };
      const derivedId = `export-body-${bodyId}`;
      sources[derivedId] = { ...evaluated, id: derivedId };
      objects[bodyId] = { ...object, sourceId: derivedId };
      const info = result?.exportInfo;
      const report: CadExportBodyReport = { bodyId, bodyName: object.name, sourceId: source.id,
        displayTriangles: source.display.indices.length / 3, exportTriangles: evaluated.display.indices.length / 3,
        preset: quality.preset, tolerance: info?.tolerance ?? detail.tolerance,
        angularTolerance: info?.angularTolerance ?? detail.angularTolerance,
        originalVolume: source.display.volume, exportVolume: evaluated.display.volume,
        ...(info?.targetFacets ? { targetFacets: info.targetFacets } : {}),
        redundantTriangles: [...new Map([...cached.removed, ...(info?.redundantTriangles ?? []), ...cleaned.removed]
          .map(cell => [`${cell.faceId}/${cell.triangle}`, cell])).values()],
        roundFaces: info?.roundFaces ?? [], features: info?.features ?? [],
      };
      reports.push(report); metadata.set(derivedId, { sourceId: source.id, originalTopologyId: source.topologyId, quality: report });
      if (report.redundantTriangles.length) warnings.push(`Body "${object.name}" (${bodyId}): OCCT singular/pole cells with exactly repeated positions were removed from derived tessellation only (${report.redundantTriangles.length}); native BREP, UV seams and area-bearing triangles are unchanged.`);
    } catch (error) {
      throw new CadExportError({ bodyId, sourceId: source.id, preset: quality.preset, featureIds: source.history.map(row => row.id) },
        `Export body "${object.name}" (${bodyId}), source ${source.id}, preset ${quality.preset}: ${error instanceof Error ? error.message : String(error)}`, error);
    }
  }
  return { project: { ...project, objectsById: objects, geometrySourcesById: sources }, reports, metadata, warnings };
}

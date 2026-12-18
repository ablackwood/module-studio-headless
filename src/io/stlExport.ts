import { Box3, BufferGeometry, Matrix4, Vector3 } from 'three';
import { compileGeometry } from '../geometry/compile';
import { attachSkinAttributes } from '../geometry/skinning';
import { restWorldMatrix } from '../model/bones';
import { validateProject, worldMatrix } from '../model/document';
import type { Project } from '../model/types';
import { prepareCadExport, type CadExportBodyReport } from './cadExport';
import { prepareMechanismExportProject } from './mechanismExport';

export interface StlExportReport {
  triangles: number;
  fileSize: number;
  dimensions: [number, number, number];
  units: 'millimeters';
  cad: CadExportBodyReport[];
  warnings: string[];
}

/** Binary STL has no unit field: coordinates are millimeters, with the authored +Y up axis. */
export async function exportStl(project: Project, rootId: string, signal?: AbortSignal): Promise<{
  bytes: ArrayBuffer; report: StlExportReport;
}> {
  const checkCancelled = () => {
    if (signal?.aborted) throw new Error('CANCELLED: STL export cancelled.');
  };
  checkCancelled();
  const issues = validateProject(project);
  if (issues.length) throw new Error(`Cannot export invalid document: ${issues.map(issue => issue.message).join('; ')}`);
  const root = project.objectsById[rootId];
  if (!root || !['module', 'assembly'].includes(root.kind)) throw new Error('Select one module or assembly to export.');
  if (!root.exportIncluded) throw new Error('Selected root is excluded from export. Enable Include in export first.');
  const prepared = await prepareCadExport(prepareMechanismExportProject(project, rootId), rootId, {}, signal);
  checkCancelled();
  const current = prepared.project;
  const bodies: { id: string; geometry: BufferGeometry; start: number; count: number }[] = [];
  let triangles = 0;
  try {
    const collect = (id: string) => {
      const object = current.objectsById[id];
      if (!object.exportIncluded) return;
      if (object.sourceId) {
        const geometry = compileGeometry(object.sourceId, current);
        const start = geometry.drawRange.start, available = geometry.index?.count ?? geometry.getAttribute('position')?.count ?? 0;
        const count = Math.min(geometry.drawRange.count, available - start);
        bodies.push({ id, geometry, start, count });
        if (!geometry.getAttribute('position') || geometry.getAttribute('position').itemSize !== 3 ||
          !Number.isInteger(start) || start < 0 || start % 3 || !Number.isInteger(count) || count <= 0 || count % 3) {
          throw new Error(`STL body "${object.name}" requires complete, nonempty triangles.`);
        }
        triangles += count / 3;
        if (triangles > 1_000_000) throw new Error('STL exceeds the 1,000,000-triangle output budget. Use coarser saved CAD export detail or export fewer bodies.');
      }
      object.childIds.forEach(collect);
    };
    collect(rootId);
    if (!triangles) throw new Error('No included geometry to export to STL.');
    const bytes = new ArrayBuffer(84 + triangles * 50), view = new DataView(bytes);
    new Uint8Array(bytes, 0, 80).set(new TextEncoder().encode('Module Studio binary STL | units=mm | up=+Y | static rest pose'));
    view.setUint32(80, triangles, true);
    const bounds = new Box3(), a = new Vector3(), b = new Vector3(), c = new Vector3();
    const normal = new Vector3(), edge = new Vector3(), sourcePoint = new Vector3(), weightedPoint = new Vector3();
    let offset = 84;
    for (const { id, geometry, start, count } of bodies) {
      checkCancelled();
      const object = current.objectsById[id], position = geometry.getAttribute('position'), index = geometry.index;
      const placement = worldMatrix(current, id);
      const skinMatrices = object.skin?.jointIds.map((jointId, i) =>
        (object.skin!.skeletonRootId ? restWorldMatrix(current, jointId) : worldMatrix(current, jointId))
          .multiply(new Matrix4().fromArray(object.skin!.inverseBindMatrices[i])));
      if (object.skin) attachSkinAttributes(geometry, object.skin);
      const joints = geometry.getAttribute('skinIndex'), weights = geometry.getAttribute('skinWeight');
      const point = (corner: number, target: Vector3) => {
        const vertex = index ? index.getX(corner) : corner;
        if (!Number.isInteger(vertex) || vertex < 0 || vertex >= position.count)
          throw new Error(`STL body "${object.name}" has an index outside its vertex buffer.`);
        sourcePoint.fromBufferAttribute(position, vertex);
        if (skinMatrices) {
          target.set(0, 0, 0);
          for (let i = 0; i < 4; i++) {
            const weight = weights.getComponent(vertex, i);
            if (weight) target.addScaledVector(weightedPoint.copy(sourcePoint)
              .applyMatrix4(skinMatrices[joints.getComponent(vertex, i)]), weight);
          }
        } else target.copy(sourcePoint).applyMatrix4(placement);
        // Validate the actual serialized precision, not just the source doubles.
        target.set(Math.fround(target.x * 1000), Math.fround(target.y * 1000), Math.fround(target.z * 1000));
        if (!target.toArray().every(Number.isFinite))
          throw new Error(`STL body "${object.name}" has coordinates outside finite Float32 millimeters.`);
      };
      for (let i = start; i < start + count; i += 3) {
        point(i, a); point(i + 1, b); point(i + 2, c);
        normal.subVectors(b, a).cross(edge.subVectors(c, a));
        if (!normal.lengthSq() || !Number.isFinite(normal.lengthSq()))
          throw new Error(`STL body "${object.name}", triangle ${i / 3} has zero or invalid area at Float32 millimeter precision. Repair the geometry or move/scale it nearer the origin.`);
        normal.normalize();
        for (const vector of [normal, a, b, c]) {
          view.setFloat32(offset, vector.x, true);
          view.setFloat32(offset + 4, vector.y, true);
          view.setFloat32(offset + 8, vector.z, true);
          offset += 12;
        }
        view.setUint16(offset, 0, true); offset += 2;
        bounds.expandByPoint(a); bounds.expandByPoint(b); bounds.expandByPoint(c);
      }
    }
    checkCancelled();
    return { bytes, report: {
      triangles, fileSize: bytes.byteLength, dimensions: bounds.getSize(new Vector3()).toArray(),
      units: 'millimeters', cad: prepared.reports, warnings: prepared.warnings,
    } };
  } finally { bodies.forEach(body => body.geometry.dispose()); }
}

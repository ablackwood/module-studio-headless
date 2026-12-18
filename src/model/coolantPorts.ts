import { Quaternion, Vector3 } from 'three';
import { rebuildEdges, validateEditableMesh } from '../topology';
import { createObject, insertObject, newId, unlockedObjectById } from './helpers';
import type { ConnectionOrigin, EditableMeshSource, Project, Vec3 } from './types';

export interface CoolantPortOptions {
  designation?: string;
  partNumber?: string;
  position?: Vec3;
  direction?: Vec3;
}

export function attachmentDirection(origin: ConnectionOrigin): Vec3 {
  const direction = new Vector3(0, 0, 1).applyQuaternion(new Quaternion().fromArray(origin.rotation)).normalize();
  // Remove axis-aligned quaternion roundoff so a zero edit cannot select a residual axis.
  const clean = (value: number) => Math.abs(value) < Number.EPSILON * 4 ? 0 : value;
  return [clean(direction.x), clean(direction.y), clean(direction.z)];
}

export function createCoolantPort(project: Project, parentId: string | null, materialId: string): string {
  const port = createObject('connector', 'Coolant port', parentId);
  const designations = new Set(Object.values(project.objectsById).map(object => object.connector?.designation));
  let index = 1;
  while (designations.has(`CP${index}`)) index++;
  port.connector = {
    connectorId: newId(), connectionType: 'coolant', designation: `CP${index}`,
    connectionOrigin: { position: [0, 0, 0], rotation: [0, 0, 0, 1] },
    connectionPoints: [],
  };
  const source: EditableMeshSource = { id: newId(), type: 'editableMesh', vertices: [], faces: [], edges: [] };
  const segments = 12;
  for (const [radius, z] of [[0.008, -0.02], [0.008, 0], [0.005, -0.02], [0.005, 0]]) {
    for (let i = 0; i < segments; i++) {
      const angle = i * Math.PI * 2 / segments;
      source.vertices.push({ id: newId(), position: [radius * Math.cos(angle), radius * Math.sin(angle), z] });
    }
  }
  for (let i = 0; i < segments; i++) {
    const j = (i + 1) % segments;
    for (const loop of [
      [i, j, j + segments, i + segments],
      [i + 2 * segments, i + 3 * segments, j + 3 * segments, j + 2 * segments],
      [i + segments, j + segments, j + 3 * segments, i + 3 * segments],
      [i, i + 2 * segments, j + 2 * segments, j],
    ]) source.faces.push({ id: newId(), vertexIds: loop.map(vertex => source.vertices[vertex].id) });
  }
  rebuildEdges(source);
  const issues = validateEditableMesh(source);
  if (issues.length) throw new Error(`Invalid coolant fitting: ${issues.join('\n')}`);
  project.geometrySourcesById[source.id] = source;
  insertObject(project, port);
  const fitting = createObject('mesh', 'Coolant fitting', port.id);
  fitting.sourceId = source.id;
  fitting.materialId = materialId;
  insertObject(project, fitting);
  return port.id;
}

export function setCoolantPort(project: Project, id: string, options: CoolantPortOptions): void {
  const connector = unlockedObjectById(project, id).connector;
  if (connector?.connectionType !== 'coolant') throw new Error('Select a coolant port.');
  let rotation = connector.connectionOrigin.rotation;
  if (options.direction !== undefined) {
    const values = options.direction;
    if (!Array.isArray(values) || values.length !== 3 || !values.every(Number.isFinite)) throw new Error('Hose exit normal must contain three finite numbers.');
    const scale = Math.max(...values.map(Math.abs));
    if (!scale) throw new Error('Hose exit normal must be a finite, non-zero vector.');
    const direction = new Vector3(values[0] / scale, values[1] / scale, values[2] / scale).normalize();
    const current = new Quaternion().fromArray(rotation);
    const delta = new Quaternion().setFromUnitVectors(new Vector3().fromArray(attachmentDirection(connector.connectionOrigin)), direction);
    current.premultiply(delta).normalize();
    rotation = [current.x, current.y, current.z, current.w];
  }
  if (options.position !== undefined) {
    if (!Array.isArray(options.position) || options.position.length !== 3 || !options.position.every(Number.isFinite)) throw new Error('Hose exit position must contain three finite numbers.');
    connector.connectionOrigin.position = [...options.position];
  }
  connector.connectionOrigin.rotation = rotation;
  if (options.designation !== undefined) connector.designation = options.designation;
  if (options.partNumber !== undefined) connector.partNumber = options.partNumber;
}

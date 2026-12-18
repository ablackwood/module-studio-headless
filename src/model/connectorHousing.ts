import { rebuildEdges, validateEditableMesh } from '../topology';
import { cloneDocument, createMaterial, identity, newId, unlockedObjectById } from './helpers';
import type { ConnectionPoint, ConnectorHousing, EditableMeshSource, GeometrySource, PointGridOptions, Project, SceneObject, Vec3 } from './types';

export const DEFAULT_POINT_GRID: PointGridOptions = {
  rows: 2, columns: 6, pinCount: 12, spacingX: 0.004, spacingY: 0.004,
  startNumber: 1, ordering: 'row', positionZ: 0.0075,
};
export const DEFAULT_HOUSING: Omit<ConnectorHousing, 'shapeSignature'> = {
  nominalDimensions: [0.025, 0.015, 0.015], wallThickness: 0.002, clearance: 0.0005, frontSign: 1,
};

export function normalizePointGrid(options: PointGridOptions): PointGridOptions {
  if (!options || !Number.isSafeInteger(options.rows) || options.rows < 1 || options.rows > 10000 ||
      !Number.isSafeInteger(options.columns) || options.columns < 1) throw new Error('Point grids require positive integer rows/columns and at most 10,000 points.');
  const count = options.pinCount ?? options.rows * options.columns;
  if (!Number.isSafeInteger(count) || count < 1 || count > 10000) throw new Error('Point grids require 1–10,000 points.');
  if (![options.spacingX, options.spacingY, options.positionZ].every(Number.isFinite) || options.spacingX <= 0 || options.spacingY <= 0) throw new Error('Grid spacing must be positive finite meters, and Z must be finite.');
  if (!Number.isSafeInteger(options.startNumber) || options.startNumber < 0 || !Number.isSafeInteger(options.startNumber + count - 1)) throw new Error('Starting cavity number must be a non-negative safe integer.');
  if (!['row', 'column'].includes(options.ordering)) throw new Error('Grid ordering must be row or column.');
  if (options.axisSigns !== undefined && (!Array.isArray(options.axisSigns) || options.axisSigns.length !== 2 || options.axisSigns.some(v => v !== 1 && v !== -1))) throw new Error('Grid axis signs must be +1 or -1.');
  return { ...cloneDocument(options), columns: options.pinCount === undefined ? options.columns : Math.ceil(count / options.rows) };
}

export function validateHousing(config: Omit<ConnectorHousing, 'shapeSignature'>): void {
  if (!config || !Array.isArray(config.nominalDimensions) || config.nominalDimensions.length !== 3 ||
      !config.nominalDimensions.every(v => Number.isFinite(v) && v >= 0.000001 && v <= 1000) ||
      !Number.isFinite(config.wallThickness) || config.wallThickness < 0.000001 ||
      !Number.isFinite(config.clearance) || config.clearance < 0 || config.clearance > 1000 ||
      ![1, -1].includes(config.frontSign)) throw new Error('Housing requires finite positive dimensions/walls and non-negative clearance.');
  const [w, h, d] = config.nominalDimensions, t = config.wallThickness;
  if (w <= 2 * t || h <= 2 * t || d <= t) throw new Error('Housing walls must leave an open cavity inside the nominal dimensions.');
}

/** IDs are deliberately omitted, so component import and Make unique preserve ownership. */
export function housingSignature(source: GeometrySource | undefined): string {
  if (source?.type !== 'editableMesh') return '';
  const indices = new Map(source.vertices.map((v, i) => [v.id, i]));
  return JSON.stringify([
    source.vertices.map(v => v.position),
    source.faces.map(f => [f.vertexIds.map(id => indices.get(id)), f.materialId, f.uvs, f.normals]),
    source.edges.map(e => [e.vertexIds.map(id => indices.get(id)), e.hard]),
  ]);
}

/** One watertight solid: four side walls, a back wall and an unobstructed +Z mouth. */
export function createHousingShell(dimensions: Vec3, wall: number, frontSign: 1 | -1 = 1): EditableMeshSource {
  validateHousing({ nominalDimensions: dimensions, wallThickness: wall, clearance: 0, frontSign });
  const [w, h, d] = dimensions;
  const ring = (x: number, y: number, z: number): Vec3[] => [[-x, -y, z], [x, -y, z], [x, y, z], [-x, y, z]];
  const positions = [
    ...ring(w / 2, h / 2, -d / 2), ...ring(w / 2, h / 2, d / 2),
    ...ring(w / 2 - wall, h / 2 - wall, d / 2), ...ring(w / 2 - wall, h / 2 - wall, -d / 2 + wall),
  ];
  const loops = [[3, 2, 1, 0], [12, 13, 14, 15]];
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    loops.push([i, j, j + 4, i + 4], [i + 4, j + 4, j + 8, i + 8], [i + 8, j + 8, j + 12, i + 12]);
  }
  const source: EditableMeshSource = {
    id: newId(), type: 'editableMesh',
    vertices: positions.map(position => ({ id: newId(), position: [position[0], position[1], position[2] * frontSign] })),
    faces: loops.map(loop => ({ id: newId(), vertexIds: (frontSign === -1 ? [...loop].reverse() : loop).map(i => String(i)) })),
    edges: [],
  };
  source.faces.forEach(face => { face.vertexIds = face.vertexIds.map(i => source.vertices[Number(i)].id); });
  rebuildEdges(source);
  const issues = validateEditableMesh(source);
  if (issues.length) throw new Error(issues.join('\n'));
  return source;
}

export function managedHousing(project: Project, connectorId: string): SceneObject | undefined {
  return project.objectsById[connectorId]?.childIds.map(id => project.objectsById[id]).find(o => o?.connectorHousing);
}

export function housingIsManaged(project: Project, object: SceneObject): boolean {
  return !!object.connectorHousing && object.kind === 'mesh' &&
    object.parentId !== null && project.objectsById[object.parentId]?.kind === 'connector' &&
    JSON.stringify(object.transform) === JSON.stringify(identity()) &&
    object.connectorHousing.shapeSignature === housingSignature(project.geometrySourcesById[object.sourceId!]);
}

export function housingDimensions(config: Omit<ConnectorHousing, 'shapeSignature'>, points: ConnectionPoint[]): Vec3 {
  validateHousing(config);
  const margin = config.wallThickness + config.clearance;
  let x = 0, y = 0;
  for (const point of points) {
    if (!point.position.every(Number.isFinite)) throw new Error('Point positions must be finite.');
    x = Math.max(x, Math.abs(point.position[0])); y = Math.max(y, Math.abs(point.position[1]));
  }
  return [Math.max(config.nominalDimensions[0], 2 * (x + margin)), Math.max(config.nominalDimensions[1], 2 * (y + margin)), config.nominalDimensions[2]];
}

/** Prepare before publishing: direct grid API calls are atomic even outside the store. */
export function prepareHousingResize(project: Project, connectorId: string, points: ConnectionPoint[], config?: Omit<ConnectorHousing, 'shapeSignature'>) {
  const object = managedHousing(project, connectorId);
  if (!object) {
    if (config) throw new Error('This connector has no managed housing.');
    return () => {};
  }
  if (!housingIsManaged(project, object)) {
    if (config) throw new Error('Housing was customized. Automatic resizing is detached; replace it with a new preset to reset.');
    return () => { delete object.connectorHousing; };
  }
  unlockedObjectById(project, object.id);
  const settings = cloneDocument(config ?? object.connectorHousing!);
  const source = createHousingShell(housingDimensions(settings, points), settings.wallThickness, settings.frontSign);
  const signature = housingSignature(source);
  return () => {
    if (signature !== object.connectorHousing!.shapeSignature) {
      project.geometrySourcesById[source.id] = source;
      object.sourceId = source.id;
    }
    object.connectorHousing = { ...settings, shapeSignature: signature };
  };
}

export function updateConnectorHousing(project: Project, connectorId: string, config: Omit<ConnectorHousing, 'shapeSignature'>): void {
  const object = unlockedObjectById(project, connectorId);
  if (!object.connector) throw new Error('Select a connector.');
  prepareHousingResize(project, connectorId, object.connector.connectionPoints, config)();
}

export function setConnectorHousingColor(project: Project, connectorId: string, color: string): void {
  unlockedObjectById(project, connectorId);
  const housing = managedHousing(project, connectorId);
  if (!housing || !housingIsManaged(project, housing)) throw new Error('Select the customized housing mesh to edit its material.');
  unlockedObjectById(project, housing.id);
  if (!/^#[0-9a-f]{6}$/i.test(color)) throw new Error('Housing color must be #RRGGBB.');
  const material = project.materialsById[housing.materialId ?? ''];
  if (housing.materialId && !material) throw new Error('Housing material is missing.');
  if (material?.color === color) return;
  const copy = material ? { ...cloneDocument(material), id: newId(), color } : createMaterial('Connector housing finish', color);
  project.materialsById[copy.id] = copy;
  housing.materialId = copy.id;
}

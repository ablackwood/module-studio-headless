/**
 * Runtime GLB contract v1. Independent of the authoring document and editor caches.
 * glTF node extras.moduleEditor becomes Object3D.userData.moduleEditor.
 * Units: meters; right-handed Y-up; +Z front. Attachment +Z is wire/hose exit, +Y up.
 * A consumer assigns instanceId; definition IDs and human labels are not instance keys.
 */
import { Matrix4, Object3D, Quaternion, Vector3 } from 'three';

export const MODULE_EDITOR_SCHEMA_VERSION = 1 as const;
export type Position = [number, number, number];
export type Rotation = [number, number, number, number];
export interface AttachmentOrigin { position: Position; rotation: Rotation }
export interface PointExtras extends AttachmentOrigin {
  pointId: string;
  cavityLabel: string;
  physicalObjectId?: string;
}
export interface ComponentExtras {
  schemaVersion: 1;
  kind: 'module' | 'assembly' | 'mesh' | 'connector';
  objectId: string;
}
export interface ModuleExtras extends ComponentExtras {
  kind: 'module' | 'assembly';
  moduleDefinitionId: string;
  manufacturer?: string;
  partNumber?: string;
  description?: string;
  units?: 'meters';
  upAxis?: '+Y';
  frontAxis?: '+Z';
}
export interface ConnectorExtras extends ComponentExtras {
  kind: 'connector';
  connectionType?: 'electrical' | 'coolant';
  connectorId: string;
  designation: string;
  partNumber?: string;
  cavityCount?: number;
  connectionOrigin: AttachmentOrigin;
  connectionPoints: PointExtras[];
}
export type ModuleEditorExtras = ComponentExtras | ModuleExtras | ConnectorExtras;
export interface ConnectionAddress { instanceId: string; connectorId: string; pointId?: string }
export interface DiscoveredConnector { node: Object3D; metadata: ConnectorExtras }
export interface DiscoveredModule {
  root: Object3D;
  metadata: ModuleExtras;
  connectors: Map<string, DiscoveredConnector>;
  coolantPorts: Map<string, DiscoveredConnector>;
}
export interface ModuleInstance { instanceId: string; root: Object3D; definition: DiscoveredModule }
export interface WorldAttachment {
  address: ConnectionAddress;
  position: Vector3;
  rotation: Quaternion;
  direction: Vector3;
  up: Vector3;
  connector: DiscoveredConnector;
  point?: PointExtras;
  connectionType: 'electrical' | 'coolant';
}

function text(value: unknown, label: string) {
  if (typeof value !== 'string' || !value.length) throw new Error(`Invalid moduleEditor ${label}.`);
}
function tuple(value: unknown, length: number, label: string): asserts value is number[] {
  if (!Array.isArray(value) || value.length !== length || !value.every(n => typeof n === 'number' && Number.isFinite(n))) throw new Error(`Invalid moduleEditor ${label}.`);
}
function checkOrigin(value: unknown) {
  if (!value || typeof value !== 'object') throw new Error('Missing attachment origin.');
  const origin = value as AttachmentOrigin;
  tuple(origin.position, 3, 'attachment position');
  tuple(origin.rotation, 4, 'attachment rotation');
  if (Math.abs(Math.hypot(...origin.rotation) - 1) > 1e-4) throw new Error('Attachment quaternion must be normalized.');
}

/** Unknown future versions are errors, never silently interpreted as v1. */
export function readModuleEditorExtras(node: Object3D): ModuleEditorExtras | undefined {
  const value: unknown = node.userData.moduleEditor;
  if (value === undefined) return undefined;
  if (!value || typeof value !== 'object') throw new Error(`Invalid moduleEditor extras on ${node.name}.`);
  const data = value as ModuleEditorExtras;
  if (data.schemaVersion !== MODULE_EDITOR_SCHEMA_VERSION) {
    const version = typeof data.schemaVersion === 'number' ? data.schemaVersion : 'non-numeric';
    throw new Error(`Unsupported moduleEditor schema ${version} on ${node.name}; no runtime migration is registered.`);
  }
  if (!['module', 'assembly', 'connector', 'mesh'].includes(data.kind)) throw new Error('Unknown moduleEditor node kind.');
  text(data.objectId, 'objectId');
  if (data.kind === 'connector') {
    const c = data as ConnectorExtras;
    if (c.connectionType !== undefined && !['electrical', 'coolant'].includes(c.connectionType)) throw new Error('Unknown connector connection type.');
    text(c.connectorId, 'connectorId'); text(c.designation, 'designation');
    checkOrigin(c.connectionOrigin);
    if (!Array.isArray(c.connectionPoints)) throw new Error('Connector connectionPoints must be explicit (an empty array is valid).');
    if (c.connectionType === 'coolant' && (c.connectionPoints.length || (c.cavityCount !== undefined && c.cavityCount !== 0))) throw new Error('Coolant ports cannot contain electrical cavities.');
    const ids = new Set<string>();
    const labels = new Set<string>();
    for (const point of c.connectionPoints) {
      text(point?.pointId, 'pointId'); checkOrigin(point);
      if (typeof point.cavityLabel !== 'string') throw new Error('Cavity label must be a string.');
      if (ids.has(point.pointId)) throw new Error(`Duplicate pointId ${point.pointId}.`);
      if (point.cavityLabel && labels.has(point.cavityLabel)) throw new Error(`Duplicate cavity label ${point.cavityLabel}.`);
      ids.add(point.pointId); if (point.cavityLabel) labels.add(point.cavityLabel);
    }
  }
  if (data.kind === 'module') text((data as ModuleExtras).moduleDefinitionId, 'moduleDefinitionId');
  return data;
}

/** Find a single exported definition root; nested semantic modules remain selectable. */
export function discoverModule(root: Object3D): DiscoveredModule {
  let definitionRoot: Object3D | undefined;
  let metadata: ModuleExtras | undefined;
  const connectors = new Map<string, DiscoveredConnector>();
  const coolantPorts = new Map<string, DiscoveredConnector>();
  const objects = new Set<string>();
  root.traverse(node => {
    const data = readModuleEditorExtras(node);
    if (!data) return;
    if (objects.has(data.objectId)) throw new Error(`Duplicate exported objectId ${data.objectId}; discover instances separately.`);
    objects.add(data.objectId);
    if ((data.kind === 'module' || data.kind === 'assembly') && 'moduleDefinitionId' in data) {
      if (!definitionRoot) { definitionRoot = node; metadata = data as ModuleExtras; text(metadata.moduleDefinitionId, 'moduleDefinitionId'); }
      else {
        let ancestor = node.parent;
        while (ancestor && ancestor !== definitionRoot) ancestor = ancestor.parent;
        if (!ancestor) throw new Error('More than one definition root: discover each module instance separately.');
      }
    }
    if (data.kind === 'connector') {
      const c = data as ConnectorExtras;
      if (connectors.has(c.connectorId)) throw new Error(`Duplicate connectorId ${c.connectorId}; connection addresses would be ambiguous.`);
      connectors.set(c.connectorId, { node, metadata: c });
      if (c.connectionType === 'coolant') coolantPorts.set(c.connectorId, connectors.get(c.connectorId)!);
    }
  });
  if (!definitionRoot || !metadata) throw new Error('GLB has no moduleEditor module/assembly definition root.');
  for (const connector of connectors.values()) {
    let ancestor: Object3D | null = connector.node;
    while (ancestor && ancestor !== definitionRoot) ancestor = ancestor.parent;
    if (!ancestor) throw new Error(`Connector ${connector.metadata.connectorId} is outside the exported definition.`);
  }
  return { root: definitionRoot, metadata, connectors, coolantPorts };
}

/** Does not clone or take resource ownership; pass each independently placed clone. */
export function createModuleInstance(root: Object3D, instanceId: string): ModuleInstance {
  text(instanceId, 'instanceId');
  return { instanceId, root, definition: discoverModule(root) };
}

function worldOrientation(matrix: Matrix4): Quaternion {
  if (!matrix.elements.every(Number.isFinite)) throw new Error('Attachment world transform must contain only finite values.');
  const x = new Vector3().setFromMatrixColumn(matrix, 0);
  const y = new Vector3().setFromMatrixColumn(matrix, 1);
  const z = new Vector3().setFromMatrixColumn(matrix, 2);
  const scale = [x.length(), y.length(), z.length()];
  const max = Math.max(...scale);
  if (!max || !Number.isFinite(max) || matrix.determinant() <= 0 || Math.min(...scale) / max < 1 - 1e-5 ||
    Math.abs(x.dot(y)) / (max * max) > 1e-5 || Math.abs(x.dot(z)) / (max * max) > 1e-5 ||
    Math.abs(y.dot(z)) / (max * max) > 1e-5) throw new Error('Attachment ancestors must have positive uniform scale without shear.');
  return new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(x.normalize(), y.normalize(), z.normalize()));
}

export function resolveAttachment(instance: ModuleInstance, address: ConnectionAddress): WorldAttachment {
  if (address.instanceId !== instance.instanceId) throw new Error(`Instance mismatch: ${address.instanceId} is not ${instance.instanceId}.`);
  const connector = instance.definition.connectors.get(address.connectorId);
  if (!connector) throw new Error(`Unknown connectorId ${address.connectorId} in instance ${address.instanceId}.`);
  const point = address.pointId === undefined ? undefined : connector.metadata.connectionPoints.find(p => p.pointId === address.pointId);
  if (address.pointId !== undefined && !point) throw new Error(`Unknown pointId ${address.pointId} in connector ${address.connectorId}.`);
  const local = point ?? connector.metadata.connectionOrigin;
  connector.node.updateWorldMatrix(true, false);
  const rotation = worldOrientation(connector.node.matrixWorld).multiply(new Quaternion().fromArray(local.rotation)).normalize();
  const position = new Vector3().fromArray(local.position).applyMatrix4(connector.node.matrixWorld);
  if (!position.toArray().every(Number.isFinite)) throw new Error('Attachment world position exceeds finite coordinate limits.');
  return {
    address: { ...address }, connector, point, connectionType: connector.metadata.connectionType ?? 'electrical',
    position,
    rotation,
    direction: new Vector3(0, 0, 1).applyQuaternion(rotation),
    up: new Vector3(0, 1, 0).applyQuaternion(rotation),
  };
}

export function resolveCoolantAttachment(instance: ModuleInstance, address: ConnectionAddress): WorldAttachment {
  const attachment = resolveAttachment(instance, address);
  if (attachment.connectionType !== 'coolant') throw new Error(`Connector ${address.connectorId} is not a coolant port.`);
  return attachment;
}

/** Strict lookup only. No circuit, net, or proximity-derived assignment is inferred. */
export function resolveWorldAttachment(instances: ReadonlyMap<string, ModuleInstance>, address: ConnectionAddress): WorldAttachment {
  const instance = instances.get(address.instanceId);
  if (!instance) throw new Error(`Unknown module instance ${address.instanceId}.`);
  return resolveAttachment(instance, address);
}

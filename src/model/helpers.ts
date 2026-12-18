import type { MaterialDefinition, Project, SceneObject, Transform } from './types';

export const newId = (): string => crypto.randomUUID();
export const identity = (): Transform => ({ position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] });
export const owns = (map: object, key: string): boolean => Object.prototype.hasOwnProperty.call(map, key);
export function objectById(project: Project, id: string): SceneObject {
  if (!owns(project.objectsById, id)) throw new Error(`Object "${id}" does not exist.`);
  return project.objectsById[id];
}
export function unlockedObjectById(project: Project, id: string): SceneObject {
  const object = objectById(project, id), seen = new Set<string>();
  let cursor: SceneObject | undefined = object;
  while (cursor) {
    if (seen.has(cursor.id)) throw new Error('Hierarchy contains a cycle.');
    seen.add(cursor.id);
    if (cursor.locked) throw new Error(`"${cursor.name}" is locked. Unlock it first.`);
    cursor = cursor.parentId === null ? undefined : objectById(project, cursor.parentId);
  }
  return object;
}
export function createObject(kind: SceneObject['kind'], name: string, parentId: string | null = null): SceneObject {
  return { id: newId(), kind, name, parentId, childIds: [], transform: identity(), visible: true, locked: false, exportIncluded: true };
}
export function insertObject(project: Project, object: SceneObject): void {
  const siblings = object.parentId === null ? project.rootObjectIds : objectById(project, object.parentId).childIds;
  project.objectsById[object.id] = object;
  siblings.push(object.id);
}
export function createMaterial(name: string, color: string, metalness = 0): MaterialDefinition {
  return { id: newId(), name, color, roughness: 0.65, metalness, textureRepeat: [1, 1], textureOffset: [0, 0], textureRotation: 0, flatShading: false };
}
export function subtreeIds(project: Project, id: string): string[] {
  const result: string[] = [], seen = new Set<string>(), pending = [id];
  while (pending.length) {
    const current = pending.pop()!;
    if (seen.has(current)) throw new Error('Hierarchy contains a cycle or repeated child.');
    seen.add(current);
    const object = objectById(project, current);
    result.push(current);
    pending.push(...object.childIds.slice().reverse());
  }
  return result;
}
/** Document metadata is cloned; large immutable asset payloads are deliberately shared. */
export function cloneDocument<T>(value: T): T {
  if (value instanceof Uint8Array) return value;
  if (Array.isArray(value)) return value.map(cloneDocument) as T;
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, cloneDocument(item)])) as T;
  }
  return value;
}

import type { Project } from '../src/model/types';

const tables = [
  'objectsById',
  'geometrySourcesById',
  'materialsById',
  'assetsById',
  'mechanismsById',
  'sketchesById',
  'characterClipsById',
  'referenceCanvasesById',
  'modelingJobs',
] as const;
const metadata = ['name', 'engineering', 'rootObjectIds', 'referenceImage'] as const;

// EditorStore deeply freezes and shares unchanged values; no serialization of geometry or image bytes.
export function changes(before: Project, now: Project) {
  const entries = [];
  for (const key of tables) {
    if (before[key] === now[key]) continue;
    const a: Record<string, unknown> = before[key] ?? {},
      b: Record<string, unknown> = now[key] ?? {};
    for (const id of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (a[id] === b[id]) continue;
      const change = !Object.hasOwn(a, id) ? 'added' : !Object.hasOwn(b, id) ? 'removed' : 'updated';
      const entry = { table: key, id, change };
      if (key === 'objectsById') {
        const { name, kind, parentId } = now.objectsById[id] ?? before.objectsById[id];
        entries.push({ ...entry, name, kind, parentId });
      } else entries.push(entry);
    }
  }
  for (const key of metadata)
    if (before[key] !== now[key]) entries.push({ table: 'project', id: key, change: 'updated' });
  return entries;
}

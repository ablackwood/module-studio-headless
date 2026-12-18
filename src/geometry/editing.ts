import type { EditableMeshSource, GeometrySource, Project } from '../model/types';
import { evaluateBooleanSource, SOLID_LIMITS } from '../solid';
import { evaluatePrimitiveMesh } from '../topology/procedural';

type Dependency = { id: string; source: GeometrySource; signature: string };
type CachedMesh = { dependencies: Dependency[]; mesh: EditableMeshSource };
const cache = new WeakMap<GeometrySource, CachedMesh>();

function freeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

/** Pure source-local topology. Cached generated views must never become drafts. */
export function evaluateEditingSource(sourceId: string, sources: Project['geometrySourcesById']): EditableMeshSource {
  if (!Object.hasOwn(sources, sourceId)) throw new Error(`Missing geometry source "${sourceId}".`);
  const source = sources[sourceId];
  if (source.type === 'cad') throw new Error('CAD bodies use logical B-rep topology. Use the CAD panel, not mesh editing.');
  if (source.type === 'editableMesh') return source;
  if (source.type === 'solidBoolean') return source.evaluated;
  const dependencies: Dependency[] = [], active = new Set<string>(), visited = new Set<string>();
  const visit = (id: string, depth = 0): void => {
    if (depth > SOLID_LIMITS.depth) throw new Error(`Boolean graph depth exceeds ${SOLID_LIMITS.depth}.`);
    if (active.has(id)) throw new Error(`Cyclic geometry source graph at "${id}".`);
    if (visited.has(id)) return;
    if (!Object.hasOwn(sources, id)) throw new Error(`Missing geometry source "${id}".`);
    const dependency = sources[id];
    if (dependency.id !== id) throw new Error(`Geometry source ID does not match "${id}".`);
    active.add(id);
    if (dependencies.length >= SOLID_LIMITS.nodes) throw new Error(`Boolean graph node budget exceeds ${SOLID_LIMITS.nodes}.`);
    // Identity detects immutable replacement; signatures also detect nested
    // in-place edits in command drafts without trusting shallow Object.freeze.
    dependencies.push({ id, source: dependency, signature: JSON.stringify(dependency) });
    if (dependency.type === 'boolean') {
      visit(dependency.baseSourceId, depth + 1);
      visit(dependency.cutterSourceId, depth + 1);
    }
    active.delete(id);
    visited.add(id);
  };
  visit(sourceId);
  const previous = cache.get(source);
  if (previous && previous.dependencies.length === dependencies.length &&
      dependencies.every((dependency, index) => {
        const old = previous.dependencies[index];
        return old.id === dependency.id && old.source === dependency.source && old.signature === dependency.signature;
      })) return previous.mesh;
  const mesh = freeze(source.type === 'primitive'
    ? evaluatePrimitiveMesh(source)
    : evaluateBooleanSource(sourceId, sources));
  cache.set(source, { dependencies, mesh });
  return mesh;
}

import { z } from 'zod';
import { compileProcedural, component, procedural, type Node } from '../agent/procedural';
export const name = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,39}$/);
export const searchInput = z.strictObject({
  query: z.string().trim().max(100).optional(),
  family: name.optional(),
  offset: z.number().int().nonnegative().optional(),
  limit: z.number().int().min(1).max(24).optional(),
  detail: z.boolean().optional(),
});
const params = z.record(name, z.number().finite());
export const request = z.strictObject({ id: name, args: params.optional() });
export const imports = z.record(name, request).refine((m) => Object.keys(m).length <= 32, 'At most 32 imports');
export const manifest = z.strictObject({
  id: name,
  description: z.string().trim().min(1).max(160),
  defaults: z.record(name, z.number().positive().finite()),
  nodes: component.shape.nodes,
});
type Manifest = z.infer<typeof manifest>;
export type Spec = z.infer<typeof request>;
export interface Entry {
  id: string;
  family: string;
  description: string;
  defaults: Record<string, number>;
  build: (args: Record<string, number>) => Node[];
}
export class ComponentLibrary {
  search(input: z.infer<typeof searchInput> = {}) {
    const { query = '', family, offset = 0, limit = 8, detail = false } = searchInput.parse(input);
    const words = query.toLowerCase().split(/[\s-]+/);
    const results = [...this.entries.values()]
      .filter(
        (e) =>
          (!family || e.family === family) &&
          words.every((w) => (e.id + ' ' + e.family + ' ' + e.description).toLowerCase().includes(w)),
      )
      .sort((a, b) => Number(b.id === query) - Number(a.id === query) || a.id.localeCompare(b.id));
    const items = results
      .slice(offset, offset + limit)
      .map((e) => ({
        id: e.id,
        family: e.family,
        ...(detail || query === e.id ? { description: e.description, defaults: { ...e.defaults } } : {}),
      }));
    return {
      total: results.length,
      items,
      ...(offset + items.length < results.length ? { next: offset + items.length } : {}),
    };
  }
  private entries = new Map<string, Entry>();
  private definitions = new Map<string, Manifest>();
  register(data: Manifest) {
    const def = manifest.parse(data);
    if (this.entries.has(def.id)) throw Error('Duplicate component: ' + def.id);
    if (this.definitions.size >= 128) throw Error('Session library full');
    if (def.nodes.some((n) => 'use' in n)) throw Error('Undeclared dependency');
    const unit = { inputs: def.defaults, nodes: def.nodes };
    compileProcedural({ name: def.id, components: { unit }, nodes: [{ id: 'unit', use: 'unit' }] });
    this.definitions.set(def.id, def);
    this.entries.set(def.id, {
      id: def.id,
      description: def.description,
      defaults: def.defaults,
      family: 'custom',
      build: () => def.nodes,
    });
    return { id: def.id };
  }
  export(id: string) {
    const def = this.definitions.get(id);
    if (!def) throw Error('Unknown custom component: ' + id);
    return structuredClone(def);
  }
  constructor(entries: Entry[]) {
    for (const e of entries) {
      if (this.entries.has(e.id)) throw Error('Duplicate component: ' + e.id);
      this.entries.set(name.parse(e.id), { ...e, defaults: { ...e.defaults } });
    }
  }
  resolve(spec: Spec) {
    const entry = this.entries.get(spec.id);
    if (!entry) throw Error('Unknown component: ' + spec.id);
    for (const [k, v] of Object.entries(spec.args ?? {})) {
      if (!Object.hasOwn(entry.defaults, k)) throw Error('Unknown dimension: ' + k);
      if (!Number.isFinite(v) || v <= 0) throw Error('Expected positive dimension: ' + k);
    }
    const args = { ...entry.defaults, ...spec.args };
    return { nodes: entry.build(args), ...(this.definitions.has(spec.id) ? { inputs: args } : {}) };
  }
  compile(spec: Spec) {
    const unit = this.resolve(request.parse(spec));
    if (unit.inputs || unit.nodes.some((n) => n.id === '$'))
      return compileProcedural({ name: spec.id, components: { unit }, nodes: [{ id: 'unit', use: 'unit' }] });
    return compileProcedural({ name: spec.id, ...unit });
  }
  assembly(recipe: z.infer<typeof procedural>, library: z.infer<typeof imports> = {}) {
    const components = { ...recipe.components };
    for (const [key, spec] of Object.entries(imports.parse(library))) {
      if (Object.hasOwn(components, key)) throw Error('Duplicate component alias: ' + key);
      components[key] = this.resolve(spec);
    }
    return compileProcedural({ ...recipe, components });
  }
}

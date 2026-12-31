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
const versionNumber = z.number().int().positive().max(2147483647);
export const request = z.strictObject({ id: name, version: versionNumber.optional(), args: params.optional() });
export const imports = z.record(name, request).refine((m) => Object.keys(m).length <= 32, 'At most 32 imports');
export const manifest = z.strictObject({
  id: name,
  description: z.string().trim().min(1).max(160),
  defaults: z.record(name, z.number().positive().finite()),
  nodes: component.shape.nodes,
  version: versionNumber.optional(),
  dependencies: z
    .record(name, request.extend({ version: versionNumber }))
    .refine((x) => Object.keys(x).length <= 31)
    .optional(),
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
    const items = results.slice(offset, offset + limit).map((e) => ({
      id: e.id,
      family: e.family,
      version: this.latest.get(e.id),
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
  private latest = new Map<string, number>();
  constructor(entries: Entry[]) {
    for (const e of entries) {
      if (this.entries.has(e.id)) throw Error('Duplicate component: ' + e.id);
      this.entries.set(name.parse(e.id), { ...e, defaults: { ...e.defaults } });
      this.latest.set(e.id, 1);
    }
  }
  register(data: Manifest) {
    const def = manifest.parse(data),
      version = def.version ?? 1;
    const existing = this.entries.get(def.id);
    if (existing && existing.family !== 'custom') throw Error('Built-in id reserved: ' + def.id);
    const key = def.id + '@' + version;
    if (this.definitions.has(key)) throw Error('Duplicate component: ' + key);
    if (this.definitions.size >= 128) throw Error('Session library full');
    // Resolve every declared dependency before committing the immutable definition.
    const deps = def.dependencies ?? {};
    for (const node of def.nodes)
      if ('use' in node && !Object.hasOwn(deps, node.use)) throw Error('Undeclared dependency: ' + node.use);
    let root = 'Root';
    while (Object.hasOwn(deps, root)) root += 'X';
    this.assembly(
      {
        name: def.id,
        nodes: [{ id: 'unit', use: root }],
        components: { [root]: { inputs: def.defaults, nodes: def.nodes } },
      },
      deps,
    );
    this.definitions.set(key, { ...def, version });
    if (version > (this.latest.get(def.id) ?? 0)) {
      this.latest.set(def.id, version);
      this.entries.set(def.id, {
        id: def.id,
        description: def.description,
        defaults: def.defaults,
        family: 'custom',
        build: () => def.nodes,
      });
    }
    return { id: def.id, version };
  }
  export(id: string, version = this.latest.get(id)) {
    const def = this.definitions.get(id + '@' + version);
    if (!def) throw Error('Unknown custom component: ' + id);
    return structuredClone(def);
  }
  pin(spec: Spec): Spec {
    return { ...spec, version: spec.version ?? this.latest.get(spec.id) };
  }
  private resolve(spec: Spec) {
    const entry = this.entries.get(spec.id);
    if (!entry) throw Error('Unknown component: ' + spec.id);
    const v = spec.version ?? this.latest.get(spec.id);
    const def = this.definitions.get(spec.id + '@' + v);
    if (!def && (entry.family === 'custom' || v !== 1)) throw Error('Unknown version: ' + spec.id + '@' + v);
    const defaults = def?.defaults ?? entry.defaults;
    for (const [k, val] of Object.entries(spec.args ?? {})) {
      if (!Object.hasOwn(defaults, k)) throw Error('Unknown dimension: ' + k);
      if (!Number.isFinite(val) || val <= 0) throw Error('Expected positive dimension: ' + k);
    }
    const args = { ...defaults, ...spec.args };
    return def ? { nodes: def.nodes, inputs: args, dependencies: def.dependencies } : { nodes: entry.build(args) };
  }
  compile(spec: Spec) {
    const parsed = request.parse(spec),
      unit = this.resolve(parsed);
    if (unit.inputs || unit.nodes.some((n) => n.id === '$'))
      return this.assembly({ name: parsed.id, nodes: [{ id: 'unit', use: 'unit' }] }, { unit: parsed });
    return compileProcedural({ name: parsed.id, nodes: unit.nodes });
  }
  assembly(recipe: z.infer<typeof procedural>, library: z.infer<typeof imports> = {}) {
    const components = { ...recipe.components };
    const aliases = imports.parse(library);
    const used = new Set([...Object.keys(components), ...Object.keys(aliases)]);
    let index = 0;
    const install = (alias: string, spec: Spec, depth: number) => {
      if (depth > 8 || used.size > 32) throw Error('Dependency limit exceeded');
      if (Object.hasOwn(components, alias)) throw Error('Duplicate component alias: ' + alias);
      const { nodes, inputs, dependencies } = this.resolve(spec);
      const local = new Map<string, string>();
      for (const [key, pin] of Object.entries(dependencies ?? {})) {
        let label;
        do {
          label = 'Dependency' + index++;
        } while (used.has(label));
        used.add(label);
        local.set(key, label);
        install(label, pin, depth + 1);
      }
      components[alias] = { inputs, nodes: nodes.map((n) => ('use' in n ? { ...n, use: local.get(n.use)! } : n)) };
    };
    for (const [key, spec] of Object.entries(aliases)) install(key, spec, 1);
    return compileProcedural({ ...recipe, components });
  }
}

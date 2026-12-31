import { z } from 'zod';
import { compileProcedural, procedural, type Node } from '../agent/procedural';
export const name = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,39}$/);
const params = z.record(name, z.number().finite());
export const request = z.strictObject({ id: name, args: params.optional() });
export const imports = z.record(name, request).refine((m) => Object.keys(m).length <= 32, 'At most 32 imports');
export type Spec = z.infer<typeof request>;
export interface Entry {
  id: string;
  family: string;
  description: string;
  defaults: Record<string, number>;
  build: (args: Record<string, number>) => Node[];
}
export class ComponentLibrary {
  private entries = new Map<string, Entry>();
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
    return { nodes: entry.build({ ...entry.defaults, ...spec.args }) };
  }
  compile(spec: Spec) {
    const unit = this.resolve(request.parse(spec));
    if (unit.nodes.some((n) => n.id === '$'))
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

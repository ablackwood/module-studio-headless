import { z } from 'zod';
import type { procedural } from '../agent/procedural';
import type { ComponentLibrary, imports } from '../components/registry';
import { subtreeIds } from '../model/helpers';
import type { Project } from '../model/types';
export type Plan = { recipe: z.infer<typeof procedural>; library: z.infer<typeof imports>; duration: number };
type State = { project: Project; generation: number };
function capture(project: Project, root: string) {
  return JSON.stringify(
    subtreeIds(project, root).map((id) => {
      const n = project.objectsById[id];
      return [
        n,
        n.materialId && project.materialsById[n.materialId],
        n.sourceId && project.geometrySourcesById[n.sourceId],
      ];
    }),
  );
}
export class AssemblyPlans {
  private plans = new Map<string, { generation: number; state: string; plan: Plan }>();
  constructor(private catalog: ComponentLibrary) {}
  remember(state: State, root: string, plan: Plan) {
    const library = Object.fromEntries(
      Object.entries(plan.library).map(([key, spec]) => [key, this.catalog.pin(spec)]),
    );
    this.plans.set(root, {
      generation: state.generation,
      state: capture(state.project, root),
      plan: structuredClone({ ...plan, library }),
    });
  }
  current(state:State,root:string){
    const saved = this.plans.get(root);
    if (!saved || saved.generation !== state.generation || !state.project.objectsById[root])
      throw Error('Unknown session assembly');
    if (capture(state.project, root) !== saved.state) throw Error('Assembly was edited outside the recipe');
    return structuredClone(saved.plan);
  }
  revise(state: State, root: string, replacements: Plan['library'], vars: Record<string, number>) {
    const next = this.current(state,root);
    for (const [key, spec] of Object.entries(replacements)) {
      if (!Object.hasOwn(next.library, key)) throw Error('Unknown library slot: ' + key);
      next.library[key] = this.catalog.pin(spec);
    }
    for (const [key, v] of Object.entries(vars)) {
      if (!next.recipe.vars || !Object.hasOwn(next.recipe.vars, key)) throw Error('Unknown variable: ' + key);
      next.recipe.vars[key] = v;
    }
    if (!Object.keys(replacements).length && !Object.keys(vars).length)
      throw Error('Provide a component or variable change');
    return next;
  }
}

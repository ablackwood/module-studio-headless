import type { Project } from '../model/types';

export function protectCadSnapshots(previous: Project, next: Project): void {
  for (const source of Object.values(previous.geometrySourcesById)) if (source.type === 'cad') {
    const replacement = next.geometrySourcesById[source.id];
    if (replacement && JSON.stringify(source) !== JSON.stringify(replacement)) {
      throw new Error('CAD BREP snapshots are immutable. Prepare a new CAD feature or history replay.');
    }
  }
}

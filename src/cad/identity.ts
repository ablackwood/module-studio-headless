import type { CadSource } from './types';

/** Copy-on-write placements get a fresh topology namespace, never OCCT hash IDs. */
export function remapCadTopology(source: CadSource): void {
  source.topologyId = source.id;
  const faces = new Map(source.display.faces.map(f => [f.id, `${source.id}:face:${f.id.split(':face:')[1]}`]));
  source.display.faces.forEach(f => { f.id = faces.get(f.id)!; });
  source.display.triangleFaceIds = source.display.triangleFaceIds.map(id => faces.get(id)!);
  source.faceAppearance?.forEach(a => { a.faceId = faces.get(a.faceId)!; });
  source.display.edges.forEach(e => { e.id = `${source.id}:edge:${e.id.split(':edge:')[1]}`; });
  if (source.topology) {
    source.topology.faces.forEach(f => { f.id = `${source.id}:face:${f.id.split(':face:')[1]}`; });
    source.topology.edges.forEach(e => { e.edgeId = `${source.id}:edge:${e.edgeId.split(':edge:')[1]}`; });
  }
}

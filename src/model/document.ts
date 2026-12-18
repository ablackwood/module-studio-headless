import type { Project } from './types';
import { addPreset, generatePointGrid, makeUnique } from './commands';
import { newId } from './helpers';
import { createExampleLabel } from './example-label';
export { validateProject } from './validation';
export { worldMatrix } from './transforms';

export function createProject(): Project {
  return { schemaVersion: 15, id: newId(), name: 'Untitled module', rootObjectIds: [], objectsById: {}, geometrySourcesById: {}, materialsById: {}, assetsById: {}, mechanismsById: {}, sketchesById: {} };
}

export function createExampleProject(): Project {
  const project = createProject();
  project.name = 'Example automotive control module';
  const root = addPreset(project, 'enclosure');
  project.objectsById[root].name = 'Control module — 160 × 100 × 35 mm';
  project.objectsById[root].module = { ...project.objectsById[root].module!, manufacturer: 'Example', partNumber: 'ECU-160', description: 'Visual concept; connector local +Z is outward. Dimensions are approximate.' };
  const first = addPreset(project, 'connector', root), second = addPreset(project, 'connector', root);
  makeUnique(project, project.objectsById[second].childIds[0]);
  for (const [index, id] of [first, second].entries()) {
    const object = project.objectsById[id];
    object.name = `J${index + 1} ${index === 0 ? 'blue' : 'orange'} connector`;
    object.transform.position = [index === 0 ? -0.038 : 0.038, 0, 0.03];
    object.connector!.designation = `J${index + 1}`;
    const housing = project.objectsById[object.childIds[0]];
    project.materialsById[housing.materialId!].color = index === 0 ? '#357bb8' : '#d98a32';
  }
  generatePointGrid(project, first, { rows: 2, columns: 6, spacingX: 0.005, spacingY: 0.005, startNumber: 1, ordering: 'row', positionZ: 0.0135 });
  // Keep the example's deliberate origin-only J2 while new presets have useful default points.
  project.objectsById[second].connector!.connectionPoints = [];
  project.objectsById[second].connector!.cavityCount = 0;
  delete project.objectsById[second].pointGrid;
  for (const x of [-0.085, 0.085]) for (const y of [-0.034, 0.034]) {
    const tab = addPreset(project, 'tab', root);
    project.objectsById[tab].transform.position = [x, y, -0.009];
  }
  const label = addPreset(project, 'plane', root);
  makeUnique(project, label);
  const panel = project.objectsById[label], asset = createExampleLabel();
  panel.name = 'Identification label — ECU-160';
  panel.transform.position = [0, 0.032, 0.0178];
  const source = project.geometrySourcesById[panel.sourceId!];
  if (source.type === 'primitive') source.dimensions = [0.056, 0.021, 0.0005];
  project.assetsById[asset.id] = asset;
  Object.assign(project.materialsById[panel.materialId!], { name: 'Identification label', color: '#ffffff', baseColorAssetId: asset.id, roughness: 0.8 });
  return project;
}

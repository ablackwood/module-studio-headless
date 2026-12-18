import type { Project } from '../model/types';
import { sourceDependencies } from '../model/source-usage';

export const PROJECT_LIMITS = Object.freeze({
  archiveBytes: 64 * 1024 * 1024, totalBytes: 128 * 1024 * 1024,
  entryBytes: 32 * 1024 * 1024, jsonBytes: 8 * 1024 * 1024,
  jsonValues: 500000, jsonDepth: 64, entries: 256, compressionRatio: 200, imageDimension: 8192,
});
export function assertJsonBudget(value: unknown): number {
  let count = 0;
  const visit = (item: unknown, depth: number): void => {
    if (++count > PROJECT_LIMITS.jsonValues || depth > PROJECT_LIMITS.jsonDepth) {
      throw new Error(`Project JSON exceeds structural limits (${count}/${PROJECT_LIMITS.jsonValues} values, depth ${depth}/${PROJECT_LIMITS.jsonDepth}).`);
    }
    if (item && typeof item === 'object') for (const [key, child] of Object.entries(item)) {
      if (['__proto__', 'constructor', 'prototype'].includes(key)) throw new Error(`Unsafe project key: ${key}.`);
      visit(child, depth + 1);
    }
    else if (typeof item === 'number' && !Number.isFinite(item)) throw new Error('Project contains a non-finite number.');
  };
  visit(value, 0); return count;
}
export function packageDocument(project: Project): { document: object; assets: { path: string; data: Uint8Array }[]; values: number; jsonBytes: number } {
  const geometrySourcesById: Project['geometrySourcesById'] = Object.create(null);
  const visit = (id: string): void => {
    if (Object.hasOwn(geometrySourcesById, id)) return;
    const source = Object.hasOwn(project.geometrySourcesById, id) ? project.geometrySourcesById[id] : undefined;
    if (!source) throw new Error(`Missing package geometry source ${id}.`);
    geometrySourcesById[id] = source;
    sourceDependencies(source).forEach(visit);
  };
  Object.values(project.objectsById).forEach(object => { if (object.sourceId) visit(object.sourceId); });
  const assetsById: Record<string, object> = Object.create(null), assets: { path: string; data: Uint8Array }[] = [];
  Object.values(project.assetsById).forEach((asset, i) => {
    const { data, ...metadata } = asset, path = `assets/${i}.${asset.mimeType === 'image/png' ? 'png' : 'jpg'}`;
    assetsById[asset.id] = { ...metadata, path }; assets.push({ path, data });
  });
  const document = { ...project, geometrySourcesById, assetsById }, values = assertJsonBudget(document);
  const jsonBytes = new TextEncoder().encode(JSON.stringify(document)).byteLength;
  const assetBytes = assets.reduce((n, asset) => n + asset.data.byteLength, 0);
  // ZIP STORE overhead, including the central directory, is bounded here too.
  const overhead = 22 + ['project.json', ...assets.map(a => a.path)].reduce((n, path) => n + 76 + 2 * new TextEncoder().encode(path).length, 0);
  if (jsonBytes > PROJECT_LIMITS.jsonBytes || assets.length + 1 > PROJECT_LIMITS.entries ||
      assets.some(asset => asset.data.byteLength > PROJECT_LIMITS.entryBytes) ||
      jsonBytes + assetBytes > PROJECT_LIMITS.totalBytes || jsonBytes + assetBytes + overhead > PROJECT_LIMITS.archiveBytes) {
    throw new Error(`Project exceeds native package limits (${jsonBytes} JSON bytes, ${values} values, ${assetBytes} asset bytes).`);
  }
  return { document, assets, values, jsonBytes };
}

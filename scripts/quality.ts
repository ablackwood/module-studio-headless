import { extname, isAbsolute } from 'node:path';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { audit } from '../src/qa/report';
import { repair, stl } from '../src/qa/stl';
async function read(file: string) {
  if (!isAbsolute(file) || !/\.(glb|stl)$/i.test(file)) throw Error('Expected absolute GLB or STL path');
  const info = await stat(file);
  if (!info.isFile() || info.size > 64000000) throw Error('Expected regular file under 64 MB');
  return readFile(file);
}
export async function loadRigid(file: string) {
  const data = await read(file);
  if (extname(file).toLowerCase() === '.stl') return { scene: stl(data), animations: [] };
  if (
    data.toString('ascii', 0, 4) !== 'glTF' ||
    data.readUInt32LE(8) !== data.length ||
    data.toString('ascii', 16, 20) !== 'JSON'
  )
    throw Error('Invalid GLB');
  const doc = JSON.parse(data.toString('utf8', 20, 20 + data.readUInt32LE(12)));
  if (doc.images?.length || doc.buffers?.some((b: { uri?: string }) => b.uri !== undefined))
    throw Error('Requires embedded, texture-free geometry');
  const gltf = await new GLTFLoader().setMeshoptDecoder((await import('meshoptimizer')).MeshoptDecoder).parseAsync(Uint8Array.from(data).buffer, '');
  return gltf;
}
export async function inspectFile(file: string, checks: Parameters<typeof audit>[2] = {}) {
  const { scene, animations } = await loadRigid(file);
  return audit(scene, animations, checks);
}
export async function fixFile(file: string, path: string) {
  if (!/\.stl$/i.test(file) || !isAbsolute(path) || !/\.stl$/i.test(path))
    throw Error('Expected binary STL paths');
  const { bytes, ...changes } = repair(await read(file));
  await writeFile(path, bytes, { flag: 'wx' });
  return { outputPath: path, ...changes };
}

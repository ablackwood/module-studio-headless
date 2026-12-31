import { it, expect } from 'vitest';
import { compactGlb } from '../src/io/compactGlb';
import { inspectGlb } from '../src/io/runtime';
function fixture() {
  const doc = {
    buffers: [{ byteLength: 12 }],
    bufferViews: [0, 4, 8].map((byteOffset) => ({ buffer: 0, byteOffset, byteLength: 4 })),
    accessors: [0, 1, 2].map((bufferView) => ({ bufferView, type: 'SCALAR', count: 1, componentType: 5126 })),
    images: [{ bufferView: 2 }],
    nodes: [{ mesh: 0 }, { mesh: 1 }],
    meshes: [0, 1].map((i) => ({
      primitives: [{ attributes: { POSITION: i }, indices: 2, targets: [{ POSITION: 1 }] }],
    })),
    skins: [{ inverseBindMatrices: 2 }],
    animations: [{ samplers: [{ input: 1, output: 2 }] }],
  };
  const json = new TextEncoder().encode(JSON.stringify(doc)),
    n = Math.ceil(json.length / 4) * 4;
  const data = new ArrayBuffer(40 + n),
    v = new DataView(data);
  [0x46546c67, 2, data.byteLength, n, 0x4e4f534a].forEach((x, i) => v.setUint32(4 * i, x, true));
  new Uint8Array(data, 20, n).fill(32).set(json);
  v.setUint32(20 + n, 12, true);
  v.setUint32(24 + n, 0x004e4942, true);
  // The last view collides under the rolling hash, but contains different bytes.
  new Uint8Array(data, 28 + n).set([0, 31, 0, 0, 0, 31, 0, 0, 1, 0, 0, 0]);
  return data;
}
it('deduplicates by exact bytes and repairs all core accessor and view references', () => {
  const bytes = compactGlb(fixture());
  expect(inspectGlb(bytes)).toMatchObject({
    buffers: [{ byteLength: 8 }],
    images: [{ bufferView: 1 }],
    skins: [{ inverseBindMatrices: 1 }],
    animations: [{ samplers: [{ input: 0, output: 1 }] }],
  });
  expect(new Uint8Array(bytes).slice(-8)).toEqual(new Uint8Array([0, 31, 0, 0, 1, 0, 0, 0]));
  expect(compactGlb(bytes)).toEqual(bytes);
});
it('reuses mesh definitions after remapping all primitive and morph indices', () => {
  const d = inspectGlb(compactGlb(fixture()));
  expect(d.nodes).toEqual([{ mesh: 0 }, { mesh: 0 }]);
  expect(d.meshes).toEqual([
    { primitives: [{ attributes: { POSITION: 0 }, indices: 1, targets: [{ POSITION: 0 }] }] },
  ]);
});
import { BufferGeometry, Float32BufferAttribute } from 'three';
import { indexExactVertices } from '../src/io/indexVertices';
it('welds only identical corners, including all shading, rig and morph attributes', () => {
  const g = new BufferGeometry();
  const attr = (i: number) =>
    new Float32BufferAttribute(Array.from({ length: 7 }, (_, k) => [+(k === i), 0, 0]).flat(), 3);
  g.setAttribute('position', attr(-1));
  g.setAttribute('normal', attr(1));
  g.setAttribute('uv', attr(2));
  g.setAttribute('skinWeight', attr(3));
  g.setAttribute('skinIndex', attr(4));
  g.morphAttributes.position = [attr(5)];
  g.setIndex([0, 1, 2, 3, 4, 5, 6, 1, 2]);
  g.addGroup(0, 9, 0);
  indexExactVertices(g);
  expect(Array.from(g.index!.array)).toEqual([0, 1, 2, 3, 4, 5, 0, 1, 2]);
  expect(g.morphAttributes.position[0].count).toBe(6);
  expect(g.groups[0].count).toBe(9);
});
import { StudioRuntime } from '../scripts/mcp-runtime';
import { readExportOptions, exportGlb } from '../src/io/export';
import { compileProcedural, procedural } from '../src/agent/procedural';
async function scene() {
  const rt = new StudioRuntime();
  const built = rt.createAssembly(
    compileProcedural(
      procedural.parse({
        name: 'Rollers',
        nodes: [{ id: 'wheel', shape: 'cylinder', size: [1, 2, 1], grid: { count: 2, step: [2, 0, 0] } }],
      }),
    ),
    4,
    0,
  );
  if (!built.ok) throw Error(built.error);
  return { project: rt.agentSnapshot().project, root: built.result.rootId };
}
it('samples round primitives without changing native geometry or suppressing CAD blends', async () => {
  const { project, root } = await scene(),
    before = JSON.stringify(project);
  const costs = [];
  for (const profile of ['preview', 'mobile', 'game', 'high', 'manufacturing'] as const) {
    const options = readExportOptions({ profile });
    expect(options.geometrySimplification).toBe('none');
    costs.push((await exportGlb(project, root, options)).report.triangles);
  }
  // Two cylinders, each with 2n side triangles and two (n - 2) polygon caps.
  expect(costs).toEqual([8, 12, 24, 48, 64].map((n) => 2 * (2 * n + 2 * (n - 2))));
  expect(JSON.stringify(project)).toBe(before);
  expect(() => readExportOptions({ profile: 'constructor' })).toThrow();
});
import { validateBytes } from 'gltf-validator';
import { exportRuntimeRig } from '../src/io/mechanismExport';
import { decodeMechanismSidecar, verifyMechanismAsset } from '../src/io/mechanism';
it('compresses only when smaller and validates compressed rig bindings and animation', async () => {
  const rt = new StudioRuntime();
  const built = rt.createAssembly({ kind: 'hydraulic-lift', armLength: 1, liftDegrees: 60 }, 4, 0);
  if (!built.ok) throw Error(built.error);
  const project = rt.agentSnapshot().project;
  const plain = await exportGlb(project, built.result.rootId);
  const pair = await exportRuntimeRig(project, built.result.rootId, { compression: 'meshopt' });
  expect(pair.glbBytes.byteLength).toBeLessThan(plain.bytes.byteLength);
  expect(pair.report.efficiency?.compression).toBe('meshopt');
  expect(pair.report.efficiency?.animationBytes).toBeGreaterThan(0);
  expect(pair.report.efficiency?.estimatedGeometryGpuBytes).toBe(plain.report.efficiency?.geometryBytes);
  expect(pair.report.triangles).toBe(plain.report.triangles);
  const { issues } = await validateBytes(new Uint8Array(pair.glbBytes), { maxIssues: 100 });
  expect([issues.numErrors, issues.numWarnings]).toEqual([0, 0]);
  await verifyMechanismAsset(pair.glbBytes, decodeMechanismSidecar(pair.sidecarBytes));
  expect(() => readExportOptions({ compression: 'bad' })).toThrow();
});

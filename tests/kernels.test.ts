import { describe, expect, it } from 'vitest';
import { AgentSession } from '../src/agent/api';
import { bracketFeature, bracketInput } from '../src/agent/mechanicalRecipes';
import { createProject } from '../src/model/document';
import { EditorStore } from '../src/model/store';
import { registerHeadlessNodeKernels } from '../scripts/headless-kernels';

describe('Node kernels', () => {
  it('subtracts two circular bores from the volume of the native L profile', async () => {
    registerHeadlessNodeKernels();
    const api = new AgentSession(new EditorStore(createProject()));
    const dimensions = { width: 0.12, height: 0.08, armWidth: 0.03, thickness: 0.006, holeDiameter: 0.01 };
    expect(bracketInput.safeParse({ ...dimensions, holeDiameter: 0.03 }).success).toBe(false);
    const result = await api.applyCadFeature(bracketFeature(dimensions), 0);
    if (!result.ok) throw new Error(result.error);
    const area = 0.03 * (0.12 + 0.08 - 0.03) - 2 * Math.PI * 0.005 ** 2;
    expect(result.result.volume).toBeCloseTo(area * 0.006, 11);
  }, 60_000);

  it('runs real OCCT CAD, planegcs constraints, measurement, and GLB export headlessly in Node without browser Workers', async () => {
    registerHeadlessNodeKernels();
    const store = new EditorStore(createProject());
    const api = new AgentSession(store);

    // 1. Native OCCT B-rep box creation in Node without Worker
    const boxRes = await api.applyCadFeature({ kind: 'box', dimensions: [0.04, 0.03, 0.02] }, 0, undefined, 'Headless CAD Box');
    if (!boxRes.ok) throw new Error(boxRes.error);

    // 2. Native OCCT body measurement in Node
    const measured = await api.measureBody({ objectId: boxRes.result.objectId });
    if (!measured.ok) throw new Error(measured.error);
    expect((measured.result as { volume: number }).volume).toBeCloseTo(0.04 * 0.03 * 0.02, 10);

    // 3. planegcs sketch constraint solve in Node
    const solved = await api.solveSketch({
      sketch: {
        version: 1,
        plane: { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0] },
        start: [0, 0],
        closed: false,
        segments: [{ id: 'seg1', kind: 'line', end: [0.01, 0.003] }],
        constraints: [{ id: 'c1', kind: 'horizontal', entityId: 'seg1' }],
      },
    });
    if (!solved.ok) throw new Error(solved.error);

    // 4. Binary GLB export + reload verification in Node
    const glb = await api.exportGlb(boxRes.result.exportRootId!);
    if (!glb.ok) throw new Error(glb.error);
    expect(glb.result.report.validation.reloaded).toBe(true);
    expect(glb.result.bytes.byteLength).toBeGreaterThan(100);
  }, 60_000);
});

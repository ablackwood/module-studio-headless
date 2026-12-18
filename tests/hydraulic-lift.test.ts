import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AnimationMixer, LoopOnce, Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { expect, it } from 'vitest';
import { StudioRuntime } from '../scripts/mcp-runtime';
import { decodeMechanismSidecar, verifyMechanismAsset } from '../src/io/mechanism';
import { disposeObjectResources } from '../src/io/export';
import { compileMechanism } from '../src/mechanism/validate';
import { solveMechanism } from '../src/mechanism/solve';

function lift() {
  const runtime = new StudioRuntime();
  const created = runtime.createAssembly({ kind: 'hydraulic-lift', armLength: 1, liftDegrees: 60 }, 4, 0);
  if (!created.ok) throw new Error(created.error);
  const { mechanismId, rootId, jointId, sliderJointId } = created.result;
  if (!mechanismId || !jointId || !sliderJointId) throw new Error('Missing linkage bindings.');
  return { runtime, mechanismId, rootId, jointId, sliderJointId };
}

it('solves the cylinder from the arm, protects its joints and rejects invalid control inputs', async () => {
  const { runtime, mechanismId: id, jointId, sliderJointId } = lift();
  const rest = await runtime.getSessionStatus();
  expect(runtime.createAssembly({ kind: 'hydraulic-lift', armLength: 1, liftDegrees: 60 }, 4, 0))
    .toMatchObject({ ok: false });
  expect(await runtime.getSessionStatus()).toEqual(rest);
  const preview = (value: number) => runtime.preview({ size: 128, mechanismPose: { id, controls: { lift: value } } });
  const lowered = await preview(0);
  const raised = await preview(1);
  expect(raised.png.equals(lowered.png)).toBe(false);
  await expect(preview(1.1)).rejects.toThrow('CONTROL_LIMIT');
  await expect(runtime.preview({
    mechanismPose: { id, controls: { lift: 0 } }, jointAnimation: { name: 'Lift cycle', time: 1 },
  })).rejects.toThrow('not both');
  const pose = await runtime.request('previewMechanismPose', { id, controls: { lift: 0.5 } });
  const length = Math.hypot(0.62 * Math.cos(Math.PI / 6) - 0.1, 0.6 + 0.62 * Math.sin(Math.PI / 6));
  expect(pose).toMatchObject({ ok: true, result: {
    jointValues: { [jointId]: expect.closeTo(Math.PI / 6, 9), [sliderJointId]: expect.closeTo(length - 0.77, 9) },
    residuals: { cylinder: expect.closeTo(0, 9) },
  } });
  const write = await runtime.request('runOperation', {
    operation: 'setJointPose', args: { id: sliderJointId, value: 0 }, expectedRevision: rest.revision,
  });
  expect(write).toMatchObject({ ok: false, error: expect.stringContaining('solver-owned') });
  expect(await runtime.getSessionStatus()).toEqual(rest);
  expect((await runtime.preview({ size: 128 })).png.equals(lowered.png)).toBe(true);
  const committed = await runtime.request('runOperation', {
    operation: 'setMechanismDefaults', args: { id, controls: { lift: 1 } }, expectedRevision: rest.revision,
  });
  expect(committed).toMatchObject({ ok: true, revision: rest.revision + 1 });
  expect((await runtime.preview({ size: 128 })).png.equals(raised.png)).toBe(true);
});

it('batches rigid parts without losing the lift cycle and preserves the last good file on rejection', async () => {
  const { runtime, rootId } = lift();
  const folder = await mkdtemp(join(tmpdir(), 'studio-quality-'));
  try {
    const path = join(folder, 'lift.glb');
    const rest = await runtime.getSessionStatus();
    const result = await runtime.modelQuality(rootId, { maxDrawCalls: 8 }, path);
    expect(result.passed).toBe(true);
    const [before, after] = result.attempts;
    expect(before.metrics.drawCalls).toBeGreaterThan(8);
    expect(after.metrics.drawCalls).toBeLessThanOrEqual(8);
    expect(after.metrics.triangles).toBe(before.metrics.triangles);
    const bytes = await readFile(path);
    const glb = await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '');
    try {
      expect(glb.animations[0].name).toBe('Lift cycle');
      expect(glb.animations[0].tracks).toHaveLength(3);
    } finally {
      disposeObjectResources(glb.scene);
    }
    const rejected = await runtime.modelQuality(rootId, { maxDrawCalls: 8, maxWarnings: 0 }, path);
    expect(rejected.passed).toBe(false);
    expect(rejected.attempts[1].failures).toContainEqual(expect.objectContaining({ metric: 'warnings' }));
    expect((await readFile(path)).equals(bytes)).toBe(true);
    expect(await runtime.getSessionStatus()).toEqual(rest);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}, 60_000);

it('reopens the rig, verifies sidecar identity and measures pin alignment between GLB keys', async () => {
  const { runtime, mechanismId, rootId, sliderJointId } = lift();
  const folder = await mkdtemp(join(tmpdir(), 'studio-lift-'));
  try {
    const filePath = join(folder, 'lift.moduleproj');
    await runtime.saveProjectFile({ filePath });
    const reopened = new StudioRuntime();
    await reopened.openProjectFile({ filePath });
    const envelope = await reopened.request('validateMechanismEnvelope', {
      id: mechanismId, controlId: 'lift', min: 0, max: 1, samples: 101,
    });
    expect(envelope).toMatchObject({ ok: true, result: { valid: true, maximumResidual: expect.closeTo(0, 9) } });
    const exported = await reopened.exportGlbFile({ rootId, outputPath: join(folder, 'lift.glb'), runtimeRig: true });
    if (!exported.sidecarPath) throw new Error('Missing mechanism sidecar.');
    const bytes = Uint8Array.from(await readFile(exported.outputPath)).buffer;
    const sidecar = decodeMechanismSidecar(await readFile(exported.sidecarPath));
    await verifyMechanismAsset(bytes, sidecar);
    expect(sidecar.mechanisms[0].id).toBe(mechanismId);
    expect(sidecar.requiredFeatures).toContain('planarCylinder');
    const compiled = compileMechanism(sidecar.mechanisms[0], sidecar.rig);
    if (!compiled.ok) throw new Error(JSON.stringify(compiled.diagnostics));
    for (const lift of [0, 0.25, 0.5, 0.75, 1]) {
      const angle = lift * Math.PI / 3;
      const span = Math.hypot(0.62 * Math.cos(angle) - 0.1, 0.6 + 0.62 * Math.sin(angle));
      expect(solveMechanism(compiled.mechanism, { lift })).toMatchObject({
        ok: true, jointValues: { [sliderJointId]: expect.closeTo(span - 0.77, 9) },
        residuals: { cylinder: expect.closeTo(0, 9) },
      });
    }
    const { scene, animations } = await new GLTFLoader().parseAsync(bytes, '');
    try {
      expect(animations.map(clip => clip.name)).toEqual(['Lift cycle']);
      expect(animations[0].tracks).toHaveLength(3);
      const mixer = new AnimationMixer(scene);
      const action = mixer.clipAction(animations[0]).setLoop(LoopOnce, 1);
      action.clampWhenFinished = true;
      action.play();
      const position = (name: string) => {
        const node = scene.getObjectByName(name);
        if (!node) throw new Error(`Missing ${name} in GLB.`);
        return node.getWorldPosition(new Vector3());
      };
      let maxError = 0, minLength = Infinity, maxLength = 0;
      for (let i = 0; i <= 1000; i++) {
        mixer.setTime(4 * i / 1000);
        const tip = position('Rod_eye'), base = position('Base_eye');
        const target = position('Arm_pin'), fixed = position('Base_pin');
        // Both pin axes run along Z. Measure perpendicular distance to each axis.
        maxError = Math.max(maxError, Math.hypot(tip.x - target.x, tip.y - target.y),
          Math.hypot(base.x - fixed.x, base.y - fixed.y));
        const length = tip.distanceTo(base);
        minLength = Math.min(minLength, length);
        maxLength = Math.max(maxLength, length);
      }
      expect(maxError).toBeLessThan(0.0001);
      expect(maxLength - minLength).toBeCloseTo(0.36219, 5);
    } finally {
      disposeObjectResources(scene);
    }
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}, 60_000);

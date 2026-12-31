import { it, expect } from 'vitest';
import { compileProcedural } from '../src/agent/procedural';
const part = (parent: string) => ({ id: parent + 'Mesh', parent, size: [0.1, 0.1, 0.1] });
const rig = (nodes: unknown[], control: unknown = {}) =>
  compileProcedural({ name: 'machine', nodes, ...(control as object) });
it('expands concise joints to native keyframes and validates travel', () => {
  const j = rig([{ id: 'spin', axis: 'z', keys: 90 }, part('spin')]).joints[0];
  expect(j.axis).toEqual([0, 0, 1]);
  expect(j.keys.map((k) => k.value)).toEqual([0, 90, 0]);
  expect(() => rig([{ id: 'lift', axis: 'y', motion: 'translate', keys: 101 }, part('lift')])).toThrow();
});
it('computes an attachment pivot in the parent frame', () => {
  const model = rig(
    [
      { id: 'carrier', group: true, at: [1, 2, 0] },
      { id: 'shaft', size: [1, 1, 2], at: [2, 0, 0] },
      { id: 'hinge', parent: 'carrier', axis: 'y', keys: 75 },
      part('hinge'),
    ],
    { layout: { pins: { 'shaft.eye': [0.4, 0, 0] } }, rig: { pivots: { hinge: 'shaft.eye' } } },
  );
  expect(model.joints[0].pivot).toEqual([1.4, -2, 0]);
});
const joint = (id: string, keys: unknown = 'auto', extra = {}) => [{ id, axis: 'z', keys, ...extra }, part(id)];
it('propagates timed motion through out-of-order links and rejects loops', () => {
  const nodes = [...joint('a', [0, 20, 0], { times: [0, 0.2, 1] }), ...joint('b'), ...joint('c')];
  const model = rig(nodes, { rig: { links: { c: { from: 'b', ratio: -2 }, b: { from: 'a', ratio: 0.5 } } } });
  expect(model.joints[2].keys[1]).toEqual({ at: 0.2, value: -20 });
  expect(() =>
    rig(nodes, { rig: { links: { c: { from: 'b', ratio: -2 }, b: { from: 'c', ratio: 2 } } } }),
  ).toThrow(/cycle/);
  expect(() => rig(nodes, { rig: {} })).toThrow(/No driver/);
});
it('reaches a planar target and refuses impossible reaches', () => {
  const nodes = [...joint('arm'), ...joint('fore', 'auto', { parent: 'arm', at: [1, 0, 0] })];
  const solve = (x: number) =>
    rig(nodes, { rig: { ik: [{ shoulder: 'arm', elbow: 'fore', tip: [1, 0], targets: [[x, 1]], branch: -1 }] } });
  expect(solve(1).joints.map((j) => Math.round(j.keys[1].value))).toEqual([90, -90]);
  expect(() => solve(3)).toThrow(/Unreachable/);
});
it('solves a swivel and piston and detects overtravel', () => {
  const solve = (stroke: number) =>
    rig(
      [
        ...joint('boom', 30),
        ...joint('base', 'auto', { at: [0, -1, 0] }),
        ...joint('rod', 'auto', { parent: 'base', axis: [Math.SQRT1_2, Math.SQRT1_2, 0], motion: 'translate' }),
      ],
      { rig: { rams: [{ base: 'base', slide: 'rod', target: 'boom', pin: [1, 0, 0], stroke }] } },
    );
  expect(solve(1).joints[2].keys[12].value).toBeCloseTo(Math.sqrt(3) - Math.sqrt(2), 5);
  expect(() => solve(0.1)).toThrow(/stroke/);
});
it('converts shaft rotation by tooth count or pulley diameter', () => {
  for (const kind of ['gear', 'pulley', 'belt', 'chain']) {
    const m = rig([...joint('a', 60), ...joint('b')], {
      rig: { drives: { b: { kind, from: 'a', driver: 10, driven: 20, crossed: kind === 'belt' } } },
    });
    expect(m.joints[1].keys[1].value).toBe(['belt', 'gear'].includes(kind) ? -30 : 30);
  }
});
it('rolls wheels, steers tighter inside and counter-rotates tracks', () => {
  const run = (v: object) =>
    rig([...joint('l'), ...joint('r')], { rig: { vehicles: [v] } }).joints.map((j) => Math.round(j.keys[1].value));
  const pair = { left: 'l', right: 'r', gauge: 2 };
  expect(run({ kind: 'wheels', joints: ['l', 'r'], radius: 1, distance: [0, Math.PI] })).toEqual([180, 180]);
  expect(run({ ...pair, kind: 'tracks', radius: 1, distance: [0, 0], yaw: [0, 45] })).toEqual([-45, 45]);
  expect(run({ ...pair, kind: 'steering', wheelbase: 2, angle: [0, 45] })).toEqual([63, 34]);
});
it('schedules delayed repeated cycles with a dwell', () => {
  const m = rig(joint('a'), { rig: { cycles: { a: { to: 45, delay: 0.2, hold: 0.5, repeat: 2 } } } });
  expect(m.joints[0].keys.map((k) => k.value)).toEqual([0, 0, 45, 45, 0, 45, 45, 0]);
});
import { inspectMotion } from '../src/rig/inspect';
it('includes off-grid peaks in sampled bounds and detects intermediate collisions', () => {
  const m = rig([
    ...joint('rod', [0, 2, 0], { motion: 'translate', times: [0, 0.3, 1] }),
    { id: 'stop', size: [0.1, 0.1, 0.1], at: [0, 0, 2] },
  ]);
  const r = inspectMotion(m, { samples: 35 });
  expect(r.samples).toBe(36);
  expect(r.interferences).toBeGreaterThanOrEqual(1);
  expect(r.max[2]).toBeCloseTo(2.05);
  expect(inspectMotion(m, { exclude: [['stop', 'rodMesh']] }).total).toBe(0);
});
import { RigController } from '../src/rig/runtime';
import { StudioRuntime } from '../scripts/mcp-runtime';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createStudioMcpServer } from '../scripts/studio-mcp';
it('targets a bucket and resets manual controls without scene edits', () => {
  const m = rig([
    ...joint('slew', 45, { axis: 'y' }),
    ...joint('boom', 10, { parent: 'slew' }),
    ...joint('stick', 20, { parent: 'boom', at: [1, 0, 0] }),
    ...joint('curl', -90, { parent: 'stick' }),
  ]);
  const c = new RigController(m, {}, { shoulder: 'boom', elbow: 'stick', slew: 'slew', tip: [1, 0], branch: -1 });
  const v = c.setBucketTarget(0, 1, -1).setBucketCurl(0.8).sample(0);
  expect(v).toMatchObject({ slew: 90, curl: -72 });
  expect(v.boom).toBeCloseTo(90);
  expect(v.stick).toBeCloseTo(-90);
  expect(c.setSlewAngle(45).sample(0).slew).toBe(45);
  expect(c.reset().sample(0).curl).toBe(0);
});
it('recomputes hydraulic constraints after a live override', () => {
  const spec = {
    rams: [{ base: 'base', slide: 'rod', target: 'boom', pin: [1, 0, 0] as [number, number, number], stroke: 1 }],
  };
  const m = rig(
    [
      ...joint('boom', 30),
      ...joint('base', 'auto', { at: [0, -1, 0] }),
      ...joint('rod', 'auto', { parent: 'base', axis: [Math.SQRT1_2, Math.SQRT1_2, 0], motion: 'translate' }),
    ],
    { rig: spec },
  );
  const c = new RigController(m, spec);
  expect(c.setJoint('boom', 30).sample(0).rod).toBeCloseTo(Math.sqrt(3) - Math.sqrt(2), 5);
  expect(() => c.setJoint('rod', 0.1)).toThrow(/Dependent/);
});
it('samples linked motion and inspects bounds via the compact agent gateway', async () => {
  const runtime = new StudioRuntime(),
    server = createStudioMcpServer(runtime, undefined, 'agent'),
    client = new Client({ name: 'rig', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  await client.connect(b);
  try {
    const recipe = {
      name: 'test',
      nodes: [...joint('a', 30), ...joint('b')],
      rig: { links: { b: { from: 'a', ratio: -2 } } },
    };
    const call = async (tool: string, args = {}) => {
      const reply = await client.callTool({ name: 'studio_call', arguments: { tool, args: { recipe, ...args } } });
      return JSON.parse((reply.content as { text: string }[])[0].text);
    };
    expect(await call('sample_rig', { time: 0, values: { a: 20 } })).toMatchObject({ a: 20, b: -40 });
    expect(await call('inspect_rig_motion')).toMatchObject({ samples: 17 });
    expect(runtime.agentSnapshot().revision).toBe(0);
  } finally {
    await client.close();
  }
});

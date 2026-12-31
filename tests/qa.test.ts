import { it, expect } from 'vitest';
import { BoxGeometry, Group, Mesh, PlaneGeometry, AnimationClip, VectorKeyframeTrack } from 'three';
import { bodies, topology } from '../src/qa/geometry';
function box(name: string, x = 0) {
  const m = new Mesh(new BoxGeometry());
  m.name = name;
  m.position.x = x;
  return m;
}
it('welds seams and rejects open or malformed solids', () => {
  expect(topology(bodies(box('cube'))[0], true)).toMatchObject({ shells: 1, issues: [] });
  expect(topology(bodies(new Mesh(new PlaneGeometry()))[0], true).issues[0].code).toBe('boundary');
  const m = box('bad');
  m.geometry.index!.setX(0, 99);
  expect(() => topology(bodies(m)[0])).toThrow(/index/);
  m.geometry.attributes.position.setX(0, NaN);
  expect(() => bodies(m)).toThrow(/Nonfinite/);
});
import { dimensions } from '../src/qa/spatial';
it('checks world extents at assembly and part scope', () => {
  const root = new Group().add(box('a'), box('b', 2));
  root.scale.x = 2;
  expect(
    dimensions(bodies(root), [
      { size: [6, 1, 1], tolerance: 0 },
      { part: 'a', size: [1, 1, 1], tolerance: 0.1 },
    ]),
  ).toEqual([{ code: 'size.x', actual: 2, subject: 'a', level: 'error' }]);
});
import { disconnected } from '../src/qa/spatial';
it('follows transitive contacts and flags isolated or airborne groups', () => {
  const root = new Group().add(box('a'), box('b', 2), box('bridge', 1), box('loose', 5));
  expect(disconnected(bodies(root), { gap: 0, groundY: -1 }).map((i) => i.code)).toEqual([
    'disconnected',
    'floating',
  ]);
  expect(disconnected(bodies(root), { gap: 0, ignore: ['loose'] })).toHaveLength(0);
});
import { conflicts } from '../src/qa/spatial';
it('separates face contacts from possible overlaps and respects exclusions', () => {
  const p = bodies(new Group().add(box('a'), box('b', 1), box('c', 1.5)));
  expect(conflicts(p, { clearance: 0 }).map((i) => i.subject)).toEqual(['b/c']);
  expect(conflicts(p, { clearance: 0.1, exclude: [['c', 'b']] })[0].code).toBe('possibleClearance');
});
import { align } from '../src/qa/spatial';
it('checks mirrored extents and face alignment', () => {
  const p = bodies(new Group().add(box('a', -2), box('b', 2)));
  const base = { pair: ['a', 'b'] as [string, string], tolerance: 0.001, plane: 0 };
  expect(
    align(p, [
      { ...base, axis: 'x', feature: 'mirror' },
      { ...base, axis: 'y', feature: 'min' },
    ]),
  ).toHaveLength(0);
  expect(align(p, [{ ...base, axis: 'x', feature: 'mirror', plane: 1 }])[0].actual).toBe(2);
});
import { sweep } from '../src/qa/motion';
it('samples off-grid peaks, flags envelope exits and preserves rest pose', () => {
  const root = new Group().add(box('arm'), box('stop', 2));
  const clip = new AnimationClip('lift', 1, [
    new VectorKeyframeTrack('arm.position', [0, 0.2, 1], [0, 0, 0, 2, 1, 0, 0, 0, 0]),
  ]);
  const result = sweep(root, [clip], { samples: 2, envelope: { min: [-1, -1, -1], max: [3, 1, 1] } });
  expect(result.samples).toBe(3);
  expect(result.issues[0].code).toBe('outside');
  expect(root.children[0].position.x).toBe(0);
});
import { manufacture } from '../src/qa/print';
it('screens printer limits, shell count and sampled wall thickness', () => {
  const m = box('plate');
  m.scale.y = 0.002;
  const r = manufacture(bodies(m), 2, { build: [0.5, 0.1, 1], minWall: 0.003, singleShell: true });
  expect(r.map((f) => f.code)).toEqual(['shells', 'build.x', 'thinWall']);
  expect(r[2].actual).toBeCloseTo(0.002);
});
import { STLExporter } from 'three/addons/exporters/STLExporter.js';
import { repair } from '../src/qa/stl';
it('repairs a copy, drops exact repeats and refuses holes', () => {
  const data = Buffer.from(new STLExporter().parse(box('cube'), { binary: true }).buffer);
  const dirty = Buffer.concat([data, data.subarray(84, 134)]);
  dirty.writeUInt32LE(13, 80);
  dirty.fill(0, 84, 96);
  const result = repair(dirty);
  expect(result).toMatchObject({ removed: 1, normals: 1 });
  expect(result.bytes.length).toBe(data.length);
  expect(dirty.readUInt32LE(80)).toBe(13);
  const broken = data.subarray(0, data.length - 50);
  broken.writeUInt32LE(11, 80);
  expect(() => repair(broken)).toThrow(/manual/);
});
import { audit } from '../src/qa/report';
import { mkdtemp, writeFile, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { StudioRuntime } from '../scripts/mcp-runtime';
import { createStudioMcpServer } from '../scripts/studio-mcp';
it('caps detail while retaining hard errors before reviews', () => {
  const root = new Group().add(box('a'), box('b', 0.2));
  expect(
    audit(root, [], { limit: 1, collision: {}, dimensions: [{ size: [5, 1, 1], tolerance: 0 }] }),
  ).toMatchObject({ status: 'fail', errors: 1, reviews: 1, omitted: 1, issues: [{ code: 'size.x' }] });
  expect(audit(root, [], { limit: 0, collision: {} })).toMatchObject({ status: 'review', issues: [], omitted: 1 });
});
it('checks STL in meters through the compact gateway and refuses overwrite', async () => {
  const runtime = new StudioRuntime(),
    server = createStudioMcpServer(runtime, undefined, 'agent'),
    client = new Client({ name: 'qa', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  await client.connect(b);
  const dir = await mkdtemp(join(tmpdir(), 'qa-')),
    filePath = join(dir, 'part.stl'),
    outputPath = join(dir, 'fixed.stl');
  try {
    const data = Buffer.from(new STLExporter().parse(box('cube'), { binary: true }).buffer);
    await writeFile(filePath, data);
    const call = async (tool: string, args: object) => {
      const reply = await client.callTool({
        name: 'studio_call',
        arguments: { tool, args: { filePath, ...args } },
      });
      return JSON.parse((reply.content as { text: string }[])[0].text);
    };
    expect(await call('inspect_model_file', { checks: { printing: {} } })).toMatchObject({
      ok: true,
      result: { status: 'pass', size: [0.001, 0.001, 0.001] },
    });
    expect(await call('repair_stl_copy', { outputPath })).toMatchObject({ ok: true });
    expect(await call('repair_stl_copy', { outputPath })).toMatchObject({ ok: false });
    expect(await readFile(filePath)).toEqual(data);
    expect(runtime.agentSnapshot().revision).toBe(0);
  } finally {
    await client.close();
    await rm(dir, { recursive: true, force: true });
  }
});

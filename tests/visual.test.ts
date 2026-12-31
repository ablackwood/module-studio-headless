import { it, expect } from 'vitest';
import { BoxGeometry, Group, Mesh, MeshStandardMaterial, Vector3 } from 'three';
import { PNG } from 'pngjs';
import { angle, picture } from '../src/visual/view';
function box(name = 'base', x = 0) {
  const m = new Mesh(new BoxGeometry(2, 1, 0.6), new MeshStandardMaterial({ color: 0x2288ee }));
  m.name = name;
  m.position.x = x;
  return m;
}
it('renders every standardized angle including underside', () => {
  for (const view of angle.options) expect(PNG.sync.read(picture(box(), view, 96)).width).toBe(96);
});
import { automatic } from '../src/visual/view';
it('prioritizes broad faces and fits translated models', () => {
  const m = box();
  m.scale.y = 0.1;
  expect(automatic(m)[1]).toBe('top');
  const original = picture(m, 'iso', 128);
  m.position.x = 32;
  expect(picture(m, 'iso', 128)).toEqual(original);
});
import { sheet } from '../src/visual/view';
it('assembles arbitrary inspection views in row order', () => {
  const img = PNG.sync.read(sheet(box(), ['iso', 'front', 'back'], 96));
  expect([img.width, img.height]).toEqual([192, 192]);
  expect(img.data.at(-1)).toBe(0);
});
import { isolate } from '../src/visual/parts';
import { Box3 } from 'three';
it('isolates nested parts in world coordinates without changing source', () => {
  const root = new Group().add(box('left'), box('right', 3));
  root.position.x = 2;
  const solo = isolate(root, ['right']);
  expect(solo.children.length).toBe(1);
  expect(new Box3().setFromObject(solo).min.x).toBe(4);
  expect(root.children[1].position.x).toBe(3);
  expect(() => isolate(root, ['bad'])).toThrow(/selection/);
});
import { explode } from '../src/visual/parts';
it('explodes display copies radially and keeps original transforms', () => {
  const root = new Group().add(box('left', -2), box('right', 2));
  const shown = explode(isolate(root), 1);
  expect(shown.children[0].position.x).toBeLessThan(0);
  expect(shown.children[1].position.x).toBeGreaterThan(0);
  expect(root.children[1].position.x).toBe(2);
});
import { cut } from '../src/visual/cut';
it('clips transformed triangles and extracts the section contour', () => {
  const scene = isolate(box('cube', 2));
  const half = cut(scene, { axis: 'x', at: 2, side: 'negative' });
  expect(new Box3().setFromObject(half.children[0]).max.x).toBeCloseTo(2);
  const profile = cut(scene, { axis: 'x', at: 2, side: 'outline' });
  expect(profile.children.length).toBe(1);
  expect(picture(profile, 'right', 128).length).toBeGreaterThan(100);
  expect(() => cut(scene, { axis: 'x', at: 8, side: 'positive' })).toThrow(/cross/);
});
import { compare } from '../src/visual/view';
it('uses a common camera so resizing or translating cannot disappear', () => {
  expect(compare(box(), box(), 'front', 96).changed).toBe(0);
  expect(compare(box(), box('moved', 1), 'front', 96).changed).toBeGreaterThan(100);
});
import { highlight } from '../src/visual/parts';
import { audit } from '../src/qa/report';
it('highlights both sides of a QA overlap while retaining source colors', () => {
  const root = new Group().add(box('a'), box('b', 1), box('c', 5));
  const scene = isolate(root);
  expect(highlight(scene, audit(root, [], { collision: {} }).issues)).toEqual(['a', 'b']);
  expect((root.children[0] as Mesh<BoxGeometry, MeshStandardMaterial>).material.color.getHex()).toBe(0x2288ee);
});
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { STLExporter } from 'three/addons/exporters/STLExporter.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { StudioRuntime } from '../scripts/mcp-runtime';
import { createStudioMcpServer } from '../scripts/studio-mcp';
import { mobile } from '../scripts/inspection';
it('escapes imported part names in standalone pages', () => {
  const page = mobile(isolate(box('</script><script>alert(1)</script>')), Buffer.from('abc'), 'iso');
  expect(page).not.toContain('<script>alert(1)');
  expect(page).toContain('\\u003c/script>');
});
it('renders an offline inspection page through the compact gateway without overwrite', async () => {
  const runtime = new StudioRuntime(),
    server = createStudioMcpServer(runtime, undefined, 'agent'),
    client = new Client({ name: 'vis', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  await client.connect(b);
  const dir = await mkdtemp(join(tmpdir(), 'vis-')),
    filePath = join(dir, 'part.stl'),
    outputPath = join(dir, 'inspect.html');
  try {
    await writeFile(filePath, Buffer.from(new STLExporter().parse(box(), { binary: true }).buffer));
    const call = async () => {
      const reply = await client.callTool({
        name: 'studio_call',
        arguments: {
          tool: 'render_inspection',
          args: { filePath, outputPath, size: 128, checks: { dimensions: [{ size: [1, 1, 1], tolerance: 0 }] } },
        },
      });
      return JSON.parse((reply.content as { text: string }[])[0].text);
    };
    expect(await call()).toMatchObject({ ok: true, result: { highlighted: ['solid'], status: 'fail' } });
    expect(await readFile(outputPath, 'utf8')).toContain('data:image/png;base64,');
    expect(await call()).toMatchObject({ ok: false });
    expect(runtime.agentSnapshot().revision).toBe(0);
  } finally {
    await client.close();
    await rm(dir, { recursive: true, force: true });
  }
});

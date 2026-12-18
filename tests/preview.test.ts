import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { PNG } from 'pngjs';
import { BoxGeometry, CylinderGeometry, Group, Mesh, MeshStandardMaterial } from 'three';
import { expect, it } from 'vitest';
import { createStudioMcpServer } from '../scripts/studio-mcp';
import { StudioRuntime } from '../scripts/mcp-runtime';
import { renderPreview } from '../src/io/preview';
import { disposeObjectResources } from '../src/io/export';
import bushing from '../examples/bushing.json';

function pixel(image: PNG, x: number, y: number) {
  const i = (y * image.width + x) * 4;
  return [...image.data.subarray(i, i + 3)];
}

it('interpolates lighting across curved sides while preserving planar caps and explicit flat shading', () => {
  const mesh = new Mesh(new CylinderGeometry(1, 1, 2, 12), new MeshStandardMaterial({ color: '#808080' }));
  const tones = (view: 'front' | 'top', shading: 'smooth' | 'flat') => {
    const png = PNG.sync.read(renderPreview(mesh, view, 128, false, { shading, shadows: false }));
    return new Set(Array.from({ length: 96 }, (_, i) => pixel(png, i + 16, 64)[0])).size;
  };
  try {
    expect(tones('front', 'smooth')).toBeGreaterThan(35);
    expect(tones('top', 'smooth')).toBe(1);
    const flat = tones('front', 'flat');
    expect(flat).toBeLessThan(15);
    mesh.material.flatShading = true;
    expect(tones('front', 'smooth')).toBe(flat);
  } finally {
    disposeObjectResources(mesh);
  }
});

it('casts a filtered shadow onto another surface and keeps the transparent silhouette intact', () => {
  const scene = new Group();
  const receiver = new Mesh(new BoxGeometry(4, 4, 0.1), new MeshStandardMaterial({ color: '#aaaaaa' }));
  const blocker = new Mesh(new BoxGeometry(0.6, 0.6, 0.1), new MeshStandardMaterial());
  blocker.position.z = 0.8;
  scene.add(receiver, blocker);
  try {
    const lit = PNG.sync.read(renderPreview(scene, 'front', 256, true, { shadows: false }));
    const shaded = PNG.sync.read(renderPreview(scene, 'front', 256, true));
    expect(pixel(shaded, 162, 189)[0]).toBeLessThan(pixel(lit, 162, 189)[0] - 20);
    expect(pixel(shaded, 80, 80)).toEqual(pixel(lit, 80, 80));
    const edge = Array.from({ length: 30 }, (_, i) => pixel(shaded, 130 + i, 189)[0]);
    expect(new Set(edge).size).toBeGreaterThan(3);
    const alpha = (shadows: boolean) => PNG.sync.read(renderPreview(scene, 'iso', 128, true, { shadows }))
      .data.filter((_, i) => i % 4 === 3);
    expect(alpha(true)).toEqual(alpha(false));
  } finally {
    disposeObjectResources(scene);
  }
});

it('adds a soft floor shadow only to the opaque isometric backdrop', () => {
  const mesh = new Mesh(new BoxGeometry(), new MeshStandardMaterial());
  try {
    const mask = PNG.sync.read(renderPreview(mesh, 'iso', 128, true));
    const opaque = PNG.sync.read(renderPreview(mesh, 'iso', 128));
    const bg = new Set<number>();
    for (let i = 0; i < mask.data.length; i += 4) {
      if (!mask.data[i + 3]) bg.add(opaque.data[i]);
    }
    expect(bg.size).toBeGreaterThan(10);
    expect(pixel(opaque, 127, 127)).toEqual([241, 244, 248]);
  } finally {
    disposeObjectResources(mesh);
  }
});

it('samples the slide clip at full travel without changing the authored pose', async () => {
  const runtime = new StudioRuntime();
  const recipe = { kind: 'linear-slide', length: 0.5, width: 0.12, travel: 0.28 } as const;
  const created = runtime.createAssembly(recipe, 4, 0);
  if (!created.ok) throw new Error(created.error);
  const options = { view: 'front', size: 256, rootId: created.result.rootId } as const;
  const rest = await runtime.preview(options);
  const extended = await runtime.preview({ ...options, jointAnimation: { name: 'Articulation', time: 2 } });
  const start = PNG.sync.read(rest.png);
  const end = PNG.sync.read(extended.png);
  expect(pixel(start, 66, 124)[0]).toBeGreaterThan(140);
  expect(pixel(end, 189, 124)).toEqual(pixel(start, 66, 124));
  expect(pixel(end, 66, 124)).not.toEqual(pixel(start, 66, 124));
  await expect(runtime.preview({ ...options, jointAnimation: { name: 'Articulation', time: 5 } }))
    .rejects.toThrow('exceeds joint clip duration');
  expect((await runtime.preview(options)).png.equals(rest.png)).toBe(true);
  expect((await runtime.getSessionStatus()).revision).toBe(1);
});

it('rejects overtravel and stale assembly requests without adding partial geometry', async () => {
  const runtime = new StudioRuntime();
  const before = await runtime.getSessionStatus();
  expect(() => runtime.createAssembly({ kind: 'linear-slide', length: 0.5, width: 0.12, travel: 0.4 }, 4, 0))
    .toThrow('60%');
  const recipe = { kind: 'hinged-case', width: 0.32, depth: 0.2, height: 0.1, openDegrees: 105 } as const;
  expect(runtime.createAssembly(recipe, 4, 1)).toMatchObject({ ok: false, code: 'STALE_REVISION' });
  expect(await runtime.getSessionStatus()).toEqual(before);
  expect(runtime.createAssembly(recipe, 4, 0)).toMatchObject({ ok: true, revision: 1 });
  const rest = await runtime.preview({ size: 128 });
  const open = await runtime.preview({ size: 128, jointAnimation: { name: 'Articulation', time: 2 } });
  expect(open.png.equals(rest.png)).toBe(false);
});

it('preserves straight foreground colors at partially covered transparent edges', () => {
  const mesh = new Mesh(new BoxGeometry(), new MeshStandardMaterial({ color: '#b03322' }));
  mesh.rotation.z = 0.3;
  try {
    const image = PNG.sync.read(renderPreview(mesh, 'front', 128, true));
    expect(image.data[3]).toBe(0);
    const edge = image.data.findIndex((value, i) => i % 4 === 3 && value > 0 && value < 255);
    expect(edge).toBeGreaterThan(0);
    expect([...image.data.subarray(edge - 3, edge)]).toEqual(pixel(image, 64, 64));
  } finally {
    disposeObjectResources(mesh);
  }
});

it('rotates the wheel marker and rejects impossible cylinder proportions before commit', async () => {
  const runtime = new StudioRuntime();
  const cylinder = { kind: 'hydraulic-cylinder', barrelLength: 0.6, barrelDiameter: 0.12, rodDiameter: 0.055, stroke: 0.42 } as const;
  expect(() => runtime.createAssembly({ ...cylinder, stroke: 0.55 }, 4, 0)).toThrow('85%');
  expect(() => runtime.createAssembly({ ...cylinder, rodDiameter: 0.12 }, 4, 0)).toThrow('Rod diameter');
  const wheel = runtime.createAssembly({ kind: 'wheel', diameter: 0.72, width: 0.21, rimDiameter: 0.46, rotationDegrees: 180 }, 4, 0);
  if (!wheel.ok) throw new Error(wheel.error);
  const options = { view: 'front', size: 256, rootId: wheel.result.rootId } as const;
  const start = PNG.sync.read((await runtime.preview(options)).png);
  const end = PNG.sync.read((await runtime.preview({ ...options, jointAnimation: { name: 'Articulation', time: 2 } })).png);
  expect(pixel(start, 128, 67)).not.toEqual(pixel(end, 128, 67));
  expect(pixel(start, 128, 67)).toEqual(pixel(end, 128, 188));
});

it('keeps the nearest transformed surface even when the back mesh is drawn last', () => {
  const scene = new Group();
  const front = new Mesh(new BoxGeometry(), new MeshStandardMaterial({ color: 'red' }));
  front.position.z = 2;
  scene.add(front, new Mesh(new BoxGeometry(2, 2, 1), new MeshStandardMaterial({ color: 'blue' })));
  try {
    const image = PNG.sync.read(renderPreview(scene, 'front', 128));
    expect(pixel(image, 64, 64)[0]).toBeGreaterThan(150);
    expect(pixel(image, 16, 64)[2]).toBeGreaterThan(150);
  } finally {
    disposeObjectResources(scene);
  }
});

it('returns an inline PNG with a visible through-hole without saving or changing revision', async () => {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = createStudioMcpServer();
  const client = new Client({ name: 'preview-test', version: '1' });
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const created = await client.callTool({ name: bushing[0].tool, arguments: bushing[0].args });
    expect(created.isError).not.toBe(true);
    const result = CallToolResultSchema.parse(await client.callTool({
      name: 'render_preview', arguments: { view: 'front', size: 256 },
    }));
    const [metadata, png] = result.content;
    if (metadata.type !== 'text' || png?.type !== 'image') throw new Error(JSON.stringify(result.content));
    expect(JSON.parse(metadata.text).revision).toBe(1);
    expect(png.mimeType).toBe('image/png');
    const image = PNG.sync.read(Buffer.from(png.data, 'base64'));
    expect(image.width).toBe(256);
    expect(pixel(image, 128, 128)).toEqual(pixel(image, 0, 0));
    expect(pixel(image, 198, 128)).not.toEqual(pixel(image, 0, 0));
  } finally {
    await client.close();
    await server.close();
  }
}, 60_000);

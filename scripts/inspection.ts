import { buildSync } from 'esbuild';
import { readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { Mesh, Group } from 'three';
import { z } from 'zod';
import { angle, automatic, compare, sheet } from '../src/visual/view';
import { section, cut } from '../src/visual/cut';
import { isolate, explode, highlight } from '../src/visual/parts';
import { audit, options } from '../src/qa/report';
import { loadRigid } from './quality';
import { assertSafeOutputPath } from './mcp-runtime';
let bundle: string | undefined;
function client() {
  if (!bundle) {
    const license = readFileSync(
      resolve(dirname(createRequire(import.meta.url).resolve('three')), '../LICENSE'),
      'utf8',
    );
    const code = buildSync({
      entryPoints: [fileURLToPath(new URL('./inspection-client.ts', import.meta.url))],
      bundle: true,
      minify: true,
      write: false,
      platform: 'browser',
      target: 'safari16',
    }).outputFiles[0].text;
    bundle = '/* ' + license + ' */\n' + code;
  }
  return bundle;
}
export function mobile(scene: Group, png: Buffer, caption: string) {
  const data = scene.children.map((m) => {
    if (!(m instanceof Mesh)) throw Error('Rigid meshes only');
    return {
      id: m.name,
      position: Array.from(m.geometry.getAttribute('position').array),
      index: m.geometry.index ? Array.from(m.geometry.index.array) : null,
      color: m.material.color.getHex(),
      offset: m.position.toArray(),
    };
  });
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Module Studio • Inspection</title>
<style>*{box-sizing:border-box}body{background:#13212c;color:#eff6ff;font:16px system-ui;margin:0 auto;max-width:950px;padding:16px}h1{font-size:23px;margin:0 0 12px}p{font-size:14px;color:#b8cdd9}canvas,img{width:100%;border-radius:14px;display:block}canvas{height:48vh;touch-action:none}nav,label{display:flex;align-items:center;gap:8px;margin:12px 0}input,select{flex:1;min-width:0}button,select{padding:10px;border-radius:10px;font:inherit;border:0;background:#284050;color:white;min-height:44px}button[aria-pressed=true]{background:#207c68}small{color:#85e5c5}</style>
<small>MODULE STUDIO / 09</small><h1>Model inspection</h1><canvas id="model"></canvas>
<nav><select id="part" aria-label="Isolate part"><option value="all">All parts</option></select><button id="wire" aria-pressed="false">Wire</button><button id="reset">Reset</button></nav>
<label>Explode <input type="range" id="spread" min="0" max="1" step=".01" value="0"></label>
<p>Drag to orbit. Pinch to zoom. Select a part to fit it to the screen.</p>
<img alt="Inspection sheet" src="data:image/png;base64,${png.toString('base64')}"><p>${caption.replaceAll('&', '&amp;').replaceAll('<', '&lt;')}</p>
<script id="payload" type="application/json">${JSON.stringify(data).replaceAll('<', '\\u003c')}</script><script>${client()}</script></html>`;
}
const path = z.string().min(1).max(4096);
export const inspectionInput = z.strictObject({
  filePath: path,
  outputPath: path,
  parts: z.array(z.string().min(1)).min(1).max(512).optional(),
  views: z.array(angle).min(1).max(8).optional(),
  size: z.number().int().min(96).max(768).default(384),
  fill: z.number().min(0.25).max(0.98).default(0.86),
  explode: z.number().min(0).max(5).default(0),
  section: section.optional(),
  before: path.optional(),
  checks: options.optional(),
});
export async function inspectVisual(input: z.input<typeof inspectionInput>) {
  const s = inspectionInput.parse(input),
    html = /\.html$/i.test(s.outputPath);
  const outputPath = assertSafeOutputPath(s.outputPath, html ? '.html' : '.png');
  const prepare = async (file: string) => {
    const { scene, animations } = await loadRigid(file);
    const result = s.checks ? audit(scene, animations, s.checks) : undefined;
    const copy = explode(isolate(scene, s.parts), s.explode);
    const marked = result ? highlight(copy, result.issues) : [];
    return { model: s.section ? cut(copy, s.section) : copy, marked, result };
  };
  const { model, marked, result } = await prepare(s.filePath);
  const views =
    s.views ??
    (s.section?.side === 'outline'
      ? [({ x: 'right', y: 'top', z: 'front' } as const)[s.section.axis]]
      : automatic(model));
  if (s.before && s.views && views.length !== 1) throw Error('Comparison takes one angle');
  const diff = s.before ? compare((await prepare(s.before)).model, model, views[0], s.size, s.fill) : undefined;
  const png = diff?.png ?? sheet(model, views, s.size, s.fill);
  const caption = diff ? 'Before · After · Changed pixels in red (' + views[0] + ')' : views.join(' · ');
  const content = html
    ? Buffer.from(
        mobile(
          model,
          png,
          caption +
            (result ? ' — QA ' + result.status + '. Red indicates errors and amber indicates review.' : ''),
        ),
      )
    : png;
  await writeFile(outputPath, content, { flag: 'wx' });
  return {
    outputPath,
    bytes: content.length,
    views: diff ? [views[0]] : views,
    changedPixels: diff?.changed,
    highlighted: marked,
    status: result?.status,
    omitted: result?.omitted,
  };
}

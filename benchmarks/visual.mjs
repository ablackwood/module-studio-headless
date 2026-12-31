import { resolve } from 'node:path';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { inspectVisual } from '../scripts/inspection.ts';
import assert from 'node:assert/strict';
import { PNG } from 'pngjs';
export async function visual(out) {
  const dest = resolve(out, 'visual');
  await mkdir(dest);
  const records = JSON.parse(await readFile(resolve(out, 'quality.json'), 'utf8'));
  const results = [];
  for (const { file } of records) {
    const filePath = resolve(out, 'output', file);
    const id = file.split('/').pop().split('.')[0];
    const write = async (suffix, opts) =>
      inspectVisual({ filePath, outputPath: resolve(dest, id + suffix), size: 256, ...opts });
    const viewer = await write('.html', {});
    const extras = {
      original: { section: { axis: 'y', at: 0, side: 'outline' } },
      plate: { before: resolve(out, 'output/original.stl'), views: ['front'] },
      pallet: { explode: 1.6, views: ['iso'] },
      lift: { section: { axis: 'z', at: 0 }, views: ['iso'] },
      excavator: {
        parts: ['bucketPin', 'back', 'blade', 'cheek-1', 'cheek1', 'tooth0', 'tooth1', 'tooth2'],
        views: ['iso'],
      },
      loader: {
        parts: [
          'wrist',
          'back',
          'floor',
          'edge',
          'side0',
          'side1',
          ...Array.from({ length: 7 }, (_, i) => 'tooth' + i),
        ],
        views: ['iso'],
      },
    };
    const detail = await write('.png', { ...extras[id], size: 480 });
    const png = PNG.sync.read(await readFile(detail.outputPath));
    assert(png.width >= 480 && new Set(png.data).size > 8);
    if (id === 'plate') assert(detail.changedPixels > 0);
    const html = await readFile(viewer.outputPath, 'utf8');
    assert(
      html.includes('data:image/png;base64,') && html.includes('id="payload"') && !html.includes('<script src='),
    );
    results.push({
      file,
      id,
      views: viewer.views,
      htmlBytes: viewer.bytes,
      detailBytes: detail.bytes,
      changedPixels: detail.changedPixels,
    });
  }
  await writeFile(resolve(out, 'visual.json'), JSON.stringify(results, null, 2) + '\n', { flag: 'wx' });
}

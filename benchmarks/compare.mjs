import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { verify } from './verify.mjs';

const baseline = JSON.parse(await readFile(new URL('baseline.json', import.meta.url), 'utf8'));
const dirs = process.argv.slice(2);
assert(dirs.length % 2 === 1, 'Supply an odd number of completed run directories.');
const runs = [];
for (const dir of dirs) {
  const report = JSON.parse(await readFile(join(dir, 'metrics.json'), 'utf8'));
  assert.equal(report.tokenizer, baseline[0].tokenizer);
  assert.equal(report.version, baseline[0].version);
  assert.equal(report.cases.length, 5);
  assert.equal(report.engine, runs[0]?.engine ?? report.engine);
  await verify(dir);
  runs.push(report);
}
const median = (xs) => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const delta = (old, next) => Number(((100 * (old - next)) / old).toFixed(1));
const rows = baseline[0].cases.map(({ name }) => {
  const get = (batch, key) => median(batch.map((run) => run.cases.find((c) => c.name === name)[key]));
  const before = get(baseline, 'total'),
    after = get(runs, 'total');
  return {
    name,
    before,
    after,
    savedPct: delta(before, after),
    calls: get(runs, 'calls'),
    images: get(runs, 'images'),
    input: get(runs, 'request'),
    output: get(runs, 'response'),
    ms: get(runs, 'ms'),
  };
});
console.table(rows);
const total = (key) => rows.reduce((n, row) => n + row[key], 0);
console.log({
  baseline: baseline[0].engine,
  candidate: runs[0].engine,
  totalBefore: total('before'),
  totalAfter: total('after'),
  savedPct: delta(total('before'), total('after')),
  catalogBefore: baseline[0].catalog,
  catalogAfter: runs[0].catalog,
});

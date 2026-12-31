// Logs must come from fresh independent agent runs with identical budgets and briefs.
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
const logs = JSON.parse(await readFile(process.argv[2], 'utf8'));
const names = ['plate-create', 'plate-edit', 'pallet', 'hydraulic-lift', 'excavator'];
const groups = ['scratch', 'studio', 'candidate'];
const seen = new Set();
for (const entry of logs) {
  const { task, mode, trial, model, budget, input, output, pass } = entry;
  assert(names.includes(task) && groups.includes(mode));
  assert(Number.isInteger(trial) && trial > 0 && model && budget && typeof pass === 'boolean');
  assert(model === logs[0].model && budget === logs[0].budget, 'Model or budget differs');
  assert([input, output].every((x) => Number.isSafeInteger(x) && x >= 0) && input + output > 0);
  const key = [task, mode, trial].join('/');
  assert(!seen.has(key), 'Duplicate trial ' + key);
  seen.add(key);
}
const summary = [];
for (const task of names) {
  const costs = {};
  for (const mode of groups) {
    const entries = logs.filter((e) => e.mode === mode && e.task === task);
    assert(entries.length >= 3, 'At least three trials required for ' + task + ' ' + mode);
    for (const { trial } of entries)
      for (const other of groups) assert(seen.has([task, other, trial].join('/')), 'Unpaired trial');
    const accepted = entries.filter((e) => e.pass).length;
    const tokens = entries.reduce((sum, e) => sum + e.input + e.output, 0);
    costs[mode] = { accepted, cost: accepted ? tokens / accepted : Infinity };
    summary.push({
      task,
      mode,
      accepted,
      trials: entries.length,
      tokens,
      perSuccess: Math.round(costs[mode].cost),
    });
  }
  for (const other of ['scratch', 'studio']) {
    const a = costs[other],
      b = costs.candidate;
    const comparable = a.accepted > 0 && b.accepted >= a.accepted;
    console.log(
      task,
      other,
      '→ candidate',
      comparable
        ? (100 * (1 - b.cost / a.cost)).toFixed(1) + '% saved'
        : 'No savings claim — check pass rates',
    );
  }
}
console.table(summary);

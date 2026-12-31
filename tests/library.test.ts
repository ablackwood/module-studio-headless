import type { Spec } from '../src/components/registry';
import { expect, it } from 'vitest';
import { createLibrary, builtins } from '../src/components/catalog';
import { StudioRuntime } from '../scripts/mcp-runtime';
const lib = createLibrary();
it('creates configurable editable components and rejects invalid input before writing', () => {
  const r = new StudioRuntime();
  for (const spec of [
    { id: 'missing' },
    { id: 'shaft', args: { width: 3 } },
    { id: 'shaft', args: { length: -1 } },
  ] as Spec[])
    expect(() => lib.compile(spec)).toThrow();
  const model = lib.compile({ id: 'shaft', args: { length: 0.6 } });
  expect(model.parts[0].dimensions).toEqual([0.04, 0.6, 0.04]);
  expect(r.createAssembly(model, 4, 0).ok).toBe(true);
  expect(r.agentSnapshot().revision).toBe(1);
});

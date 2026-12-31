import { it, expect } from 'vitest';
import { plateInput, plateSpec } from '../src/engineering/compact';
import { compilePart } from '../src/engineering/compilePart';
const plate = {
  name: 'test',
  mm: { width: 80, height: 30, depth: '0.25 in' },
  size: ['width', 'height', 'depth'],
};
const compile = (data: unknown) =>
  compilePart(plateSpec(plateInput.parse(data)), { version: 1, parametersById: {}, bindings: [] });
it('binds named dimensions and refuses formulas in literal inputs', () => {
  expect(() => compile(plate)).not.toThrow();
  expect(() => compile({ ...plate, mm: { ...plate.mm, width: 'height*2' } })).toThrow(/literal/);
});
it('resolves forward references and blocks cycles, missing dependencies and unit mistakes', () => {
  const job = { ...plate, size: ['twice', 'height', 'depth'] };
  expect(() => compile({ ...job, derive: { twice: 'half * 4', half: 'width/2' } })).not.toThrow();
  for (const twice of ['twice+width', 'absent', 'width * height'])
    expect(() => compile({ ...job, derive: { twice } })).toThrow();
});

import { industrial } from './industrial';
import { vehicle } from './vehicle';
import { structure } from './structure';
import { hardware } from './hardware';
import { ComponentLibrary, type Entry } from './registry';
export const builtins: Entry[] = [
  ...industrial,
  ...vehicle,
  ...structure,
  ...hardware,
  {
    id: 'shaft',
    family: 'hardware',
    description: 'Solid shaft along Y',
    defaults: { diameter: 0.04, length: 0.4 },
    build: ({ diameter: d, length }) => [{ id: 'shaft', shape: 'cylinder', size: [d, length, d], metalness: 0.8 }],
  },
];
export const createLibrary = () => new ComponentLibrary(builtins);

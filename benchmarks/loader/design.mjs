import { compileProcedural } from '../../src/agent/procedural.ts';
import { createLibrary } from '../../src/components/catalog.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const gold = '#f2a91f',
  dark = '#273242',
  steel = '#657282',
  rubber = '#23272e';
const z = [0, 0, 1],
  zero = [0, 0, 0],
  round = (n) => +n.toFixed(6);
const box = (id, at, size, color = gold, parent, rot, shape) => ({ id, at, size, color, parent, rot, shape });
const pin = (id, at, d, w, parent, color = steel) => box(id, at, [d, w, d], color, parent, [90, 0, 0], 'cylinder');
const joint = (id, at, keys, parent, axis = z) => ({ id, at, keys, parent, axis });
const nodes = [
  box('rear', [-1.25, 0.98, 0], [2.6, 0.52, 1.38], gold),
  box('counter', [-2.49, 1.19, 0], [0.52, 0.81, 1.58], dark),
  box('engine', [-2, 1.59, 0], [1.32, 0.8, 1.34], gold),
  box('glass', [-0.89, 2.08, 0], [1.15, 1.65, 1.29], '#397490'),
  box('roof', [-0.89, 2.94, 0], [1.35, 0.14, 1.49], dark),
  box('stack', [-1.68, 2.21, -0.43], [0.13, 0.67, 0.13], dark, undefined, undefined, 'cylinder'),
  box('hinge', [0, 1.08, 0], [0.41, 0.71, 0.41], steel, undefined, undefined, 'cylinder'),
  joint('steer', zero, [0, 22, 22, 0, 0], undefined, [0, 1, 0]),
  box('nose', [0.95, 0.96, 0], [1.82, 0.46, 1.32], gold, 'steer'),
  box('tower', [0.46, 1.36, 0], [0.44, 0.8, 1.05], gold, 'steer'),
  joint('boom', [0.45, 1.72, 0], [0, 26, 52, 26, 0], 'steer'),
  pin('pivot', zero, 0.21, 1.45, 'boom'),
  pin('cross', [1.34, -0.58, 0], 0.17, 1.4, 'boom'),
  joint('curl', [2.2, -1.28, 0], [0, -14, -84, -26, 0], 'boom'),
  pin('wrist', zero, 0.17, 1.48, 'curl'),
  box('back', [0.13, 0.11, 0], [0.11, 0.93, 2.56], dark, 'curl'),
  box('floor', [0.68, -0.34, 0], [1.21, 0.1, 2.56], dark, 'curl'),
  box('edge', [1.29, -0.34, 0], [0.21, 0.08, 2.59], steel, 'curl'),
];
const wheel = {
  nodes: [
    { ...joint('$', zero, [0, -100, -100, 0, 0]) },
    { id: 'T', use: 'tireKit', parent: '$' },
    box('stripe', [0.18, 0, 0], [0.22, 0.055, 0.48], gold, '$'),
  ],
};
const axle = {
  nodes: [
    { id: 'A', use: 'axleKit' },
    ...[-1, 1].map((s, i) => ({ id: 'W' + i, use: 'wheel', at: [0, 0, s * 1.04] })),
  ],
};
nodes.push(
  { id: 'rearUnit', use: 'axle', at: [-1.57, 0.74, 0] },
  { id: 'frontUnit', use: 'axle', at: [1.57, 0.74, 0], parent: 'steer' },
);
// Sample the cylinder's two moving pin constraints in the steering frame.
const path = Array.from({ length: 25 }, (_, i) => {
  const a = ((12 - Math.abs(i - 12)) * 52 * Math.PI) / 2160;
  const x = 1.34 * Math.cos(a) + 0.58 * Math.sin(a),
    y = 0.86 + 1.34 * Math.sin(a) - 0.58 * Math.cos(a);
  return { angle: (Math.atan2(y, x) * 180) / Math.PI, length: Math.hypot(x, y) };
});
const { length, angle } = path[0],
  axis = [round(1.34 / length), round(0.28 / length), 0],
  at = (d) => axis.map((v) => round(d * v));
const rod = (id, d, h, c, parent, color) =>
  box(id, at(c), [d, h, d], color, parent, [0, round(angle - 90), 0], 'cylinder');
const ram = {
  nodes: [
    joint(
      '$',
      zero,
      path.map((p) => round(p.angle - angle)),
    ),
    pin('base', zero, 0.19, 0.24, '$'),
    rod('barrel', 0.15, 1.16, 0.58, '$', gold),
    {
      ...joint(
        'slide',
        zero,
        path.map((p) => round(p.length - length)),
        '$',
        axis,
      ),
      motion: 'translate',
    },
    rod('rod', 0.084, 1.12, length - 0.56, 'slide', '#c9d4db'),
    pin('eye', at(length), 0.19, 0.22, 'slide', dark),
  ],
};
for (const [i, s] of [-1, 1].entries()) {
  nodes.push(
    { id: 'ram' + i, use: 'ram', at: [0.45, 0.86, s * 0.42], parent: 'steer' },
    box('side' + i, [0.7, 0.11, s * 1.24], [1.16, 0.89, 0.08], dark, 'curl', undefined, 'wedge'),
    box('post' + i, [-0.42, 2.08, s * 0.65], [0.083, 1.62, 0.08], gold),
    box('postBack' + i, [-1.4, 2.08, s * 0.65], [0.083, 1.62, 0.08], dark),
    {
      ...box('vent' + i, [-2.43, 1.62, s * 0.674], [0.055, 0.43, 0.03], dark),
      grid: { count: 7, step: [0.12, 0, 0] },
    },
  );
  for (const [j, [x, y, u, v]] of [
    [0, 0, 1.34, -0.58],
    [1.34, -0.58, 2.2, -1.28],
  ].entries())
    nodes.push(
      box(
        'arm' + i + j,
        [(x + u) / 2, (y + v) / 2, s * 0.61],
        [round(Math.hypot(u - x, v - y)) + 0.08, 0.21, 0.15],
        gold,
        'boom',
        [0, 0, round((Math.atan2(v - y, u - x) * 180) / Math.PI)],
      ),
    );
}
nodes.push({
  ...box('tooth', [1.42, -0.33, -1.08], [0.27, 0.09, 0.12], steel, 'curl'),
  grid: { count: 7, step: [0, 0, 0.36] },
});
const recipe = { name: 'loader', nodes, components: { wheel, axle, ram } };
const library = {
  tireKit: { id: 'wheel', args: { diameter: 1.48, width: 0.46 } },
  axleKit: { id: 'axle', args: { span: 2.08, diameter: 0.14 } },
};
const manual = structuredClone(recipe);
manual.components.tireKit = {
  nodes: [
    box('rubber', zero, [1.48, 1.48, 0.46], rubber, undefined, undefined, 'torus'),
    pin('rim', zero, 0.606, 0.391),
    pin('hub', zero, 0.2424, 0.46, undefined, dark),
  ],
};
manual.components.axleKit = {
  nodes: [
    pin('shaft', zero, 0.14, 2.08),
    box('diff', zero, [0.42, 0.42, 0.42], dark, undefined, undefined, 'sphere'),
  ],
};
const flat = compileProcedural(manual);
const canonical = (x) => JSON.stringify(x, (k, v) => (typeof v === 'number' ? round(v) : v));
assert.deepEqual(JSON.parse(canonical(createLibrary().assembly(recipe, library))), JSON.parse(canonical(flat)));
const tail = JSON.parse(
  fs
    .readFileSync(new URL('../workflows/excavator.json', import.meta.url), 'utf8')
    .replaceAll('excavator', 'loader'),
).slice(1);
for (const [mode, model] of Object.entries({ workflows: flat, procedural: manual, library: recipe })) {
  const first = {
    tool: mode === 'workflows' ? 'create_mechanical_assembly' : 'create_procedural_assembly',
    args: { recipe: model, duration: 6, expectedRevision: 0, ...(mode === 'library' ? { library } : {}) },
  };
  fs.writeFileSync(
    new URL('../' + mode + '/loader.json', import.meta.url),
    JSON.stringify(JSON.parse(canonical([first, ...tail])), null, 2) + '\n',
  );
}
console.log(flat.parts.length, flat.joints.length);

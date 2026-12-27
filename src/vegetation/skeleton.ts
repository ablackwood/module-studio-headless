import { Vector3 as V } from 'three';
import { ages, profiles, random, type TreeRecipe } from './recipe';

export interface Limb {
  id: number;
  parent: number | null;
  depth: number;
  points: V[];
  radii: number[];
  angle: number;
  spread: number;
  children: Limb[];
}

export function radial(angle: number, length: number, y = 0) {
  return new V(Math.cos(angle) * length, y, Math.sin(angle) * length);
}

// Normalized space, Y up. Every primary starts on a trunk ring, every fork
// on its parent's final ring. Roots share the trunk's first elevated ring.
export function grow(recipe: TreeRecipe, seed = recipe.seed) {
  const p = profiles[recipe.species], age = ages[recipe.age], rng = random(seed);
  const jitter = () => (rng() * 2 - 1) * recipe.asymmetry;
  const height = recipe.height ?? p.height * age.height * (.92 + .16 * rng());
  const radius = p.radius * age.width * (1 + jitter() * .24);
  const thickness = p.girth * age.girth * (1 + jitter() * .25);
  const lean = radial(6.28 * rng(), recipe.asymmetry * .105);
  const count = age.limbs * (p.needle ? 3 : 1);
  const base = p.crownBase * (1 + jitter() * .2);
  const top = p.needle ? .97 : .89;
  const levels = [0, thickness * 1.5, base * .62];
  for (let i = 0; i < count; i++) levels.push(base + (top - base) * (i + .5 + jitter() * .31) / count);
  levels.push(top);
  const trunk: Limb = {
    id: 0, parent: null, depth: 0, angle: 0, spread: radius, children: [],
    points: levels.map(y => lean.clone().multiplyScalar(y ** 1.5)
      .add(new V(Math.sin(y * 10) * recipe.asymmetry * .022, y, Math.sin(y * 7) * recipe.asymmetry * .027))),
    radii: levels.map((y, i) => thickness * ((1 - y / top) ** .82 * .95 + .05 + (!i ? recipe.rootFlare : 0))),
  };
  const limbs = [trunk], roots: Limb[] = [];
  for (let i = 0; recipe.rootFlare && i < 7; i++) {
    const angle = (i + rng() * .54) * Math.PI * 2 / 7;
    const length = thickness * (1.7 + recipe.rootFlare * (1.8 + rng() * 2));
    roots.push({ id: -i - 1, parent: 0, depth: 0, angle, spread: length, children: [],
      points: [trunk.points[1], radial(angle, length * .45, thickness * .38), radial(angle, length)],
      radii: [thickness * .64, thickness * .42, thickness * .075].map(r => r * recipe.rootFlare) });
  }
  function fork(parent: Limb, start: V, angle: number, length: number, lift: number, r: number) {
    const depth = parent.depth + 1;
    const end = start.clone().add(radial(angle, length, lift));
    const bend = start.clone().lerp(end, .53).add(radial(angle + 1.57, jitter() * length * .26,
      length * (p.needle ? -.14 : .12 + jitter() * .12)));
    const limb: Limb = { id: limbs.length, parent: parent.id, depth, angle, spread: length,
      points: [start, bend, end], radii: [r, r * .73, r * .46], children: [] };
    parent.children.push(limb);
    limbs.push(limb);
    if (depth >= recipe.branchDepth) return;
    for (const side of [-1, 1]) {
      fork(limb, end, angle + side * (.66 + rng() * .58), length * (.39 + .25 * rng()),
        length * (p.needle ? -.055 : .13 + rng() * .58), r * .55);
    }
  }
  const rotation = rng() * 6.28;
  for (let i = 0; i < count; i++) {
    const start = trunk.points[i + 3], t = (start.y - base) / (top - base);
    const shape = p.needle ? (.12 + .88 * (1 - t) ** (recipe.species === 'pine' ? .63 : .92))
      : Math.sqrt(1 - (.95 * t) ** 2) * (recipe.species === 'oak' ? 1 : .75 + .25 * Math.sin(t * Math.PI));
    const length = radius * shape * (p.needle ? .84 : .61) * (1 + jitter() * (p.needle ? .41 : .52));
    fork(trunk, start, rotation + i * 2.39996 + jitter() * .51, length,
      (p.lift + jitter() * .11) * (1 - t), trunk.radii[i + 3] * (p.needle ? .43 : .74));
  }
  return { seed, recipe, height, radius, base, trunk, limbs, roots, profile: p };
}
export type Tree = ReturnType<typeof grow>;

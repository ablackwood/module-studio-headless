import { BufferGeometry, Color, Float32BufferAttribute, Mesh, MeshStandardMaterial, Vector3 as V } from 'three';
import { random } from './recipe';
import { radial, type Limb, type Tree } from './skeleton';

// Keep the near crown's width and depth through simplification without moving the pivot.
export function* treeLevels(tree: Tree) {
  let footprint: V | undefined;
  for (let lod = 0; lod < tree.recipe.lodLevels; lod++) {
    const mesh = treeMesh(tree, lod, footprint);
    footprint ??= mesh.geometry.boundingBox!.getSize(new V());
    yield mesh;
  }
}

function treeMesh(tree: Tree, lod: number, footprint?: V) {
  if (!Number.isInteger(lod) || lod < 0 || lod > 3) throw new Error('Invalid tree LOD');
  const { recipe, seed, profile, trunk, radius } = tree;
  const position: number[] = [], color: number[] = [], wind: number[] = [];
  const bark = new Color(profile.bark), leaves = new Color(profile.leaves);
  leaves.offsetHSL((random(seed ^ 871)() - .5) * .037, 0, 0);
  const phase = random(seed ^ 573)();
  let highest = 0;
  function face(a: V, b: V, c: V, tint: Color, foliage: boolean) {
    for (const v of [a, b, c]) {
      const y = Math.max(0, v.y);
      highest = Math.max(y, highest);
      position.push(v.x, y, v.z);
      color.push(tint.r, tint.g, tint.b);
      if (recipe.wind) wind.push(y, phase, foliage ? 1 : 0);
    }
  }

  function wood(limb: Limb, sides: number, indices: number[]) {
    const rng = random(seed + limb.id);
    const axis = limb === trunk ? new V(0, 1, 0) : limb.points.at(-1)!.clone().sub(limb.points[0]).normalize();
    const right = new V().crossVectors(axis, Math.abs(axis.z) > .9 ? new V(1,0,0) : new V(0,0,1)).normalize();
    const forward = right.clone().cross(axis);
    const stripes = Array.from({length: sides}, () => .73 + .44 * rng());
    let last: V[] = [];
    for (const i of indices) {
      const ring = stripes.map((_, j) => {
        const a = j * 2 * Math.PI / sides;
        const r = limb.radii[i] / (limb === trunk && !i && lod > 1 ? 1 + recipe.rootFlare : 1);
        return limb.points[i].clone().addScaledVector(right, Math.cos(a) * r).addScaledVector(forward, Math.sin(a) * r);
      });
      if (last.length) for (let j = 0; j < sides; j++) {
        const k = (j + 1) % sides;
        const patch = recipe.species === 'birch' && rng() < .13 ? .26 : 1;
        const tint = bark.clone().multiplyScalar(stripes[j] * patch);
        face(last[j], ring[j], last[k], tint, false);
        face(last[k], ring[j], ring[k], tint, false);
      }
      last = ring;
    }
    for (let j = 1; j < sides - 1; j++) face(last[0], last[j + 1], last[j], bark, false);
  }

  // Distorted rings with single pole vertices. Needle fans taper toward the
  // outer tip and droop along the branch instead of forming stacked cones.
  function crown(center: V, angle: number, length: number, width: number, height: number,
    sides: number, rows: number, id: number, fan = false) {
    const rng = random(seed ^ Math.imul(id, 0x45d9f3b));
    const tint = leaves.clone().multiplyScalar((.67 + .41 * rng()) * (.77 + center.y * .38));
    const offset = rng() * .9;
    let last = [center.clone().add(new V(0, -height * .83, 0))];
    for (let row = 1; row <= rows + 1; row++) {
      const v = row / (rows + 1), r = Math.sin(v * Math.PI);
      const ring = row > rows ? [center.clone().add(new V(0, height, 0))]
        : Array.from({length: sides}, (_, j) => {
          const a = (j + .36 * row) * 2 * Math.PI / sides + offset;
          const x = Math.cos(a) * r * (.83 + .34 * rng());
          const z = Math.sin(a) * r * (.82 + .36 * rng()) * (fan ? 1 - .46 * x : 1);
          const y = (-Math.cos(Math.PI * v) + .38 * (rng() - .5) - (fan ? x * .7 : 0)) * height;
          return center.clone().add(radial(angle, x * length, y)).add(radial(angle + Math.PI / 2, z * width));
        });
      for (let j = 0; j < sides; j++) {
        const k = (j + 1) % sides;
        const shade = tint.clone().multiplyScalar((.59 + .51 * v) * (.92 + .16 * rng()));
        if (last.length > 1) face(last[j], ring[j] ?? ring[0], last[k], shade, true);
        if (ring.length > 1) face(last[k] ?? last[0], ring[j], ring[k], shade, true);
      }
      last = ring;
    }
  }

  const density = recipe.canopyDensity, scale = .68 + .42 * density;
  const last = trunk.points.length - 1;
  const stride = [1, 2, 6, 12][lod];
  const rings = trunk.points.map((_, i) => i).filter(i => i === 0 || i === last || i === 1 || i % stride === 0);
  wood(trunk, [9, 6, 4, 3][lod], rings);
  if (lod < 2) for (const root of tree.roots) wood(root, lod ? 3 : 5, lod ? [0,2] : [0,1,2]);
  const needle = profile.needle;
  const detailDepth = Math.min(recipe.branchDepth, needle ? [2,1,0,0][lod] : [3,2,1,0][lod]);
  for (const branch of tree.limbs.slice(1)) {
    if (branch.depth > detailDepth) continue;
    wood(branch, Math.max(3, 7 - branch.depth - lod * 2), lod ? [0,2] : [0,1,2]);
  }

  // Small groups grow from the same attachment at each resolution. The
  // shaded underside and brighter tips keep the gaps legible at a distance.
  function spray(origin: V, angle: number, length: number, width: number, rise: number, id: number) {
    const rng = random(seed ^ Math.imul(id, 0x45d9f3b));
    const base = origin.clone().add(radial(angle, -length * .14));
    const end = origin.clone().add(radial(angle, length, rise));
    const middle = base.clone().lerp(end, .49);
    const left = middle.clone().add(radial(angle + 1.57, width, -.24 * width));
    const right = middle.clone().add(radial(angle - 1.57, width * (.7 + .55 * rng()), -.35 * width));
    const up = middle.clone().add(new V(0, width * .56, 0));
    const down = middle.clone().add(new V(0, -width * .62, 0));
    const tint = leaves.clone().multiplyScalar((.76 + .51 * rng()) * (.69 + origin.y * .56));
    const low = tint.clone().multiplyScalar(.60), tip = tint.clone().multiplyScalar(1.23);
    face(base, left, up, tint, true); face(base, up, right, tint, true);
    face(end, up, left, tip, true); face(end, right, up, tip, true);
    face(base, down, left, low, true); face(base, right, down, low, true);
    face(end, left, down, low, true); face(end, down, right, low, true);
  }

  if (density > 0 && needle && lod < 2) {
    for (const limb of trunk.children) {
      const [start,bend,end] = limb.points;
      const len = limb.spread;
      const count = lod ? 2 : 8 + Math.floor(density * 5);
      const rng = random(seed ^ limb.id);
      const slope = recipe.species === 'spruce' ? -.80 : recipe.species === 'fir' ? -.38 : -.45;
      const breadth = (.017 + len * .27) * scale;
      crown(bend, limb.angle, len * .66, breadth, breadth * .87, lod ? 4 : 6, lod ? 1 : 2, limb.id, true);
      for (let i = 0; i < count; i++) {
        const u = (i + .2) / count;
        const origin = lod ? start.clone().lerp(end, u) : u < .5
          ? start.clone().lerp(bend, u * 2) : bend.clone().lerp(end, u * 2 - 1);
        for (const side of [-1, 1]) {
          const angle = limb.angle + side * (.88 + .47 * rng() - .58 * u);
          const size = (len * (.59 - .16 * u) + .021) * (.76 + .45 * rng()) * scale;
          spray(origin, angle, size, size * (lod ? .62 : .41), size * (slope + rng() * .79), limb.id * 100 + i * 2 + side);
        }
      }
      if (!lod) for (const twig of limb.children) {
        for (let j = 0; j < 4; j++) {
          const end = twig.children[j % 2]?.children[0]?.points[2] ?? twig.points[2];
          const origin = twig.points[0].clone().lerp(end, j / 4);
          spray(origin, twig.angle + (j % 2 ? .6 : -.6), len * .39, len * .155 * scale,
            len * (slope * .45 + rng() * .1), -twig.id * 10 - j);
        }
      }
    }
    for (let i = 0; i < (lod ? 3 : 9); i++) {
      const center = trunk.points[last].clone().add(new V(0, -.066 + i * .009, 0));
      spray(center, i * 2.4, .034 - i * .003, .018, .072, -i - 1);
    }
  } else if (density > 0 && !needle && lod < 3) {
    if (lod < 2 && recipe.branchDepth >= 3) {
      for (const limb of tree.limbs) if (limb.depth === 2) {
        crown(limb.points[2], limb.angle, radius * .22 * scale, radius * .18 * scale,
          radius * .133 * scale, 5, lod ? 1 : 2, -10000 - limb.id);
      }
    }
    const tips = tree.limbs.filter(limb => limb.depth === Math.min(recipe.branchDepth, lod === 2 ? 2 : 3));
    for (const limb of [...tips, trunk]) {
      const rng = random(seed ^ Math.imul(limb.id + 1, 6151));
      const angle = limb.angle;
      const center = limb.points.at(-1)!;
      const size = radius * (limb === trunk ? .225 : [.4,.39,.27,.201][limb.depth]) * scale * (.8 + .38 * rng());
      const h = size * (recipe.species === 'birch' ? 1.13 : .82);
      const id = (limb.id + 1) * 100;
      if (lod === 2) {
        crown(center, angle, size * 1.28, size * 1.16, h * 1.33, 4, 2, id);
        continue;
      }
      crown(center, angle, size * (lod ? 1.22 : 1), size * (lod ? 1.14 : .85), h * (lod ? 1.3 : 1), lod ? 5 : 6, lod ? 1 : 2, id);
      const count = lod ? 2 : 4 + Math.round(3 * density);
      for (let i = 0; i < count; i++) {
        const a = angle + i * 2.4 + rng() * .63;
        const reach = size * (.52 + .43 * rng());
        const rise = h * (rng() * 1.42 - .58);
        const anchor = limb !== trunk && limb.depth === 3 && limb.children[i]
          ? limb.children[i].points[2] : center.clone().add(radial(a, reach, rise));
        const r = size * (.44 + rng() * .33);
        if (lod) {
          spray(center, a, reach + r, size * .79, rise, id+i+1);
        } else {
          crown(anchor, a, r, r * .81, r * .65, 5, 2, id+i+1);
          for (const side of [-1,1]) {
            spray(anchor, a + side * (.38 + .62 * rng()), r * (1.13 + .55 * rng()), r * .38,
              r * (rng() - .25), -id - i*2 - side);
          }
        }
      }
    }
  } else if (density > 0 && needle && lod === 2) {
    for (const limb of trunk.children) {
      const [start,,end] = limb.points;
      const center = start.clone().lerp(end, .63);
      crown(center, limb.angle, limb.spread * .96, limb.spread * .54 * scale,
        (.027 + limb.spread * .24) * scale, 5, 1, limb.id, true);
    }
    crown(trunk.points[last], 0, .023, .023, .061, 4, 1, -1);
  } else if (density > 0) {
    const count = 6;
    for (let i = 0; i < count; i++) {
      const t = (i + .5) / count;
      const branch = trunk.children[Math.floor(t * trunk.children.length)];
      const size = needle ? radius * (1.14 - t) * scale : radius * (.62 - .17 * t) * scale;
      const center = branch.points[0].clone().lerp(branch.points[2], needle ? .12 : .71);
      crown(center, branch.angle, size, size * .88, needle ? .125 : .152, 5, 2, branch.id);
    }
  }
  const factor = tree.height / highest;
  for (let i = 0; i < position.length; i++) position[i] *= factor;
  for (let i = 0; i < wind.length; i += 3) wind[i] = (wind[i] / highest) ** 2;
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(position, 3));
  geometry.setAttribute('color', new Float32BufferAttribute(color, 3));
  if (recipe.wind) geometry.setAttribute('wind', new Float32BufferAttribute(wind, 3));
  geometry.computeBoundingBox();
  if (footprint && density > 0) {
    const size = geometry.boundingBox!.getSize(new V());
    geometry.scale(footprint.x / size.x, 1, footprint.z / size.z);
  }
  geometry.computeVertexNormals();
  const mesh = new Mesh(geometry, new MeshStandardMaterial({ vertexColors: true, roughness: 1 }));
  mesh.name = [recipe.species, seed, 'lod' + lod].join('-');
  mesh.userData = { species: recipe.species, seed, lod, height: tree.height };
  return mesh;
}

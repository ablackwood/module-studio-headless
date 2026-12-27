import { z } from 'zod';

export const species = ['oak', 'maple', 'beech', 'birch', 'pine', 'spruce', 'fir'] as const;
export const treeRecipe = z.strictObject({
  generator: z.literal('tree'),
  style: z.literal('foundry-vale').default('foundry-vale'),
  species: z.enum(species),
  height: z.number().min(1).max(45).optional(),
  age: z.enum(['sapling', 'young', 'mature', 'old']).default('mature'),
  seed: z.number().int().min(0).max(0xffffffff).default(1),
  branchDepth: z.number().int().min(1).max(4).default(3),
  canopyDensity: z.number().min(0).max(1).default(0.78),
  asymmetry: z.number().min(0).max(1).default(0.35),
  rootFlare: z.number().min(0).max(1).default(0.8),
  variants: z.number().int().min(1).max(16).default(1),
  lodLevels: z.number().int().min(1).max(4).default(4),
  wind: z.boolean().default(true),
});
export type TreeRecipe = z.output<typeof treeRecipe>;

// Dimensions other than mature height are fractions of total height.
function profile(height: number, radius: number, girth: number, crownBase: number, lift: number,
  bark: number, leaves: number, needle = false) {
  return { height, radius, girth, crownBase, lift, bark, leaves, needle };
}
export const profiles = {
  oak: profile(15, .42, .026, .25, .12, 0x69503a, 0x79913d),
  maple: profile(14, .32, .019, .27, .2, 0x735644, 0x91a641),
  beech: profile(18, .35, .021, .18, .15, 0x807568, 0x638742),
  birch: profile(16, .21, .012, .32, .23, 0xddd4bf, 0x9eb749),
  pine: profile(22, .21, .014, .35, .03, 0x855039, 0x486e42, true),
  spruce: profile(23, .19, .015, .10, -.042, 0x644532, 0x386050, true),
  fir: profile(20, .23, .017, .13, .018, 0x705444, 0x32634b, true),
} satisfies Record<TreeRecipe['species'], ReturnType<typeof profile>>;

export const ages = {
  sapling: { height: .2, width: .65, girth: .65, limbs: 7 },
  young: { height: .55, width: .82, girth: .8, limbs: 9 },
  mature: { height: 1, width: 1, girth: 1, limbs: 11 },
  old: { height: 1.13, width: 1.13, girth: 1.35, limbs: 12 },
};

// Separate streams keep details and export order from perturbing the skeleton.
export function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    x ^= x + Math.imul(x ^ (x >>> 7), 61 | x);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

export function variantSeeds(recipe: TreeRecipe) {
  return Array.from({ length: recipe.variants }, (_, i) => (recipe.seed + Math.imul(i, 0x9e3779b9)) >>> 0);
}

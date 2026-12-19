import { z } from 'zod';

const id = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,39}$/);
const coord = z.number().min(-100).max(100);
const position = z.tuple([coord, coord, coord]);
const size = z.number().min(0.001).max(100);
const angle = z.number().min(-360).max(360);
const unit = z.number().min(-1).max(1);
const key = z.strictObject({
  at: z.number().min(0).max(1),
  value: angle.describe('Degrees for rotation, meters for translation'),
  ease: z.boolean().optional(),
});

export const customAssembly = z.strictObject({
  kind: z.literal('custom'),
  name: z.string().trim().min(1).max(80),
  /** Static, named nodes (no motion) that joints and parts can hang under: a kit's parts, each under its own node. */
  groups: z.array(z.strictObject({ id, parent: id.optional(), position })).max(64)
    .describe('Empty static nodes at a position (relative to their parent group); joints and parts may name one as parent').optional(),
  joints: z.array(z.strictObject({
    id, parent: id.optional(), pivot: position,
    axis: z.tuple([unit, unit, unit]),
    motion: z.enum(['rotate', 'translate']),
    keys: z.array(key).min(2).max(32),
  })).max(24),
  parts: z.array(z.strictObject({
    id, parent: id.optional(),
    shape: z.enum(['box', 'roundedBox', 'cylinder', 'cone', 'sphere', 'torus', 'wedge'])
      .describe('cone: dimensions [bottom diameter, height, top diameter] along local +Y, 24 sides; wedge: a right-triangular prism ' +
        '[width X, height Y, depth Z], centred, its right angle at -X -Y (upright side at -X, sloped face toward +X +Y)'),
    dimensions: z.tuple([size, size, size]),
    position, rotation: z.tuple([angle, angle, angle]).optional(),
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
    metalness: z.number().min(0).max(1).optional(),
  })).min(1).max(96),
}).superRefine(({ groups = [], joints, parts }, ctx) => {
  const ids = new Set<string>();
  const parents = new Set<string>();
  const used = new Set<string>();
  function issue(message: string) { ctx.addIssue({ code: 'custom', message }); }
  for (const node of [...groups, ...joints, ...parts]) {
    if (ids.has(node.id)) issue('Duplicate ID: ' + node.id);
    ids.add(node.id);
    if (node.parent) {
      if (!parents.has(node.parent)) issue('Expected a preceding joint or group: ' + node.parent);
      used.add(node.parent);
    }
    if (!('keys' in node) && !('dimensions' in node)) { parents.add(node.id); continue; }
    if (!('keys' in node)) continue;
    parents.add(node.id);
    const { keys, axis, motion } = node;
    if (Math.abs(Math.hypot(...axis) - 1) > 1e-5) issue(node.id + ' needs a unit axis');
    if (keys[0].at !== 0 || keys[0].value !== 0 || keys.at(-1)!.at !== 1 ||
        keys.some((k, i) => i > 0 && k.at <= keys[i - 1].at)) {
      issue(node.id + ' must start at (0,0) and advance strictly to time 1');
    }
    if (!keys.some(k => k.value !== 0)) issue(node.id + ' never moves');
    if (motion === 'translate' && keys.some(k => Math.abs(k.value) > 100)) {
      issue(node.id + ' exceeds 100 m travel');
    }
  }
  for (const j of joints) if (!used.has(j.id)) issue('Unused joint: ' + j.id);
  for (const g of groups) if (!used.has(g.id)) issue('Empty group: ' + g.id);
});

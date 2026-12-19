import { Euler, Quaternion } from 'three';
import { customAssembly } from './customAssembly';
import { z } from 'zod';
import type { AgentCommandName, AgentStep } from './api';
import type { JointDefinition, Quat, Vec3 } from '../model/types';
import type { CadPrimitive, CadSketchContour, SketchPoint } from '../cad/types';
import { newId } from '../model/helpers';

const dimension = z.number().min(0.01).max(5).describe('Meters');
export const mechanicalRecipe = z.discriminatedUnion('kind', [
  customAssembly,
  z.strictObject({
    kind: z.literal('hydraulic-lift'), armLength: dimension, liftDegrees: z.number().min(1).max(65),
    actionName: z.string().trim().min(1).max(100).optional(),
  }),
  z.strictObject({
    kind: z.literal('hydraulic-cylinder'), barrelLength: dimension, barrelDiameter: dimension,
    rodDiameter: dimension, stroke: dimension,
  }),
  z.strictObject({
    kind: z.literal('wheel'), diameter: dimension, width: dimension, rimDiameter: dimension,
    rotationDegrees: z.number().min(1).max(360),
  }),
  z.strictObject({
    kind: z.literal('hinged-case'), width: dimension, depth: dimension, height: dimension,
    openDegrees: z.number().min(1).max(120),
  }),
  z.strictObject({
    kind: z.literal('linear-slide'), length: dimension, width: dimension,
    travel: z.number().positive().describe('Meters, at most 60% of rail length'),
  }),
]);
export type MechanicalRecipe = z.infer<typeof mechanicalRecipe>;

export function assemblyScript(recipe: MechanicalRecipe, duration: number, parentId?: string) {
  const steps: AgentStep[] = [];
  function add(operation: AgentCommandName, args: Record<string, unknown>) {
    return { $result: steps.push({ operation, args }) - 1 };
  }
  const root = add('addContainer', { kind: 'module', ...(parentId ? { parentId } : {}) });
  type Ref = typeof root;
  if (recipe.kind === 'custom') {
    add('renameObject', { id: root, name: recipe.name });
    const joints = new Map<string, Ref>();
    const materials = new Map<string, Ref>();
    const groups = new Map<string, Ref>();
    const parent = (id?: string) => id ? joints.get(id) ?? groups.get(id)! : root;
    const radians = Math.PI / 180;
    // Static groups first (a group's parent is an earlier group); joints and parts may hang under them.
    for (const g of recipe.groups ?? []) {
      const group = add('addContainer', { kind: 'module', parentId: parent(g.parent) });
      place(group, g.id, g.position);
      groups.set(g.id, group);
    }
    for (const j of recipe.joints) {
      const factor = j.motion === 'rotate' ? radians : 1;
      const keyframes = j.keys.map(k => ({
        time: k.at * duration, value: k.value * factor,
        ...(k.ease ? { easing: 'easeInOut' as const } : {}),
      }));
      const values = keyframes.map(k => k.value);
      joints.set(j.id, addJoint(parent(j.parent), j.id, {
        motion: j.motion, axis: j.axis, duration, restValue: 0, keyframes,
        limits: { min: Math.min(...values), max: Math.max(...values) },
      }, j.pivot));
    }
    for (const p of recipe.parts) {
      const color = (p.color ?? '#aab9c8').toLowerCase();
      const metalness = p.metalness ?? 0.4;
      const key = color + ':' + metalness;
      if (!materials.has(key)) {
        materials.set(key, add('createMaterial', { name: p.id + ' finish', color, metalness }));
      }
      const [x, y, z] = p.rotation ?? [0, 0, 0];
      const rotation = new Quaternion().setFromEuler(new Euler(x * radians, y * radians, z * radians));
      part(p.shape, parent(p.parent), p.id, p.dimensions, p.position, materials.get(key)!, rotation.toArray());
    }
    return { steps, root, joint: joints.values().next().value, joints };
  }

  const frame = add('createMaterial', { name: 'Graphite', color: '#344356', metalness: 0.45 });
  const accent = add('createMaterial', { name: 'Amber', color: '#ed9228', metalness: 0.15 });
  const metal = add('createMaterial', { name: 'Satin steel', color: '#aab9c8', metalness: 0.85 });
  function place(id: Ref, name: string, position: Vec3, rotation: Quat = [0, 0, 0, 1]) {
    add('renameObject', { id, name });
    add('setObjectTransform', { id, transform: { position, rotation, scale: [1, 1, 1] } });
  }
  function part(shape: 'box' | 'cylinder' | 'cone' | 'torus' | 'roundedBox' | 'sphere' | 'wedge', parentId: Ref, name: string, dimensions: Vec3,
    position: Vec3, materialId: Ref, rotation?: Quat) {
    // A wedge is a profile primitive: a right triangle extruded along Z (the profile code centres and scales it).
    const id = add('addPreset', { preset: shape === 'wedge' ? 'profile' : shape, parentId });
    place(id, name, position, rotation);
    if (shape === 'wedge') add('setMeshProfile', { objectId: id, points: [[0, 0], [1, 0], [0, 1]], dimensions });
    else add('setPrimitiveDimensions', { id, dimensions });
    add('setObjectMaterial', { id, materialId });
  }
  function box(parentId: Ref, name: string, dimensions: Vec3, position: Vec3, materialId: Ref) {
    part('box', parentId, name, dimensions, position, materialId);
  }
  function addJoint(parentId: Ref, name: string, settings: JointDefinition, pivot: Vec3) {
    const id = add('createJoint', { parentId, settings });
    place(id, name, pivot);
    return id;
  }
  function joint(name: string, motion: JointDefinition['motion'], axis: Vec3, max: number, pivot: Vec3) {
    const settings: JointDefinition = {
      axis, motion, limits: { min: 0, max }, restValue: 0, duration,
      keyframes: [
        { time: 0, value: 0, easing: 'easeInOut' },
        { time: duration / 2, value: max, easing: 'easeInOut' },
        { time: duration, value: 0 },
      ],
    };
    return addJoint(root, name, settings, pivot);
  }

  if (recipe.kind === 'hydraulic-lift') {
    const { armLength: l, liftDegrees, actionName = 'Lift cycle' } = recipe;
    const angle = liftDegrees * Math.PI / 180;
    const v = (x: number, y: number, z: number): Vec3 => [x * l, y * l, z * l];
    const base = v(0.1, 0, 0.11), target = v(0.62, 0, 0.11);
    const offset = 0.77 * l, stroke = 0.45 * l;
    const axis: Vec3 = [0, 0, 1];
    add('renameObject', { id: root, name: 'Hydraulic lift' });
    const arm = addJoint(root, 'Lift pivot', {
      motion: 'rotate', axis, limits: { min: 0, max: angle }, restValue: 0,
    }, v(0, 0.6, 0));
    const swivel = addJoint(root, 'Barrel swivel', {
      motion: 'rotate', axis, limits: { min: -Math.PI / 2, max: Math.PI / 2 }, restValue: 0,
    }, base);
    const slider = addJoint(swivel, 'Rod travel', {
      motion: 'translate', axis: [0, 1, 0], limits: { min: 0, max: stroke }, restValue: 0,
    }, [0, 0, 0]);

    box(root, 'Pedestal', v(0.24, 0.72, 0.08), v(0.04, 0.3, -0.085), frame);
    box(arm, 'Lift arm', v(1.05, 0.09, 0.08), v(0.475, 0, 0), accent);
    const turn: Quat = [Math.SQRT1_2, 0, 0, Math.SQRT1_2];
    part('cylinder', root, 'Hinge pin', v(0.065, 0.2, 0.065), v(0, 0.6, -0.04), metal, turn);
    part('cylinder', root, 'Base pin', v(0.045, 0.29, 0.045), v(0.1, 0, 0.005), metal, turn);
    part('cylinder', arm, 'Arm pin', v(0.045, 0.2, 0.045), v(0.62, 0, 0.05), metal, turn);
    part('torus', swivel, 'Base eye', v(0.1, 0.1, 0.025), [0, 0, 0], accent);
    part('cylinder', swivel, 'Barrel', v(0.09, 0.63, 0.09), v(0, 0.36, 0), accent);
    part('cylinder', slider, 'Rod', v(0.045, 0.6, 0.045), v(0, 0.425, 0), metal);
    part('torus', slider, 'Rod eye', v(0.1, 0.1, 0.025), [0, offset, 0], frame);

    // Resolve the script's object references before compiling the constraint
    // graph so a failed solve rolls back both the rig and its geometry.
    const mechanism = add('createMechanism', { definition: {
      version: 1, id: newId(), name: 'Hydraulic lift', rootId: root,
      controls: [{ id: 'lift', name: 'Lift', unit: 'unitless', semantics: 'bounded', defaultValue: 0, limits: { min: 0, max: 1 } }],
      anchors: [
        { id: 'base', objectId: root, position: base },
        { id: 'target', objectId: arm, position: target },
        { id: 'tip', objectId: slider, position: [0, offset, 0] },
      ],
      constraints: [
        { id: 'drive', type: 'directJoint', controlId: 'lift', jointId: arm, multiplier: angle },
        {
          id: 'cylinder', type: 'planarCylinder', frame: { objectId: root, normal: axis },
          baseAnchorId: 'base', targetAnchorId: 'target', tipAnchorId: 'tip',
          swivelJointId: swivel, sliderJointId: slider, barrelAxis: [0, 1, 0],
          lengthOffset: offset, minLength: offset, maxLength: offset + stroke,
          overlapAtZero: 0.55 * l, minOverlap: 0.1 * l,
        },
      ],
      groups: [{ id: 'linkage', name: 'Lift linkage', controlIds: ['lift'], jointIds: [arm, swivel, slider] }],
      poses: [{ id: 'lowered', name: 'Lowered', controls: { lift: 0 } }, { id: 'raised', name: 'Raised', controls: { lift: 1 } }],
      actions: [{ id: 'cycle', name: actionName, duration, groupIds: ['linkage'], endBehavior: 'loop',
        curves: [{ controlId: 'lift', keys: [
          { time: 0, value: 0, easing: 'easeInOut' },
          { time: duration / 2, value: 1, easing: 'easeInOut' },
          { time: duration, value: 0 },
        ] }],
      }],
      clearance: [],
    } });
    return { steps, root, joint: arm, mechanism, swivel, slider, actionName };
  }

  if (recipe.kind === 'hydraulic-cylinder') {
    const { barrelLength: length, barrelDiameter: d, rodDiameter: rod, stroke } = recipe;
    if (rod >= d) throw new Error('Rod diameter must be smaller than the barrel diameter.');
    if (stroke > 0.85 * length) throw new Error('Stroke must not exceed 85% of barrel length.');
    add('renameObject', { id: root, name: 'Hydraulic cylinder' });
    const cap = Math.min(length * 0.1, d * 0.2);
    part('cylinder', root, 'Barrel', [d, length, d], [0, length / 2, 0], accent);
    part('cylinder', root, 'Base cap', [1.1 * d, cap, 1.1 * d], [0, -cap / 2, 0], frame);
    part('torus', root, 'Base eye', [d, d, 0.25 * d], [0, -cap - 0.45 * d, 0], frame);
    part('cylinder', root, 'Gland', [1.1 * d, cap, 1.1 * d], [0, length + cap / 2, 0], frame);
    const slider = joint('Rod extension', 'translate', [0, 1, 0], stroke, [0, length + cap, 0]);
    const hidden = stroke + cap;
    part('cylinder', slider, 'Rod', [rod, hidden + d, rod], [0, (d - hidden) / 2, 0], metal);
    part('torus', slider, 'Rod eye', [d, d, 0.25 * d], [0, 1.45 * d, 0], frame);
    return { steps, root, joint: slider };
  }
  if (recipe.kind === 'wheel') {
    const { diameter, width, rimDiameter: rim, rotationDegrees } = recipe;
    if (rim >= diameter) throw new Error('Rim diameter must be smaller than wheel diameter.');
    add('renameObject', { id: root, name: 'Wheel' });
    const axle = joint('Axle', 'rotate', [0, 0, 1], rotationDegrees * Math.PI / 180, [0, 0, 0]);
    const turn: Quat = [Math.SQRT1_2, 0, 0, Math.SQRT1_2];
    part('cylinder', axle, 'Tire', [diameter, width, diameter], [0, 0, 0], frame, turn);
    for (const side of [-1, 1]) {
      part('cylinder', axle, side < 0 ? 'Inner rim' : 'Outer rim', [rim, width * 0.04, rim],
        [0, 0, side * 0.52 * width], metal, turn);
    }
    part('cylinder', axle, 'Hub', [rim * 0.36, width * 0.08, rim * 0.36], [0, 0, width * 0.58], accent, turn);
    for (let i = 0; i < 5; i++) {
      const angle = i * 2 * Math.PI / 5;
      part('cylinder', axle, `Lug ${i + 1}`, [rim * 0.09, width * 0.05, rim * 0.09],
        [rim * 0.32 * Math.cos(angle), rim * 0.32 * Math.sin(angle), width * 0.565], frame, turn);
    }
    box(axle, 'Rotation marker', [rim * 0.1, rim * 0.04, width * 0.02], [0, rim * 0.43, width * 0.55], accent);
    return { steps, root, joint: axle };
  }

  const w = recipe.width;
  if (recipe.kind === 'hinged-case') {
    const { depth: d, height: h, openDegrees } = recipe;
    const t = Math.min(w, d, h) * 0.08;
    add('renameObject', { id: root, name: 'Hinged case' });
    box(root, 'Base', [w, t, d], [0, t / 2, 0], frame);
    for (const sign of [-1, 1]) {
      box(root, sign < 0 ? 'Left' : 'Right', [t, h - t, d], [sign * (w - t) / 2, (h + t) / 2, 0], frame);
      box(root, sign < 0 ? 'Back' : 'Front', [w - 2 * t, h - t, t], [0, (h + t) / 2, sign * (d - t) / 2], frame);
    }
    const hinge = joint('Lid hinge', 'rotate', [-1, 0, 0], openDegrees * Math.PI / 180, [0, h, -d / 2]);
    box(hinge, 'Lid', [w, t, d], [0, t / 2, d / 2], accent);
    box(hinge, 'Grip', [w * 0.4, t, t], [0, 1.5 * t, d * 0.8], metal);
    return { steps, root, joint: hinge };
  }

  const { length: l, travel } = recipe;
  if (travel > 0.6 * l) throw new Error('Travel must not exceed 60% of rail length.');
  const t = Math.min(w, l) * 0.1;
  add('renameObject', { id: root, name: 'Linear slide' });
  box(root, 'Bed', [l, t, w], [0, t / 2, 0], frame);
  for (const sign of [-1, 1]) {
    box(root, sign < 0 ? 'Rear rail' : 'Front rail', [0.9 * l, t, t], [0, 1.5 * t, sign * w * 0.3], metal);
    box(root, sign < 0 ? 'Left stop' : 'Right stop', [l * 0.05, 2 * t, w], [sign * l * 0.475, 2 * t, 0], frame);
  }
  const slide = joint('Carriage travel', 'translate', [1, 0, 0], travel, [-travel / 2, 2 * t, 0]);
  box(slide, 'Carriage', [l * 0.25, t, w], [0, t / 2, 0], accent);
  box(slide, 'Mounting pad', [l * 0.18, t / 2, w * 0.7], [0, 1.25 * t, 0], metal);
  return { steps, root, joint: slide };
}

export const bracketInput = z.strictObject({
  width: dimension, height: dimension, armWidth: dimension,
  thickness: z.number().min(0.0001).max(1), holeDiameter: z.number().min(0.0001).max(1),
}).refine(p => 2 * p.armWidth <= Math.min(p.width, p.height) && p.holeDiameter < p.armWidth,
  'Both legs must span at least two arm widths and the holes must fit inside each arm.');

export function bracketFeature({ width, height, armWidth: w, thickness, holeDiameter }: z.infer<typeof bracketInput>): CadPrimitive {
  const outline: SketchPoint[] = [[width, 0], [width, w], [w, w], [w, height], [0, height], [0, 0]];
  const r = holeDiameter / 2;
  function bore(id: string, x: number, y: number): CadSketchContour {
    return {
      closed: true, start: [x + r, y],
      segments: [
        { id: `${id}-lower`, kind: 'arc', via: [x, y - r], end: [x - r, y] },
        { id: `${id}-upper`, kind: 'arc', via: [x, y + r], end: [x + r, y] },
      ],
    };
  }
  return {
    kind: 'extrude', depth: thickness,
    sketch: {
      version: 1, closed: true, plane: { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0] },
      start: [0, 0], segments: outline.map((end, i) => ({ id: `edge-${i}`, kind: 'line', end })),
      holes: [bore('horizontal', width - w / 2, w / 2), bore('vertical', w / 2, height - w / 2)],
    },
  };
}

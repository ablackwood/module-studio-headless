import { z } from 'zod';
import { isAbsolute, join, dirname, basename } from 'node:path';
import { intent, type Node } from './schema';
import { mountingPlate, pallet } from './families';
import { vehicle } from './loader';
import { assemble } from './machine';
export const input = z.strictObject({
  intent: z.record(z.string(), z.unknown()),
  output: z.string().min(1).max(3900),
  mesh: z
    .string()
    .regex(/^[a-zA-Z0-9_-]+$/)
    .optional(),
  expectedRevision: z.number().int().nonnegative(),
  correct: z.boolean().optional(),
});
export function plan(request: z.infer<typeof input>) {
  const { output, expectedRevision } = request;
  if (!isAbsolute(output) || !basename(output)) throw Error('Use an absolute output stem');
  const p = intent.parse(request.intent);
  const steps: { tool: string; args: Node }[] = [];
  const corrections: string[] = [];
  const add = (tool: string, args: Node = {}) => steps.push({ tool, args });
  const ref = ($from: string) => ({ $from });
  const path = (label: string) => join(dirname(output), label);
  const filePath = output + '.moduleproj';
  const mesh = path(request.mesh ?? basename(output));
  const preview = (label: string, extra: Node = {}) =>
    add('render_preview', { view: 'sheet', outputPath: path(label + '.png'), ...extra });
  const save = () => {
    add('validate_scene');
    add('save_project_file', { filePath });
  };
  if (p.type === 'plate' || p.type === 'revise') {
    const edit = p.type === 'revise';
    if (edit) {
      if (!isAbsolute(p.source) || p.source === filePath || !Object.keys(p.set).length)
        throw Error('Supply a separate absolute source project and edits');
      add('open_project_file', { filePath: p.source, expectedRevision });
      add('list_objects', { kind: 'mesh' });
      add('inspect_part_parameters', { objectId: ref('1.result.0.id') });
      for (const dryRun of [true, false])
        add('update_part_parameters', {
          objectId: ref('2.result.objectId'),
          expectedRevision: ref('2.revision'),
          set: p.set,
          dryRun,
        });
    } else add('create_plate', { ...mountingPlate(p), expectedRevision });
    add('measure_body', { objectId: ref((edit ? '4' : '0') + '.result.objectId') });
    save();
    if (edit) preview(basename(mesh));
    add('export_stl_file', {
      rootId: ref(edit ? '1.result.0.parentId' : '0.result.exportRootId'),
      outputPath: mesh + '.stl',
    });
  } else {
    let animated = false;
    const duration = p.type === 'pallet' ? 6 : (p.duration ?? (p.type === 'hydraulic-lift' ? 4 : 6));
    if (p.type === 'hydraulic-lift') {
      add('create_mechanical_assembly', {
        recipe: { kind: p.type, armLength: p.armLength, liftDegrees: p.liftDegrees },
        duration,
        expectedRevision,
      });
    } else if (p.type === 'pallet')
      add('create_procedural_assembly', {
        recipe: pallet(p, request.correct ? corrections : undefined),
        duration,
        expectedRevision,
      });
    else {
      const m = p.type === 'wheel-loader' ? vehicle(p) : p;
      for (const b of m.blocks)
        for (const part of b.items)
          if ('axle' in part && (part.width * 2 >= part.diameter || part.width >= part.span)) {
            if (!request.correct) throw Error('Tires must be narrower than their radius');
            const width = Math.min(0.45 * part.diameter, 0.9 * part.span);
            corrections.push(part.axle + ' tire width ' + part.width + ' -> ' + width);
            part.width = width;
          }
      const a = assemble(m);
      animated = a.animated;
      add('create_procedural_assembly', { recipe: a.recipe, library: a.library, duration, expectedRevision });
    }
    save();
    add('open_project_file', { filePath, expectedRevision: ref('0.revision') });
    const lift = p.type === 'hydraulic-lift';
    if (lift) {
      const id = ref('0.result.mechanismId');
      add('describe_mechanism', { id });
      add('validate_mechanism_envelope', { id, controlId: 'lift', min: 0, max: 1, samples: 101 });
      add('preview_mechanism_pose', { id, controls: { lift: 1 } });
      preview('lowered');
      preview('half', { mechanismPose: { id, controls: { lift: 0.5 } } });
    } else preview(basename(output));
    if (lift || animated)
      preview('raised', {
        jointAnimation: { name: lift ? ref('0.result.actionName') : 'Articulation', time: duration / 2 },
      });
    add('export_glb_file', { rootId: ref('0.result.rootId'), outputPath: mesh + '.glb', runtimeRig: lift });
    add('validate_glb_file', { filePath: mesh + '.glb' });
  }
  const paths = steps.flatMap((s) =>
    s.tool === 'save_project_file'
      ? [String(s.args.filePath)]
      : s.args.outputPath
        ? [String(s.args.outputPath)]
        : [],
  );
  if (p.type === 'hydraulic-lift') paths.push(mesh + '.mechanism.json');
  if (new Set(paths).size !== paths.length) throw Error('Duplicate output paths');
  return { steps, corrections, paths };
}

/** Native authoring/export integration. Consumer applications must not import this module. */
import { AnimationClip, InterpolateDiscrete, InterpolateLinear, Object3D, Quaternion, QuaternionKeyframeTrack, VectorKeyframeTrack } from 'three';
import type { Project } from '../model/types';
import { cloneDocument } from '../model/helpers';
import { mechanismObjectIds } from '../model/mechanisms';
import type { BakeOptions, MechanismDefinition, RigDefinition } from '../mechanism/types';
import { compileMechanism } from '../mechanism/validate';
import { solveMechanism } from '../mechanism/solve';
import { bakeMechanismAction } from '../mechanism/sampling';
import { findJointNode } from './rigging';
import { createMechanismSidecar, encodeMechanismSidecar, type MechanismSidecar } from './mechanism';
import { mechanismJointTransform } from './mechanismTransforms';
import type { ExportOptions } from './export';

function projectRig(project: Project, included?: Set<string>, rootId?: string): RigDefinition {
  const objects: RigDefinition['objects'] = Object.create(null);
  for (const object of Object.values(project.objectsById)) {
    if (included && !included.has(object.id)) continue;
    objects[object.id] = {
      id: object.id, parentId: object.id === rootId ? null : object.parentId,
      transform: structuredClone(object.transform),
      ...(object.joint ? { joint: {
        axis: [...object.joint.axis], motion: object.joint.motion,
        limits: { ...object.joint.limits }, restValue: object.joint.restValue,
      } } : {}),
    };
  }
  return { objects };
}

export function mechanismExportSelection(project: Project, rootId: string): { rig: RigDefinition; mechanisms: MechanismDefinition[] } {
  const included = new Set<string>();
  const walk = (id: string) => {
    const object = project.objectsById[id];
    if (!object || !object.exportIncluded) return;
    if (included.has(id)) throw new Error('Cyclic export hierarchy.');
    included.add(id); object.childIds.forEach(walk);
  };
  walk(rootId);
  if (!included.size) throw new Error('Selected export root is missing or excluded.');
  const rig = projectRig(project, included, rootId);
  const mechanisms: MechanismDefinition[] = [];
  for (const definition of Object.values(project.mechanismsById ?? {})) {
    if (!included.has(definition.rootId)) {
      const full = compileMechanism(definition, projectRig(project));
      if (!full.ok) throw new Error(full.diagnostics.map(d => d.message).join('; '));
      if ([...mechanismObjectIds(definition)].some(id => included.has(id))) {
        throw new Error(`Mechanism "${definition.name}" crosses the selected export root. Export its complete root.`);
      }
      continue;
    }
    const result = compileMechanism(definition, rig);
    if (!result.ok) throw new Error(`Incomplete exported mechanism "${definition.name}": ${result.diagnostics.map(d => d.message).join('; ')}`);
    mechanisms.push(structuredClone(definition));
  }
  return { rig, mechanisms };
}

/** Rest is derived once on a detached clone. No authored keys or legacy clips are rewritten. */
export function prepareMechanismExportProject(project: Project, rootId: string): Project {
  const { rig, mechanisms } = mechanismExportSelection(project, rootId);
  if (!Object.keys(project.mechanismsById ?? {}).length) return project;
  const prepared = cloneDocument(project);
  for (const asset of Object.values(prepared.assetsById)) asset.data = new Uint8Array(asset.data);
  prepared.mechanismsById = Object.fromEntries(mechanisms.map(definition => [definition.id, definition]));
  const writers = new Set<string>();
  for (const definition of mechanisms) {
    const compiled = compileMechanism(definition, rig);
    if (!compiled.ok) throw new Error(compiled.diagnostics.map(d => d.message).join('; '));
    const result = solveMechanism(compiled.mechanism, {});
    if (!result.ok) throw new Error(`Invalid default for "${definition.name}": ${result.diagnostics.map(d => d.message).join('; ')}`);
    for (const id of compiled.mechanism.ownedJointIds) {
      if (writers.has(id)) throw new Error(`DUPLICATE_WRITER: Exported mechanisms compete for ${id}.`);
      writers.add(id);
      let restValue = result.jointValues[id];
      const joint = prepared.objectsById[id].joint!;
      if (compiled.mechanism.continuousJointIds.includes(id)) {
        const period = 2 * Math.PI;
        const phase = Math.atan2(Math.sin(restValue), Math.cos(restValue));
        const equivalent = [phase, phase - period, phase + period].find(value => value >= joint.limits.min && value <= joint.limits.max);
        if (equivalent === undefined) throw new Error(`Continuous export rest cannot be represented by joint ${id}'s native limits.`);
        restValue = equivalent;
      }
      if (restValue < joint.limits.min || restValue > joint.limits.max) throw new Error(`Continuous export rest cannot be represented by joint ${id}'s native limits.`);
      joint.restValue = restValue;
    }
  }
  return prepared;
}

export function buildMechanismAnimations(project: Project, scene: Object3D, options: BakeOptions = {}): AnimationClip[] {
  const included = new Set<string>();
  scene.traverse(node => {
    const id: unknown = node.userData.moduleEditor?.objectId;
    if (typeof id === 'string') included.add(id);
    if (node.name.startsWith('joint_') && !node.userData.moduleEditor) included.add(node.name.slice(6));
  });
  const roots = [...included].filter(id => !included.has(project.objectsById[id]?.parentId ?? ''));
  const definitions = Object.values(project.mechanismsById ?? {}).filter(m => included.has(m.rootId));
  if (!definitions.length) return [];
  const rig = projectRig(project, included, roots[0]);
  const exportedObjects = Object.values(project.objectsById).filter(object => included.has(object.id));
  const names = new Set(exportedObjects.flatMap(o => o.joint?.animations?.map(a => a.name) ?? []));
  // Legacy unnamed playback also has an explicit exported clip name.
  if (!names.size && exportedObjects.some(o => o.joint)) names.add('Articulation');
  const clips: AnimationClip[] = [];
  for (const definition of definitions) {
    const compiled = compileMechanism(definition, rig);
    if (!compiled.ok) throw new Error(compiled.diagnostics.map(d => d.message).join('; '));
    for (const action of definition.actions) {
      if (names.has(action.name)) throw new Error(`Animation name collision "${action.name}". Rename the mechanism action or legacy clip.`);
      names.add(action.name);
      const result = bakeMechanismAction(compiled.mechanism, action, options);
      if (!result.ok) throw new Error(`Bake "${action.name}" failed: ${result.diagnostics.map(d => `${d.time === undefined ? '' : `t=${d.time}: `}${d.constraintId ?? ''} ${d.message}`).join('; ')}`);
      const tracks = result.bake.channels.map(channel => {
        const node = findJointNode(scene, channel.jointId), object = rig.objects[channel.jointId];
        if (!node || !object.joint) throw new Error(`Missing baked target ${channel.jointId}.`);
        const values: number[] = [];
        let previous: Quaternion | undefined;
        for (const value of channel.values) {
          const pose = mechanismJointTransform(object.transform, { ...object.joint, continuous: compiled.mechanism.continuousJointIds.includes(channel.jointId) }, value);
          if (object.joint.motion === 'rotate') {
            const quaternion = new Quaternion(...pose.rotation);
            if (previous && previous.dot(quaternion) < 0) quaternion.set(-quaternion.x, -quaternion.y, -quaternion.z, -quaternion.w);
            values.push(...quaternion.toArray()); previous = quaternion;
          } else values.push(...pose.position);
        }
        return object.joint.motion === 'rotate'
          ? new QuaternionKeyframeTrack(`${node.uuid}.quaternion`, channel.times, values, channel.interpolation === 'STEP' ? InterpolateDiscrete : InterpolateLinear)
          : new VectorKeyframeTrack(`${node.uuid}.position`, channel.times, values, channel.interpolation === 'STEP' ? InterpolateDiscrete : InterpolateLinear);
      });
      clips.push(new AnimationClip(action.name, action.duration, tracks));
    }
  }
  return clips;
}

export async function createProjectMechanismSidecar(project: Project, rootId: string, finalGlbBytes: ArrayBuffer, nodeBindings: Readonly<Record<string, number>>): Promise<{ sidecar: MechanismSidecar; bytes: Uint8Array }> {
  const prepared = prepareMechanismExportProject(project, rootId);
  const { rig, mechanisms } = mechanismExportSelection(prepared, rootId);
  if (!mechanisms.length) throw new Error('Runtime rig export requires at least one complete mechanism.');
  if (Object.keys(rig.objects).some(id => prepared.objectsById[id].skin)) {
    throw new Error('UNSUPPORTED_FRAME: Native skinned runtime sidecars are not supported: exported bone bridges and flattened skin meshes require a separate verified rig adapter. Export standard GLB baked clips instead.');
  }
  const sidecar = await createMechanismSidecar(rig, mechanisms, rootId, finalGlbBytes, nodeBindings);
  return { sidecar, bytes: encodeMechanismSidecar(sidecar) };
}

/** Does not perform filesystem writes/downloads; the existing UI owns that explicit policy. */
export async function exportMechanismPair<Report>(
  project: Project, rootId: string,
  exportGlb: (project: Project, rootId: string) => Promise<{ bytes: ArrayBuffer; report: Report; nodeBindings: Readonly<Record<string, number>> }>,
): Promise<{ glbBytes: ArrayBuffer; sidecarBytes: Uint8Array; report: Report; sidecar: MechanismSidecar; artifacts: { glb: { byteLength: number; sha256: string }; sidecar: { byteLength: number; version: number } } }> {
  const prepared = prepareMechanismExportProject(project, rootId);
  const exported = await exportGlb(prepared, rootId);
  const companion = await createProjectMechanismSidecar(prepared, rootId, exported.bytes, exported.nodeBindings);
  return { glbBytes: exported.bytes, sidecarBytes: companion.bytes, report: exported.report, sidecar: companion.sidecar,
    artifacts: { glb: { byteLength: exported.bytes.byteLength, sha256: companion.sidecar.asset.sha256 }, sidecar: { byteLength: companion.bytes.byteLength, version: companion.sidecar.version } } };
}

/** Public paired-export convenience; defer exporter loading to avoid an initialization cycle. */
export async function exportRuntimeRig(project: Project, rootId: string, options: ExportOptions = {}, signal?: AbortSignal) {
  const { exportGlb } = await import('./export');
  const pair = await exportMechanismPair(project, rootId, (prepared, id) => exportGlb(prepared, id, options, signal));
  if (signal?.aborted) throw new Error('CANCELLED: paired export discarded.');
  return pair;
}

import { compileMechanism, decodeMechanismDefinition, outputs } from '../mechanism/validate';
import { solveMechanism } from '../mechanism/solve';
import { bakeMechanismAction as bakeAction, sampleActionControls } from '../mechanism/sampling';
import type { BakeOptions, ControlValues, JointValues, MechanismAction, MechanismAnchor, MechanismConstraint, MechanismControl, MechanismDefinition, MechanismPose, RigDefinition, SolveResult } from '../mechanism/types';
import { cloneDocument, newId, objectById, owns, subtreeIds, unlockedObjectById } from './helpers';
import type { Project, ValidationIssue } from './types';

const solvedRestWrites = new WeakMap<Project, Map<string, number>>();

export function rigDefinition(project: Project): RigDefinition {
  return { objects: Object.fromEntries(Object.values(project.objectsById).map(object =>
    [object.id, { id: object.id, parentId: object.parentId, transform: object.transform, ...(object.joint ? { joint: object.joint } : {}) }])) };
}

export function mechanismById(project: Project, id: string): MechanismDefinition {
  if (!owns(project.mechanismsById, id)) throw new Error(`Unknown mechanism "${id}".`);
  return project.mechanismsById[id];
}

export function compiledMechanism(project: Project, id: string) {
  const result = compileMechanism(mechanismById(project, id), rigDefinition(project));
  if (!result.ok) throw new Error(result.diagnostics.map(d => `${d.code}: ${d.message}`).join('; '));
  return result.mechanism;
}

export function previewMechanism(project: Project, id: string, controls: ControlValues = {}, inputPose: JointValues = {}): SolveResult {
  return solveMechanism(compiledMechanism(project, id), controls, inputPose);
}

export function bakeMechanismAction(project: Project, id: string, actionId: string, options: BakeOptions = {}) {
  const compiled = compiledMechanism(project, id), action = compiled.definition.actions.find(action => action.id === actionId);
  if (!action) throw new Error(`Unknown mechanism action "${actionId}".`);
  return bakeAction(compiled, action, options);
}

function restValue(project: Project, jointId: string, value: number, continuous: boolean): number {
  if (!continuous) return value;
  const limits = objectById(project, jointId).joint!.limits;
  const phase = Math.atan2(Math.sin(value), Math.cos(value));
  for (const candidate of [phase, phase - 2 * Math.PI, phase + 2 * Math.PI]) if (candidate >= limits.min && candidate <= limits.max) return candidate;
  throw new Error(`Continuous default for "${jointId}" has no equivalent angle inside native limits.`);
}

export function mechanismObjectIds(definition: MechanismDefinition): Set<string> {
  const ids = new Set([definition.rootId, ...(definition.externalJointIds ?? [])]);
  definition.anchors.forEach(anchor => ids.add(anchor.objectId));
  definition.groups.forEach(group => group.jointIds.forEach(id => ids.add(id)));
  for (const constraint of definition.constraints) {
    if (constraint.type === 'directJoint' || constraint.type === 'cyclicJoint') ids.add(constraint.jointId);
    else {
      ids.add(constraint.frame.objectId);
      if (constraint.type === 'planarCylinder') { ids.add(constraint.swivelJointId); ids.add(constraint.sliderJointId); }
      else { ids.add(constraint.rockerJointId); ids.add(constraint.linkJointId); }
    }
  }
  definition.clearance.forEach(rule => { ids.add(rule.frame.objectId); ids.add(rule.a.objectId); ids.add(rule.b.objectId); });
  return ids;
}

export function mechanismIssues(project: Project, forExport = false): ValidationIssue[] {
  const issues: ValidationIssue[] = [], writers = new Map<string, string>();
  const decodedDefinitions: MechanismDefinition[] = [];
  if (Object.keys(project.mechanismsById ?? {}).length > 128) return [{ code: 'MECHANISM_LIMIT', message: 'A project supports at most 128 mechanisms.' }];
  const rig = rigDefinition(project);
  for (const [id, raw] of Object.entries(project.mechanismsById ?? {})) {
    const decoded = decodeMechanismDefinition(raw);
    if (!decoded.ok) {
      issues.push(...decoded.diagnostics.map(d => ({ code: d.code, message: d.message, objectId: id })));
      continue;
    }
    const definition = decoded.value, compiled = compileMechanism(definition, rig);
    decodedDefinitions.push(definition);
    const identities = [definition, ...definition.controls, ...definition.anchors, ...definition.constraints,
      ...definition.groups, ...definition.poses, ...definition.actions, ...definition.clearance];
    if (identities.some(entry => !entry.id.trim() || entry.id.length > 100 || ['__proto__', 'constructor', 'prototype'].includes(entry.id))) {
      issues.push({ code: 'INVALID_SHAPE', message: 'Mechanism identities must be safe nonempty strings of at most 100 characters.', objectId: id });
      continue;
    }
    const root = project.objectsById[definition.rootId];
    if (root && root.kind !== 'module' && root.kind !== 'assembly') {
      issues.push({ code: 'MECHANISM_ROOT', message: 'Mechanisms require a module or assembly root.', objectId: definition.rootId });
    }
    if ([definition.controls, definition.anchors, definition.constraints, definition.groups, definition.poses, definition.actions, definition.clearance]
      .some(entries => entries.length > 128) || definition.actions.some(action => action.curves.some(curve => curve.keys.length > 256))) {
      issues.push({ code: 'MECHANISM_LIMIT', message: 'Mechanism entries are limited to 128; control curve keys to 256.', objectId: id });
      continue;
    }
    if (!compiled.ok) {
      issues.push(...compiled.diagnostics.map(d => ({ code: d.code, message: d.message, objectId: d.jointId ?? id })));
      continue;
    }
    const descendants = new Set(subtreeIds(project, definition.rootId));
    for (const reference of mechanismObjectIds(definition)) {
      if (!descendants.has(reference)) issues.push({ code: 'MISSING_BINDING', message: `Mechanism "${id}" has an external object reference "${reference}".`, objectId: reference });
      if (forExport) {
        let object = project.objectsById[reference];
        while (object) {
          if (!object.exportIncluded) { issues.push({ code: 'MISSING_BINDING', message: `Mechanism "${id}" references an export-excluded node.`, objectId: reference }); break; }
          if (object.parentId === null) break;
          object = project.objectsById[object.parentId];
        }
      }
    }
    for (const jointId of compiled.mechanism.ownedJointIds) {
      const previous = writers.get(jointId);
      if (previous) issues.push({ code: 'DUPLICATE_WRITER', message: `Joint "${jointId}" belongs to mechanisms "${previous}" and "${id}".`, objectId: jointId });
      writers.set(jointId, id);
    }
    for (const pose of definition.poses) {
      const result = solveMechanism(compiled.mechanism, pose.controls);
      if (!result.ok) issues.push(...result.diagnostics.map(d => ({ code: d.code, message: `Invalid pose "${pose.name}": ${d.message}`, objectId: d.jointId ?? id })));
    }
    for (const action of definition.actions) {
      const times = [...new Set([0, action.duration, ...action.curves.flatMap(curve => curve.keys.map(key => key.time))])].sort((a, b) => a - b);
      const probes = [...times, ...times.slice(1).map((time, index) => (times[index] + time) / 2)];
      for (const time of probes) {
        const sampled = sampleActionControls(compiled.mechanism, { ...action, endBehavior: 'hold' }, time);
        const result = sampled.ok ? solveMechanism(compiled.mechanism, sampled.controls) : sampled;
        if (!result.ok) {
          issues.push(...result.diagnostics.map(d => ({ code: d.code, message: `Invalid action "${action.name}" at t=${time}: ${d.message}`, objectId: d.jointId ?? id })));
          break;
        }
      }
    }
    const solved = solveMechanism(compiled.mechanism, {});
    if (!solved.ok) issues.push(...solved.diagnostics.map(d => ({ code: d.code, message: `Invalid default: ${d.message}`, objectId: d.jointId ?? id })));
    else for (const [jointId, value] of Object.entries(solved.jointValues)) {
      const continuous = compiled.mechanism.continuousJointIds.includes(jointId);
      const difference = project.objectsById[jointId].joint!.restValue - restValue(project, jointId, value, continuous);
      const error = continuous ? Math.atan2(Math.sin(difference), Math.cos(difference)) : difference;
      if (Math.abs(error) > 1e-8) {
        issues.push({ code: 'MECHANISM_REST', message: `Joint "${jointId}" rest differs from the solved mechanism default. Commit defaults atomically.`, objectId: jointId });
      }
    }
  }
  for (const definition of decodedDefinitions) {
    for (const jointId of definition.externalJointIds ?? []) {
      if (writers.has(jointId)) issues.push({ code: 'DUPLICATE_WRITER', message: `External input "${jointId}" is owned by mechanism "${writers.get(jointId)}".`, objectId: jointId });
    }
  }
  return issues;
}

function editableMechanism(project: Project, id: string): MechanismDefinition {
  const definition = mechanismById(project, id);
  unlockedObjectById(project, definition.rootId);
  return definition;
}

function accept(project: Project, definition: MechanismDefinition): void {
  const decoded = decodeMechanismDefinition(definition);
  if (!decoded.ok) throw new Error(decoded.diagnostics.map(d => `${d.code}: ${d.message}`).join('; '));
  const root = unlockedObjectById(project, decoded.value.rootId);
  if (root.kind !== 'module' && root.kind !== 'assembly') throw new Error('Mechanisms require a module or assembly root.');
  const identities = [decoded.value, ...decoded.value.controls, ...decoded.value.anchors, ...decoded.value.constraints,
    ...decoded.value.groups, ...decoded.value.poses, ...decoded.value.actions, ...decoded.value.clearance];
  if (identities.some(entry => !entry.id.trim() || entry.id.length > 100 || ['__proto__', 'constructor', 'prototype'].includes(entry.id))) {
    throw new Error('INVALID_SHAPE: Mechanism identities must be safe nonempty strings of at most 100 characters.');
  }
  const compiled = compileMechanism(decoded.value, rigDefinition(project));
  if (!compiled.ok) throw new Error(compiled.diagnostics.map(d => `${d.code}: ${d.message}`).join('; '));
  const solved = solveMechanism(compiled.mechanism, {});
  if (!solved.ok) throw new Error(solved.diagnostics.map(d => `${d.code}: ${d.message}`).join('; '));
  const staged = cloneDocument(project);
  staged.mechanismsById[definition.id] = cloneDocument(decoded.value);
  for (const [id, value] of Object.entries(solved.jointValues)) {
    unlockedObjectById(project, id);
    staged.objectsById[id].joint!.restValue = restValue(project, id, value, compiled.mechanism.continuousJointIds.includes(id));
  }
  const issues = mechanismIssues(staged);
  if (issues.length) throw new Error(issues.map(issue => `${issue.code}: ${issue.message}`).join('; '));
  project.mechanismsById = staged.mechanismsById;
  const authorized = solvedRestWrites.get(project) ?? new Map<string, number>();
  for (const id of Object.keys(solved.jointValues)) {
    const value = staged.objectsById[id].joint!.restValue;
    project.objectsById[id].joint!.restValue = value;
    authorized.set(id, value);
  }
  solvedRestWrites.set(project, authorized);
}

export function createMechanism(project: Project, definition: MechanismDefinition): string {
  if (owns(project.mechanismsById, definition.id)) throw new Error(`Mechanism "${definition.id}" already exists.`);
  const root = unlockedObjectById(project, definition.rootId);
  if (root.kind !== 'module' && root.kind !== 'assembly') throw new Error('Mechanisms require a module or assembly root.');
  accept(project, definition);
  return definition.id;
}
export function updateMechanism(project: Project, id: string, definition: MechanismDefinition): void {
  editableMechanism(project, id);
  if (definition.id !== id) throw new Error('Mechanism identity cannot change.');
  accept(project, definition);
}
export function deleteMechanism(project: Project, id: string): void {
  editableMechanism(project, id);
  delete project.mechanismsById[id];
}
export function detachMechanismJoint(project: Project, id: string, jointId: string): string[] {
  const definition = cloneDocument(editableMechanism(project, id));
  const compiled = compiledMechanism(project, id);
  if (!compiled.ownedJointIds.includes(jointId)) throw new Error(`Joint "${jointId}" is not owned by this mechanism.`);
  const removed = definition.constraints.filter(constraint => outputs(constraint).includes(jointId));
  const detached = new Set(removed.flatMap(outputs));
  definition.constraints = definition.constraints.filter(constraint => !removed.includes(constraint));
  definition.groups.forEach(group => { group.jointIds = group.jointIds.filter(id => !detached.has(id)); });
  const emptyGroups = definition.groups.filter(group => !group.jointIds.length);
  const removedGroups = new Set(emptyGroups.map(group => group.id)), removedControls = new Set(emptyGroups.flatMap(group => group.controlIds));
  definition.groups = definition.groups.filter(group => !removedGroups.has(group.id));
  definition.actions = definition.actions.flatMap(action => {
    const groupIds = action.groupIds.filter(id => !removedGroups.has(id));
    if (!groupIds.length && action.groupIds.some(id => removedGroups.has(id))) return [];
    return [{ ...action, groupIds, curves: action.curves.filter(curve => !removedControls.has(curve.controlId)) }];
  });
  accept(project, definition);
  return [...detached];
}
export function setMechanismDefaults(project: Project, id: string, controls: ControlValues): void {
  const definition = cloneDocument(editableMechanism(project, id));
  const solved = previewMechanism(project, id, controls);
  if (!solved.ok) throw new Error(solved.diagnostics.map(d => `${d.code}: ${d.message}`).join('; '));
  definition.controls.forEach(control => { control.defaultValue = solved.controls[control.id]; });
  accept(project, definition);
}

export const setMechanismControls = setMechanismDefaults;

function editEntry<K extends 'controls' | 'anchors' | 'constraints' | 'poses' | 'actions'>(project: Project, id: string,
  key: K, entry: MechanismDefinition[K][number]): void {
  const definition = cloneDocument(editableMechanism(project, id));
  const entries = definition[key] as { id: string }[], index = entries.findIndex(value => value.id === entry.id);
  if (index === -1) entries.push(cloneDocument(entry)); else entries[index] = cloneDocument(entry);
  accept(project, definition);
}
export const setMechanismControl = (p: Project, id: string, entry: MechanismControl): void => editEntry(p, id, 'controls', entry);
export const setMechanismAnchor = (p: Project, id: string, entry: MechanismAnchor): void => editEntry(p, id, 'anchors', entry);
export const setMechanismConstraint = (p: Project, id: string, entry: MechanismConstraint): void => editEntry(p, id, 'constraints', entry);
export const setMechanismPose = (p: Project, id: string, entry: MechanismPose): void => editEntry(p, id, 'poses', entry);
export const setMechanismAction = (p: Project, id: string, entry: MechanismAction): void => editEntry(p, id, 'actions', entry);
export function removeMechanismEntry(project: Project, id: string, kind: 'controls' | 'anchors' | 'constraints' | 'poses' | 'actions', entryId: string): void {
  const definition = cloneDocument(editableMechanism(project, id));
  if (!definition[kind].some(entry => entry.id === entryId)) throw new Error(`Unknown ${kind} entry "${entryId}".`);
  Object.assign(definition, { [kind]: definition[kind].filter(entry => entry.id !== entryId) });
  accept(project, definition);
}

export function protectMechanismJoint(project: Project, jointId: string): void {
  for (const definition of Object.values(project.mechanismsById ?? {})) {
    const compiled = compiledMechanism(project, definition.id);
    if (compiled.ownedJointIds.includes(jointId)) throw new Error(`Joint "${jointId}" is solver-owned. Edit its mechanism or explicitly detach/delete the mechanism first.`);
  }

}

function geometryShape(project: Project, sourceId: string): unknown {
  const source = project.geometrySourcesById[sourceId];
  if (!source) return null;
  if (source.type === 'primitive') {
    const { id: _id, ...shape } = source;
    return shape;
  }
  if (source.type === 'cad') return { type: 'cad', brep: source.brep };
  if (source.type === 'editableMesh' || source.type === 'solidBoolean') {
    const mesh = source.type === 'editableMesh' ? source : source.evaluated;
    const vertices = new Map(mesh.vertices.map((vertex, index) => [vertex.id, index]));
    return { type: 'editableMesh', vertices: mesh.vertices.map(vertex => vertex.position),
      faces: mesh.faces.map(face => face.vertexIds.map(id => vertices.get(id))) };
  }
  return { type: source.type, operation: source.operation, cutterTransform: source.cutterTransform,
    base: geometryShape(project, source.baseSourceId), cutter: geometryShape(project, source.cutterSourceId) };
}

function clearanceGeometry(project: Project, objectId: string): string {
  return JSON.stringify(subtreeIds(project, objectId).map(id => {
    const object = objectById(project, id);
    return { id, parentId: object.parentId, transform: id === objectId ? undefined : object.transform,
      geometry: object.sourceId ? geometryShape(project, object.sourceId) : null };
  }));
}

export function protectMechanismBindings(previous: Project, next: Project): void {
  for (const definition of Object.values(previous.mechanismsById)) {
    const retained = next.mechanismsById[definition.id];
    if (!retained) continue;
    for (const rule of definition.clearance) {
      const nextRule = retained.clearance.find(candidate => candidate.id === rule.id);
      if (!nextRule) continue;
      for (const side of ['a', 'b'] as const) {
        if (JSON.stringify(rule[side]) !== JSON.stringify(nextRule[side])) continue;
        if (clearanceGeometry(previous, rule[side].objectId) !== clearanceGeometry(next, nextRule[side].objectId)) {
          throw new Error(`Clearance "${rule.id}" geometry changed for "${rule[side].objectId}". Explicitly recalibrate its profile or detach the clearance/mechanism before changing geometry.`);
        }
      }
    }
    for (const reference of mechanismObjectIds(retained)) {
      let object = next.objectsById[reference];
      while (object) {
        if (previous.objectsById[object.id]?.exportIncluded && !object.exportIncluded) {
          throw new Error(`Mechanism "${definition.name}" depends on "${object.id}". Explicitly detach before excluding its dependency from export.`);
        }
        if (object.parentId === null) break;
        object = next.objectsById[object.parentId];
      }
    }
    const retainedOwned = new Set(compiledMechanism(next, retained.id).ownedJointIds);
    for (const id of compiledMechanism(previous, definition.id).ownedJointIds) {
      if (!retainedOwned.has(id)) continue;
      const oldJoint = previous.objectsById[id]?.joint, newJoint = next.objectsById[id]?.joint;
      const { restValue: _oldRest, ...oldSettings } = oldJoint!;
      const { restValue: _newRest, ...newSettings } = newJoint!;
      const changedRest = oldJoint!.restValue !== newJoint!.restValue;
      const authorizedRest = solvedRestWrites.get(next)?.get(id) === newJoint!.restValue;
      if (JSON.stringify(oldSettings) !== JSON.stringify(newSettings) || (changedRest && !authorizedRest)) {
        throw new Error(`Joint "${id}" is solver-owned. Edit its mechanism or explicitly detach it before raw joint authoring.`);
      }
    }
  }
}

export function closedMechanisms(project: Project, objects: Set<string>): MechanismDefinition[] {
  const result: MechanismDefinition[] = [];
  for (const definition of Object.values(project.mechanismsById ?? {})) {
    const references = [...mechanismObjectIds(definition)];
    if (!references.some(id => objects.has(id))) continue;
    if (references.some(id => !objects.has(id))) throw new Error(`Partial mechanism "${definition.name}" edit is blocked. Include its complete dependency subtree or explicitly detach it first.`);
    result.push(definition);
  }
  return result;
}

export function remapMechanism(definition: MechanismDefinition, objects: Map<string, string>, fresh = newId): MechanismDefinition {
  const copy = cloneDocument(definition);
  const ids = new Map([definition.id, ...definition.controls.map(x => x.id), ...definition.anchors.map(x => x.id),
    ...definition.constraints.map(x => x.id), ...definition.groups.map(x => x.id), ...definition.poses.map(x => x.id),
    ...definition.actions.map(x => x.id), ...definition.clearance.map(x => x.id)].map(id => [id, fresh()]));
  const local = (id: string) => ids.get(id)!;
  const node = (id: string) => { const value = objects.get(id); if (!value) throw new Error(`External mechanism reference "${id}".`); return value; };
  copy.id = local(copy.id); copy.rootId = node(copy.rootId);
  copy.externalJointIds = copy.externalJointIds?.map(node);
  copy.controls.forEach(control => { control.id = local(control.id); });
  copy.anchors.forEach(anchor => { anchor.id = local(anchor.id); anchor.objectId = node(anchor.objectId); });
  copy.constraints.forEach(constraint => {
    constraint.id = local(constraint.id);
    if (constraint.type === 'directJoint' || constraint.type === 'cyclicJoint') { constraint.controlId = local(constraint.controlId); constraint.jointId = node(constraint.jointId); }
    else {
      constraint.frame.objectId = node(constraint.frame.objectId); constraint.targetAnchorId = local(constraint.targetAnchorId);
      if (constraint.type === 'planarCylinder') {
        constraint.baseAnchorId = local(constraint.baseAnchorId); constraint.tipAnchorId = local(constraint.tipAnchorId);
        constraint.swivelJointId = node(constraint.swivelJointId); constraint.sliderJointId = node(constraint.sliderJointId);
      } else {
        constraint.centerAnchorId = local(constraint.centerAnchorId); constraint.rockerEndAnchorId = local(constraint.rockerEndAnchorId);
        constraint.linkEndAnchorId = local(constraint.linkEndAnchorId); constraint.rockerJointId = node(constraint.rockerJointId); constraint.linkJointId = node(constraint.linkJointId);
      }
    }
  });
  copy.groups.forEach(group => { group.id = local(group.id); group.controlIds = group.controlIds.map(local); group.jointIds = group.jointIds.map(node); });
  copy.poses.forEach(pose => { pose.id = local(pose.id); pose.controls = Object.fromEntries(Object.entries(pose.controls).map(([id, value]) => [local(id), value])); });
  copy.actions.forEach(action => { action.id = local(action.id); action.groupIds = action.groupIds.map(local); action.curves.forEach(curve => { curve.controlId = local(curve.controlId); }); });
  copy.clearance.forEach(rule => { rule.id = local(rule.id); rule.frame.objectId = node(rule.frame.objectId); rule.a.objectId = node(rule.a.objectId); rule.b.objectId = node(rule.b.objectId); });
  return copy;
}

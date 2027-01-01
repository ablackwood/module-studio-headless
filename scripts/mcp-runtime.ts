import {vehicleSidecar} from '../src/vehicle/package';
import type {Profile} from '../src/vehicle/compiler';
import {runRecipe} from '../src/engineering/recipe';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, extname, isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateBytes } from 'gltf-validator';
import { AnimationMixer, LoopOnce } from 'three';
import { buildJointAnimation, findJointNode } from '../src/io/rigging';
import { compiledMechanism } from '../src/model/mechanisms';
import { solveMechanism } from '../src/mechanism/solve';
import { mechanismJointTransform } from '../src/io/mechanismTransforms';
import type { MechanicalRecipe } from '../src/agent/mechanicalRecipes';
import { AgentSession } from '../src/agent/api';
import { assessQuality, refinementOptions, type QualityTargets } from '../src/agent/modelQuality';
import { dispatchEditorCall } from '../src/agent/bridgeCommands';
import type { EditorMethod } from '../src/agent/bridgeProtocol';
import { buildExportScene, disposeObjectResources, exportGlb, inspectGlb, readExportOptions, type ExportOptions, type ExportReport } from '../src/io/export';
import { buildMechanismAnimations, exportRuntimeRig, prepareMechanismExportProject } from '../src/io/mechanismExport';
import { renderPreview, type PreviewLighting, type PreviewView } from '../src/io/preview';
import { decodeProject, encodeProject } from '../src/io/project';
import { exportStl, type StlExportReport } from '../src/io/stlExport';
import { createExampleProject, createProject } from '../src/model/document';
import { EditorStore } from '../src/model/store';
import type { Project } from '../src/model/types';
import { registerHeadlessNodeKernels } from './headless-kernels';

const studioRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const exportsDir = resolve(studioRoot, 'exports');
export function assertSafeOutputPath(
  filePath: string,
  expectedExtension: '.moduleproj' | '.glb' | '.stl' | '.png' | '.html' | '.studio-session' | '.json',
  allowExportsOverwrite = false,
): string {
  if (!filePath || !isAbsolute(filePath)) {
    throw new Error(`Output path must be an absolute local path ending in ${expectedExtension}.`);
  }
  const resolved = resolve(filePath);
  if (extname(resolved).toLowerCase() !== expectedExtension) {
    throw new Error(`Output path "${resolved}" must end with ${expectedExtension}.`);
  }
  if (!allowExportsOverwrite) {
    const rel = relative(exportsDir, resolved);
    if ((rel === '' || (!rel.startsWith('..') && !isAbsolute(rel)))) {
      throw new Error(
        `Refusing to write inside protected baseline directory "${exportsDir}". Save under a separate output path or pass allowExportsOverwrite: true.`,
      );
    }
  }
  return resolved;
}

export class StudioRuntime {
  private readonly store = new EditorStore(createProject());
  private readonly api = new AgentSession(this.store);
  private currentFilePath: string | null = null;

  constructor() {
    registerHeadlessNodeKernels();
  }

  readonly request = async (method: EditorMethod, params: Record<string, unknown>, signal?: AbortSignal) => {
    signal?.throwIfAborted();
    if (signal && (method === 'createParametricPart' || method === 'updatePartParameters')) {
      const requestId = crypto.randomUUID();
      const abort = () => this.api.cancelOperation(requestId);
      signal.addEventListener('abort', abort, { once: true });
      try { return await dispatchEditorCall(this.api, method, { ...params, requestId }); }
      finally { signal.removeEventListener('abort', abort); }
    }
    return dispatchEditorCall(this.api, method, params);
  };

  private readActiveProject() {
    const snap = this.api.getProject();
    if (!snap.ok) throw new Error(snap.error);
    return { project: snap.result, revision: snap.revision, activeMode: 'headless' as const };
  }

  private writeActiveProject(project: Project, expectedRevision = this.store.getSnapshot().revision) {
    const result = this.api.replaceProject(project, expectedRevision);
    if (!result.ok) throw new Error(result.error);
    return { revision: result.revision, activeMode: 'headless' as const };
  }

  /** Immutable, structurally shared snapshot. Generation changes on project replacement. */
  agentSnapshot() {
    const { project, revision } = this.store.getSnapshot();
    return { project, revision, generation: this.store.documentGeneration };
  }

  restoreSession(project: Project, expectedRevision: number) {
    const { revision } = this.writeActiveProject(project, expectedRevision);
    this.currentFilePath = null;
    return revision;
  }

  async getSessionStatus() {
    const { project, revision } = this.store.getSnapshot();
    const objects = Object.values(project.objectsById);
    return {
      activeMode: 'headless', currentFilePath: this.currentFilePath,
      projectId: project.id, projectName: project.name, revision,
      objectCount: objects.length, boneCount: objects.filter(o => o.kind === 'bone').length,
      characterClipCount: Object.keys(project.characterClipsById ?? {}).length,
    };
  }

  async newProject(options: {
    name?: string;
    template?: 'empty' | 'example';
    expectedRevision?: number;
  } = {}): Promise<{ projectId: string; name: string; revision: number; activeMode: 'headless' }> {
    const project = options.template === 'example' ? createExampleProject() : createProject();
    if (options.name?.trim()) project.name = options.name.trim();
    const { revision, activeMode } = await this.writeActiveProject(project, options.expectedRevision);
    this.currentFilePath = null;
    return { projectId: project.id, name: project.name, revision, activeMode };
  }

  async openProjectFile(options: {
    filePath: string;
    expectedRevision?: number;
  }): Promise<{ filePath: string; projectId: string; name: string; schemaVersion: number; revision: number; activeMode: 'headless' }> {
    if (!options.filePath || !isAbsolute(options.filePath) || extname(options.filePath).toLowerCase() !== '.moduleproj') {
      throw new Error('filePath must be an absolute path to a .moduleproj file.');
    }
    const resolved = resolve(options.filePath);
    const expectedRevision = options.expectedRevision ?? this.store.getSnapshot().revision;
    const bytes = new Uint8Array(await readFile(resolved));
    const project = await decodeProject(bytes);
    const { revision, activeMode } = this.writeActiveProject(project, expectedRevision);
    this.currentFilePath = resolved;
    return {
      filePath: resolved,
      projectId: project.id,
      name: project.name,
      schemaVersion: project.schemaVersion,
      revision,
      activeMode,
    };
  }

  async saveProjectFile(options: {
    filePath?: string;
    allowExportsOverwrite?: boolean;
  } = {}): Promise<{ filePath: string; bytes: number; revision: number; activeMode: 'headless' }> {
    const targetPath = options.filePath ?? this.currentFilePath;
    if (!targetPath) {
      throw new Error('Supply an absolute .moduleproj filePath to save the project.');
    }
    const resolved = assertSafeOutputPath(targetPath, '.moduleproj', options.allowExportsOverwrite);
    const { project, revision, activeMode } = await this.readActiveProject();
    const bytes = await encodeProject(project);
    await mkdir(dirname(resolved), { recursive: true });
    await writeFile(resolved, bytes);
    this.currentFilePath = resolved;
    return { filePath: resolved, bytes: bytes.byteLength, revision, activeMode };
  }

  buildRecipe(input: Parameters<typeof runRecipe>[1], revision:number, dryRun?:boolean, signal?:AbortSignal) {
    return runRecipe(this.store,input,revision,dryRun,signal);
  }
  createAssembly(recipe: MechanicalRecipe, duration: number, expectedRevision: number, parentId?: string, replaceRoot?:string) {
    const { script, result } = this.api.runAssembly(recipe, duration, expectedRevision, parentId,replaceRoot);
    if (!result.ok) return result;
    const id = (ref: { $result: number }) => {
      const value = result.result.results[ref.$result];
      if (typeof value !== 'string') throw new Error('Missing assembly ID.');
      return value;
    };
    const linked = script.mechanism ? {
      mechanismId: id(script.mechanism), swivelJointId: id(script.swivel), sliderJointId: id(script.slider),
      controlId: 'lift', actionId: 'cycle', actionName: script.actionName,
    } : {};
    return { ...result, result: { rootId: id(script.root), jointId: script.joint && id(script.joint),
      jointIds: script.joints && Object.fromEntries(Array.from(script.joints, ([key, ref]) => [key, id(ref)])), duration, ...linked } };
  }

  async preview(options: PreviewLighting & {
    rootId?: string; outputPath?: string; view?: PreviewView; size?: number; transparent?: boolean;
    jointAnimation?: { name: string; time: number };
    mechanismPose?: { id: string; controls: Record<string, number> };
  }) {
    const { project, revision } = this.readActiveProject();
    const roots = project.rootObjectIds.filter(id => {
      const obj = project.objectsById[id];
      return obj.exportIncluded && (obj.kind === 'module' || obj.kind === 'assembly');
    });
    const rootId = options.rootId ?? (roots.length === 1 ? roots[0] : undefined);
    if (!rootId) throw new Error(`Specify a module or assembly rootId. Exportable roots: ${roots.join(', ') || 'none'}.`);
    const outputPath = options.outputPath === undefined ? undefined : assertSafeOutputPath(options.outputPath, '.png');
    const { view = 'iso', size = 768, shading = 'smooth', shadows = shading === 'smooth' } = options;
    if (options.mechanismPose && options.jointAnimation) throw new Error('Choose mechanismPose or jointAnimation, not both.');
    const prepared = prepareMechanismExportProject(project, rootId);
    const scene = await buildExportScene(prepared, rootId);
    try {
      const { jointAnimation: pose, mechanismPose } = options;
      if (mechanismPose) {
        const mechanism = compiledMechanism(prepared, mechanismPose.id);
        const solved = solveMechanism(mechanism, mechanismPose.controls);
        if (!solved.ok) throw new Error(solved.diagnostics.map(d => `${d.code}: ${d.message}`).join('; '));
        for (const id of mechanism.ownedJointIds) {
          const node = findJointNode(scene, id);
          const object = mechanism.rig.objects[id];
          if (!node || !object.joint) throw new Error(`Missing linked joint ${id}.`);
          const transform = mechanismJointTransform(object.transform, {
            ...object.joint, continuous: mechanism.continuousJointIds.includes(id),
          }, solved.jointValues[id]);
          node.position.fromArray(transform.position);
          node.quaternion.fromArray(transform.rotation);
        }
      }
      if (pose) {
        const clips = [...buildJointAnimation(prepared, scene), ...buildMechanismAnimations(prepared, scene)];
        const clip = clips.find(item => item.name === pose.name);
        if (!clip) throw new Error(`Unknown joint clip. Available: ${clips.map(item => item.name).join(', ') || 'none'}.`);
        if (pose.time > clip.duration) throw new Error(`Time exceeds joint clip duration of ${clip.duration} seconds.`);
        const mixer = new AnimationMixer(scene);
        const action = mixer.clipAction(clip).setLoop(LoopOnce, 1);
        action.clampWhenFinished = true;
        action.play();
        mixer.setTime(pose.time);
      }
      const png = renderPreview(scene, view, size, options.transparent, { shading, shadows });
      if (outputPath) {
        await mkdir(dirname(outputPath), { recursive: true });
        await writeFile(outputPath, png);
      }
      return { png, metadata: { rootId, revision, view, size, shading, shadows, jointAnimation: pose, mechanismPose, outputPath, bytes: png.length } };
    } finally {
      disposeObjectResources(scene);
    }
  }

  async modelQuality(rootId: string, targets: QualityTargets, outputPath?: string, runtimeRig = false) {
    const path = outputPath === undefined ? undefined : assertSafeOutputPath(outputPath, '.glb');
    const { project, revision } = this.readActiveProject();
    const attempts = [];
    const candidates: ExportOptions[] = [{}];
    for (const options of candidates) {
      const exported = runtimeRig ? await exportRuntimeRig(project, rootId, options) : await exportGlb(project, rootId, options);
      const bytes = 'glbBytes' in exported ? exported.glbBytes : exported.bytes;
      const { report } = exported;
      const { issues } = await validateBytes(new Uint8Array(bytes), { maxIssues: 100 });
      const assessment = assessQuality(report, issues, targets, options);
      attempts.push({ ...assessment, diagnostics: issues.messages.filter(m => m.severity <= 1).slice(0, 10) });
      if (!path || assessment.passed) {
        if (path) {
          await mkdir(dirname(path), { recursive: true });
          await writeFile(path, new Uint8Array(bytes));
          if ('sidecarBytes' in exported) await writeFile(path.replace(/\.glb$/i, '.mechanism.json'), exported.sidecarBytes);
        }
        return { revision, rootId, targets, passed: assessment.passed, attempts, outputPath: path };
      }
      if (attempts.length === 1) candidates.push(...refinementOptions(assessment, targets));
    }
    return { revision, rootId, targets, passed: false, attempts };
  }

  async exportGlbFile(options: {
    rootId: string;
    outputPath: string;
    options?: ExportOptions;
    runtimeRig?: boolean;
    vehicle?: Profile;
    allowExportsOverwrite?: boolean;
  }): Promise<{
    outputPath: string;
    sidecarPath?: string;
    vehiclePath?: string;
    report: ExportReport;
    khronos: { numErrors: number; numWarnings: number; messages: unknown[] };
    activeMode: 'headless';
  }> {
    const resolvedGlb = assertSafeOutputPath(options.outputPath, '.glb', options.allowExportsOverwrite);
    const vehiclePath=options.vehicle?assertSafeOutputPath(resolvedGlb.replace(/\.glb$/i,'.vehicle.json'),'.json',options.allowExportsOverwrite):undefined;
    const exportOpts = readExportOptions(options.options ?? {});
    const { project, activeMode } = await this.readActiveProject();
    await mkdir(dirname(resolvedGlb), { recursive: true });

    let glbBytes: Uint8Array;
    let report: ExportReport;
    let sidecarPath: string | undefined;

    if (options.runtimeRig) {
      const paired = await exportRuntimeRig(project, options.rootId, exportOpts);
      glbBytes = new Uint8Array(paired.glbBytes);
      report = paired.report;
      sidecarPath = resolvedGlb.replace(/\.glb$/i, '.mechanism.json');
      await writeFile(resolvedGlb, glbBytes);
      await writeFile(sidecarPath, paired.sidecarBytes);
    } else {
      const exported = await exportGlb(project, options.rootId, exportOpts);
      glbBytes = new Uint8Array(exported.bytes);
      report = exported.report;
      await writeFile(resolvedGlb, glbBytes);
    }

    const validation = await validateBytes(glbBytes, { maxIssues: 100 });
    if(vehiclePath&&options.vehicle){
      if(validation.issues.numErrors)throw Error('Cannot bind invalid GLB')
      await writeFile(vehiclePath,JSON.stringify(await vehicleSidecar(options.vehicle,Uint8Array.from(glbBytes).buffer)))
    }
    return {
      ...(vehiclePath?{vehiclePath}:{}),
      outputPath: resolvedGlb,
      ...(sidecarPath ? { sidecarPath } : {}),
      report,
      khronos: {
        numErrors: validation.issues.numErrors,
        numWarnings: validation.issues.numWarnings,
        messages: validation.issues.messages,
      },
      activeMode,
    };
  }

  async exportStlFile(options: {
    rootId: string;
    outputPath: string;
    allowExportsOverwrite?: boolean;
  }): Promise<{ outputPath: string; report: StlExportReport; activeMode: 'headless' }> {
    const resolvedStl = assertSafeOutputPath(options.outputPath, '.stl', options.allowExportsOverwrite);
    const { project, activeMode } = await this.readActiveProject();
    const exported = await exportStl(project, options.rootId);
    await mkdir(dirname(resolvedStl), { recursive: true });
    await writeFile(resolvedStl, new Uint8Array(exported.bytes));
    return { outputPath: resolvedStl, report: exported.report, activeMode };
  }

  async validateGlbFile(options: { filePath: string }) {
    if (!options.filePath || !isAbsolute(options.filePath) || extname(options.filePath).toLowerCase() !== '.glb') {
      throw new Error('filePath must be an absolute path to a .glb file.');
    }
    const resolved = resolve(options.filePath);
    const fileBytes = new Uint8Array(await readFile(resolved));
    const buffer = fileBytes.buffer.slice(fileBytes.byteOffset, fileBytes.byteOffset + fileBytes.byteLength);
    const gltfJson = inspectGlb(buffer) as {
      nodes?: { name?: string; skin?: number; mesh?: number; extras?: Record<string, unknown> }[];
      skins?: { joints: number[]; skeleton?: number }[];
      meshes?: { name?: string; primitives: { attributes: Record<string, number> }[] }[];
      animations?: { name?: string; channels?: unknown[]; extras?: Record<string, unknown> }[];
    };
    const khronos = await validateBytes(fileBytes, { maxIssues: 100 });
    const nodes = gltfJson.nodes ?? [];
    return {
      filePath: resolved,
      byteLength: fileBytes.byteLength,
      valid: khronos.issues.numErrors === 0,
      numErrors: khronos.issues.numErrors,
      numWarnings: khronos.issues.numWarnings,
      issues: khronos.issues.messages,
      skins: (gltfJson.skins ?? []).map(s => ({
        boneCount: s.joints.length,
        skeletonRootName: s.skeleton !== undefined ? nodes[s.skeleton]?.name ?? null : null,
        jointNames: s.joints.map(idx => nodes[idx]?.name ?? `node_${idx}`),
      })),
      meshes: (gltfJson.meshes ?? []).map(m => ({
        name: m.name ?? null,
        primitiveCount: m.primitives.length,
        attributes: [...new Set(m.primitives.flatMap(p => Object.keys(p.attributes)))],
      })),
      animations: (gltfJson.animations ?? []).map(a => ({
        name: a.name ?? null,
        channelCount: a.channels?.length ?? 0,
        extras: a.extras ?? null,
      })),
    };
  }
}

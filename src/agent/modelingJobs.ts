import { Box3, Ray, Vector3 } from 'three';
import type { Project } from '../model/types';
import type { EditorStore } from '../model/store';
import { createMaterial, createObject, insertObject, subtreeIds } from '../model/helpers';
import { addPreset, generatePointGrid, reparentObject } from '../model/commands';
import { updateConnectorHousing } from '../model/connectorHousing';
import { commitPreparedCadOperation, prepareCad, type PreparedCad } from '../model/cad';
import { geometryStats, compileGeometry } from '../geometry/compile';
import { fingerprint } from '../solid/source';
import { saveAutosave } from '../io/autosave';
import { validateProject } from '../model/document';
import { packageDocument } from '../io/projectBudgets';
import { readModelingPlan, modelingPlanCost, effectiveModelingBudget, type ModelingPlan } from './modelingPlan';
import { createModelingMesh, isModelingMeshFeature } from './modelingMesh';

export type JobState = 'pending' | 'running' | 'paused' | 'conflict' | 'failed' | 'partial' | 'complete' | 'cancelled';
export interface ModelingJob {
  plan: ModelingPlan; planHash: string; projectId: string; baseline: string; expectedRevision: number;
  state: JobState; active?: string; issues: string[]; omitted: string[];
  documentCommitted: boolean; checkpoint: boolean; renderOpportunity: boolean; started: boolean;
  exportReport?: unknown; exportPlanId?: string; updatedAt: number;
  acknowledgedReceipts?: Record<string, { objectId: string; sourceId?: string }>;
  budgetBlock?: { checkpoint: string; failures: string[] };
  exportChecks?: { checkpoint: string; revision: number; triangles: number; bytes: number; drawCalls: number; materials: number }[];
  exportRevision?: number;
}
export interface JobStorage { read(): ModelingJob[]; write(jobs: ModelingJob[]): void }
const storageKey = 'module-studio-modeling-jobs-v1';
export const browserJobStorage: JobStorage = {
  read: () => typeof localStorage === 'undefined' ? [] : JSON.parse(localStorage.getItem(storageKey) ?? '[]'),
  write: jobs => {
    if (typeof localStorage === 'undefined') throw new Error('Job storage unavailable; no durable job was started.');
    localStorage.setItem(storageKey, JSON.stringify(jobs));
  },
};
export function sceneFingerprint(project: Project): string {
  const { modelingJobs: _links, ...scene } = packageDocument(project).document as Project;
  // Native reopen re-evaluates CAD display meshes; roundoff is not an authored edit.
  // Immutable BREP/history, topology and source IDs remain the authoritative identity.
  const geometrySourcesById = Object.fromEntries(Object.entries(scene.geometrySourcesById).map(([id, source]) => {
    if (source.type !== 'cad') return [id, source];
    const { display: _display, ...native } = source;
    return [id, native];
  }));
  return fingerprint([{ ...scene, geometrySourcesById }, Object.values(project.assetsById).map(asset => fingerprint(asset.data))]);
}
const frameOpportunity = () => new Promise<void>(resolve => {
  if (typeof requestAnimationFrame === 'undefined') { resolve(); return; }
  requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
});
type Preparation = typeof prepareCad;
type Step = { key: string; instanceId?: string; operation?: ModelingPlan['definitions'][number]['operations'][number];
  connector?: ModelingPlan['connectors'][number] };

export class ModelingJobs {
  private jobs: ModelingJob[] = [];
  private listeners = new Set<() => void>();
  private flight: Promise<void> | null = null;
  private controller?: AbortController;
  private control?: 'paused' | 'cancelled';
  private version = 0;
  constructor(private readonly store: EditorStore, private readonly storage: JobStorage = browserJobStorage,
    private readonly checkpointScene = saveAutosave, private readonly prepare: Preparation = prepareCad,
    private readonly yieldFrame = frameOpportunity,
    private readonly prepareExport?: (rootId: string, revision: number, previousPlanId?: string) => Promise<{ ok: boolean; result?: unknown; error?: string }>) {
    try {
      const loaded = storage.read();
      if (!Array.isArray(loaded) || loaded.length > 20) throw new Error('Invalid job ledger.');
      this.jobs = loaded.map(job => {
        const plan = readModelingPlan(job.plan, { legacyLedger: true });
        if (fingerprint(plan) !== job.planHash || !Array.isArray(job.omitted) || !Array.isArray(job.issues) ||
            typeof job.projectId !== 'string' || typeof job.baseline !== 'string' ||
            !['pending', 'running', 'paused', 'conflict', 'failed', 'partial', 'complete', 'cancelled'].includes(job.state))
          throw new Error('Invalid job ledger record.');
        return { ...job, plan, state: job.state === 'running' ? 'paused' as const : job.state };
      });
    } catch (error) {
      // Never overwrite a damaged ledger or guess that missing receipts completed.
      this.storageError = `Job ledger unreadable: ${String(error)}. Preserve browser storage and open the expected native snapshot.`;
    }
  }
  readonly storageError?: string;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  getSnapshot = () => this.version;
  private publish() { this.version++; for (const listener of this.listeners) listener(); }
  private save() { this.storage.write(this.jobs); this.publish(); }
  private job(id: string) { const job = this.jobs.find(j => j.plan.jobId === id); if (!job) throw new Error('Unknown job.'); return job; }
  private link(job: ModelingJob) { return this.store.getSnapshot().project.modelingJobs?.[job.plan.jobId]; }
  private steps(job: ModelingJob): Step[] {
    return [{ key: '$root' }, ...job.plan.instances.flatMap(instance => [
      { key: `${instance.id}/$group`, instanceId: instance.id },
      ...job.plan.definitions.find(d => d.id === instance.definitionId)!.operations.map(operation =>
        ({ key: `${instance.id}/${operation.id}`, instanceId: instance.id, operation })),
    ]), ...job.plan.connectors.map(connector => ({ key: `connector/${connector.id}`, instanceId: connector.parentInstanceId, connector }))];
  }
  private receipts(job: ModelingJob) { return this.link(job)?.receipts ?? {}; }
  summary(id?: string, offset = 0, limit = 32) {
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 64) throw new Error('Pages require offset >= 0 and limit 1–64.');
    if (!id) return { total: this.jobs.length, items: this.jobs.slice(offset, offset + limit).map(j => this.compact(j)),
      nextOffset: offset + limit < this.jobs.length ? offset + limit : null, storageError: this.storageError };
    const job = this.job(id), receipts = this.receipts(job);
    const inventory = job.plan.instances.map(i => ({ id: i.id, sourceOccurrenceId: i.sourceOccurrenceId,
      definitionId: i.definitionId, name: job.plan.definitions.find(d => d.id === i.definitionId)!.name, required: i.required,
      evidence: job.plan.definitions.find(d => d.id === i.definitionId)!.evidence,
      proposal: job.plan.definitions.find(d => d.id === i.definitionId)!.operations.map(o => `${o.feature.kind}${o.required ? '' : ' (optional)'}`),
      appGroupId: receipts[`${i.id}/$group`]?.objectId,
      appBodyId: Object.entries(receipts).find(([key]) => key.startsWith(`${i.id}/`) && !key.endsWith('$group'))?.[1].objectId,
      active: job.active?.startsWith(`${i.id}/`) ?? false }));
    const { inventory: sources, ...provenance } = job.plan.source;
    return { ...this.compact(job), source: provenance, sourceInventory: sources.slice(offset, offset + limit),
      sourceTotal: sources.length, sourceNextOffset: offset + limit < sources.length ? offset + limit : null,
      issues: job.issues.slice(offset, offset + limit), issuesTotal: job.issues.length, omitted: job.omitted.slice(offset, offset + limit),
      inventory: inventory.slice(offset, offset + limit), inventoryTotal: inventory.length,
      operations: this.steps(job).slice(offset, offset + limit).map(step => ({
        id: step.key, componentId: step.instanceId, kind: step.operation?.feature.kind ?? (step.connector ? 'connector' : 'assembly'),
        status: receipts[step.key] ? 'committed' : job.omitted.includes(step.key) ? 'omitted' : job.active === step.key ? 'running' : 'pending',
        required: step.operation?.required ?? step.connector?.required ?? true,
        ...(receipts[step.key] ?? {}),
      })),
      operationsNextOffset: offset + limit < this.steps(job).length ? offset + limit : null,
      requirements: job.plan.requirements.slice(offset, offset + limit), requirementsTotal: job.plan.requirements.length,
      nextOffset: offset + limit < inventory.length ? offset + limit : null, exportReport: job.exportReport,
      exportChecks: job.exportChecks?.slice(offset, offset + limit), exportChecksTotal: job.exportChecks?.length ?? 0,
      exportPlanId: job.exportPlanId, note: 'Render opportunity is not a WebGL frame-completion signal. No source overlay or full source comparison.' };
  }
  private compact(job: ModelingJob) {
    const receipts = this.receipts(job), total = this.steps(job).length;
    const sceneMatches = this.matches(job);
    const rootId = this.link(job)?.rootId, project = this.store.getSnapshot().project;
    return { jobId: job.plan.jobId, planHash: job.planHash, name: job.plan.name, projectId: job.projectId,
      state: !sceneMatches && job.started ? 'conflict' : job.state, active: job.active,
      completed: Object.keys(receipts).length, omittedCount: job.omitted.length, total,
      pending: total - Object.keys(receipts).length - job.omitted.length,
      sceneMatches, rootId, expectedRevision: job.expectedRevision,
      metrics: rootId && project.objectsById[rootId] ? geometryStats(project, rootId) : null,
      documentCommitted: job.documentCommitted && sceneMatches, checkpoint: job.checkpoint && sceneMatches,
      renderOpportunity: job.renderOpportunity, issuesCount: job.issues.length, approvalRequired: job.plan.approvalRequired,
      quality: job.plan.quality ?? { mode: 'legacy-native' }, budget: effectiveModelingBudget(job.plan),
      preflight: modelingPlanCost(job.plan), budgetBlock: job.budgetBlock };
  }
  create(value: unknown, expectedRevision: number) {
    if (this.storageError) throw new Error(this.storageError);
    const plan = readModelingPlan(value), snapshot = this.store.getSnapshot();
    if (snapshot.revision !== expectedRevision) throw new Error('STALE_REVISION: read scene before creating a plan.');
    const existing = this.jobs.find(j => j.plan.jobId === plan.jobId);
    if (existing) {
      if (existing.planHash !== fingerprint(plan)) throw new Error('Job ID already belongs to another plan.');
      return this.compact(existing);
    }
    if (this.jobs.length >= 20) throw new Error('Job ledger capacity is 20. Preserve completed native snapshots before creating more jobs.');
    const job: ModelingJob = { plan, planHash: fingerprint(plan), projectId: snapshot.project.id,
      baseline: sceneFingerprint(snapshot.project), expectedRevision, state: 'pending', issues: [], omitted: [],
      documentCommitted: false, checkpoint: false, renderOpportunity: false, started: false, updatedAt: Date.now() };
    this.jobs.push(job);
    try { this.save(); } catch (error) { this.jobs.pop(); throw error; }
    return this.compact(job);
  }
  private async measureExport(job: ModelingJob, checkpoint: string, completion = false) {
    const budget = effectiveModelingBudget(job.plan), failures: string[] = [];
    if (this.control) { job.state = this.control; return false; }
    if (!this.prepareExport) {
      if (job.plan.quality?.mode === 'budget-first') failures.push('Budget-first execution requires actual Native GLB checkpoint measurement; no exporter service available.');
    } else {
      job.active = `$budget-check:${checkpoint}`; this.publish();
      let result: { ok: boolean; result?: unknown; error?: string };
      try { result = await this.prepareExport(this.link(job)!.rootId, job.expectedRevision, job.exportPlanId); }
      catch (error) { result = { ok: false, error: String(error) }; }
      if (!this.matches(job) || this.store.getSnapshot().revision !== job.expectedRevision)
        throw new Error('CONFLICT: document changed during budget/export evaluation.');
      if (!result.ok) failures.push(`Actual export evaluation failed: ${result.error}`);
      else {
        job.exportReport = result.result;
        job.exportPlanId = (result.result as { planId?: string })?.planId;
        job.exportRevision = job.expectedRevision;
        const report = (result.result as { report?: { triangles: number; drawCalls: number; materials: number; fileSize: number;
          validation?: { reloaded: boolean; connectors: number; points: number } } })?.report;
        if (!report || ![report.triangles, report.drawCalls, report.materials, report.fileSize].every(n => Number.isFinite(n) && n >= 0) ||
            !report.validation?.reloaded) failures.push('Actual serialized GLB cost/reload report is missing or invalid.');
        else {
          job.exportChecks ??= [];
          job.exportChecks.push({ checkpoint, revision: job.expectedRevision, triangles: report.triangles,
            bytes: report.fileSize, drawCalls: report.drawCalls, materials: report.materials });
          // At most one check per component/connector plus completion; bound resume history.
          job.exportChecks = job.exportChecks.slice(-193);
          if (report.triangles > budget.triangles) failures.push(`Actual exported triangles ${report.triangles} exceed ${budget.triangles}.`);
          if (budget.maxExportBytes && report.fileSize > budget.maxExportBytes) failures.push(`Actual serialized GLB bytes ${report.fileSize} exceed ${budget.maxExportBytes}.`);
          if (budget.maxDrawCalls && report.drawCalls > budget.maxDrawCalls) failures.push('Actual exported draw calls exceed budget.');
          if (budget.maxMaterials && report.materials > budget.maxMaterials) failures.push('Actual exported materials exceed budget.');
          if (completion) {
            const required = job.plan.connectors.filter(c => c.required);
            if (report.validation.connectors < required.length || report.validation.points < required.reduce((n, c) => n + c.grid.pinCount, 0))
              failures.push('Actual GLB reload is missing required connectors/points.');
          }
        }
      }
    }
    if (failures.length) {
      job.budgetBlock = { checkpoint, failures };
      job.issues.push(...failures, 'Stopped at committed coarse checkpoint. Simplify/replan or ask the user for an explicit budget/intent decision; no automatic widening, Ultra Low replay or later component construction.');
      job.state = this.control ?? 'partial'; this.save(); return false;
    }
    delete job.budgetBlock;
    if (this.control) { job.state = this.control; return false; }
    return true;
  }
  private matches(job: ModelingJob) {
    const snapshot = this.store.getSnapshot(), link = this.link(job);
    if (snapshot.project.id !== job.projectId) return false;
    if (link) return link.planHash === job.planHash && !!snapshot.project.objectsById[link.rootId] &&
      link.fingerprint === sceneFingerprint(snapshot.project) &&
      Object.entries(job.acknowledgedReceipts ?? {}).every(([key, receipt]) => link.receipts[key] && fingerprint(receipt) === fingerprint(link.receipts[key])) &&
      Object.values(link.receipts).every(r => snapshot.project.objectsById[r.objectId]);
    return !job.started && job.baseline === sceneFingerprint(snapshot.project);
  }
  controlJob(id: string, action: 'pause' | 'cancel' | 'resume' | 'run', expectedRevision?: number, approve = false) {
    const job = this.job(id);
    if (action === 'pause' || action === 'cancel') {
      if (job.state === 'running') {
        this.control = action === 'pause' ? 'paused' : 'cancelled';
        if (action === 'cancel') this.controller?.abort();
      } else job.state = action === 'pause' ? 'paused' : 'cancelled';
      this.save();
      return this.compact(job);
    }
    if (this.flight) throw new Error('Another job operation is running; wait for a safe boundary.');
    if (job.plan.approvalRequired && !approve) throw new Error('Plan requires explicit approve:true before execution.');
    if (expectedRevision !== this.store.getSnapshot().revision || !this.matches(job)) {
      job.state = 'conflict'; job.issues = ['Document/receipt mismatch. Open the expected native project or recovery snapshot; user edits and Undo are never overwritten.'];
      this.save(); return this.compact(job);
    }
    job.expectedRevision = expectedRevision!;
    job.state = 'running'; this.control = undefined;
    this.save();
    this.flight = this.execute(job).finally(() => { this.flight = null; this.controller = undefined; });
    return this.compact(job);
  }
  async waitForIdle() { await this.flight; }
  private stamp(draft: Project, job: ModelingJob, key: string, objectId: string) {
    const link = draft.modelingJobs![job.plan.jobId];
    link.receipts[key] = { objectId, ...(draft.objectsById[objectId].sourceId ? { sourceId: draft.objectsById[objectId].sourceId } : {}) };
    link.fingerprint = sceneFingerprint(draft);
  }
  private async execute(job: ModelingJob) {
    try {
      if (job.budgetBlock && !await this.measureExport(job, 'resume-budget-check')) return;
      if (Object.keys(this.receipts(job)).length && !job.checkpoint) {
        job.documentCommitted = true;
        await this.checkpointScene(this.store.getSnapshot().project);
        if (!this.matches(job) || this.store.getSnapshot().revision !== job.expectedRevision) throw new Error('CONFLICT: document changed while reconciling checkpoint.');
        job.checkpoint = true;
        job.acknowledgedReceipts = structuredClone(this.receipts(job));
        job.started = true;
        this.save();
      }
      // A crash/pause after an atomic component receipt but before export evidence
      // must not skip that component's cost gate when resumed.
      if (job.plan.quality?.mode === 'budget-first') for (const step of this.steps(job)) {
        const instance = job.plan.instances.find(i => i.id === step.instanceId);
        const definition = instance && job.plan.definitions.find(d => d.id === instance.definitionId);
        const endOfComponent = step.operation && definition!.operations.at(-1)!.id === step.operation.id;
        if ((endOfComponent || step.connector) && this.receipts(job)[step.key] &&
            !job.exportChecks?.some(check => check.checkpoint === step.key) &&
            !await this.measureExport(job, step.key)) return;
      }
      for (const step of this.steps(job)) {
        if (this.control) break;
        if (!this.matches(job) || this.store.getSnapshot().revision !== job.expectedRevision) throw new Error('CONFLICT: document changed between job operations.');
        if (this.receipts(job)[step.key] || job.omitted.includes(step.key)) continue;
        job.active = step.key; job.documentCommitted = false; job.checkpoint = false; job.renderOpportunity = false;
        this.save();
        const snapshot = this.store.getSnapshot();
        const instance = job.plan.instances.find(i => i.id === step.instanceId);
        const definition = instance && job.plan.definitions.find(d => d.id === instance.definitionId);
        let prepared: PreparedCad | undefined;
        try {
          if (step.operation && isModelingMeshFeature(step.operation.feature)) {
            const source = createModelingMesh(step.operation.feature);
            this.store.execute(`Modeling job ${step.key}`, draft => {
              const body = createObject('mesh', definition!.name, this.receipts(job)[`${instance!.id}/$group`].objectId);
              body.sourceId = source.id; draft.geometrySourcesById[source.id] = source;
              if (definition!.material) {
                const finish = definition!.material;
                const prior = Object.values(draft.materialsById).find(m => m.color === finish.color && m.metalness === finish.metalness &&
                  m.roughness === .65 && !m.baseColorAssetId && !m.normalAssetId && !m.flatShading);
                const material = prior ?? createMaterial(finish.name, finish.color, finish.metalness);
                draft.materialsById[material.id] = material; body.materialId = material.id;
              } else {
                const material = createMaterial('Coarse neutral finish', '#60666d');
                draft.materialsById[material.id] = material; body.materialId = material.id;
              }
              insertObject(draft, body); this.stamp(draft, job, step.key, body.id);
            });
          } else if (step.operation && !isModelingMeshFeature(step.operation.feature)) {
            const target = Object.entries(this.receipts(job)).find(([key]) => key.startsWith(`${instance!.id}/`) && !key.endsWith('$group'))?.[1].objectId;
            this.controller = new AbortController();
            prepared = await this.prepare(snapshot.project, step.operation.feature, target, definition!.name, undefined, this.controller.signal, { waitForIdle: true });
            if (this.control === 'cancelled') break;
            commitPreparedCadOperation(this.store, prepared, undefined, (draft, bodyId) => {
              if (prepared!.exportRootId) {
                const oldRoot = prepared!.exportRootId;
                reparentObject(draft, bodyId, this.receipts(job)[`${instance!.id}/$group`].objectId);
                draft.objectsById[bodyId].transform = { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] };
                delete draft.objectsById[oldRoot];
                draft.rootObjectIds = draft.rootObjectIds.filter(id => id !== oldRoot);
              }
              if (definition!.material && prepared!.exportRootId) {
                const material = createMaterial(definition!.material.name, definition!.material.color, definition!.material.metalness);
                draft.materialsById[material.id] = material; draft.objectsById[bodyId].materialId = material.id;
              }
              this.stamp(draft, job, step.key, bodyId);
            });
          } else this.store.execute(`Modeling job ${step.key}`, draft => {
            if (step.key === '$root') {
              const root = createObject('assembly', job.plan.name);
              root.module = { moduleDefinitionId: root.id };
              insertObject(draft, root);
              draft.modelingJobs ??= {};
              draft.modelingJobs[job.plan.jobId] = { planHash: job.planHash, rootId: root.id, fingerprint: '', receipts: {} };
              this.stamp(draft, job, step.key, root.id);
            } else if (step.connector) {
              const c = step.connector, parent = this.receipts(job)[`${c.parentInstanceId}/$group`].objectId;
              const connectorId = addPreset(draft, 'connector', parent);
              const object = draft.objectsById[connectorId];
              object.name = c.identity.designation;
              object.connector!.connectorId = c.identity.connectorId;
              object.connector!.designation = c.identity.designation;
              object.transform = { ...c.placement, scale: [1, 1, 1] };
              generatePointGrid(draft, connectorId, c.grid);
              updateConnectorHousing(draft, connectorId, c.housing);
              this.stamp(draft, job, step.key, connectorId);
            } else {
              const group = createObject('assembly', definition!.name, this.link(job)!.rootId);
              group.transform = { ...instance!.placement, scale: [1, 1, 1] };
              insertObject(draft, group);
              this.stamp(draft, job, step.key, group.id);
            }
          });
        } catch (error) {
          if (this.control === 'cancelled') break;
          if (step.operation && !step.operation.required && !this.receipts(job)[step.key] && this.store.getSnapshot().project === snapshot.project) {
            job.omitted.push(step.key); job.issues.push(`Optional ${step.key} omitted after one attempt: ${String(error)}`);
            this.save(); continue;
          }
          throw error;
        }
        job.started = true;
        job.expectedRevision = this.store.getSnapshot().revision;
        job.documentCommitted = true;
        await this.checkpointScene(this.store.getSnapshot().project);
        if (!this.matches(job) || this.store.getSnapshot().revision !== job.expectedRevision) throw new Error('CONFLICT: document changed while checkpointing.');
        job.checkpoint = true;
        job.acknowledgedReceipts = structuredClone(this.receipts(job));
        await this.yieldFrame();
        job.renderOpportunity = true; job.updatedAt = Date.now();
        this.save();
        const componentDone = step.operation && definition!.operations.at(-1)!.id === step.operation.id;
        if (job.plan.quality?.mode === 'budget-first' && (componentDone || step.connector) &&
            !await this.measureExport(job, step.key)) return;
        this.save();
      }
      if (this.control) job.state = this.control;
      else {
        const gate = this.validate(job.plan.jobId);
        job.issues.push(...gate.issues);
        let completion: JobState = gate.valid ? (job.omitted.length ? 'partial' : 'complete') : 'partial';
        if (gate.valid && !await this.measureExport(job, 'completion', true)) completion = 'partial';
        if (!this.matches(job) || this.store.getSnapshot().revision !== job.expectedRevision) throw new Error('CONFLICT: document changed during completion/export evaluation.');
        job.state = this.control ?? completion;
      }
    } catch (error) {
      job.state = String(error).includes('CONFLICT') || !this.matches(job) ? 'conflict' : 'failed';
      job.issues.push(String(error));
    } finally {
      job.active = undefined;
      try { this.save(); } catch (error) { job.state = 'failed'; job.issues.push(`Ledger persistence failed: ${String(error)}. Scene receipt retained; recover the expected snapshot before resuming.`); this.publish(); }
    }
  }
  validate(id: string) {
    const job = this.job(id), project = this.store.getSnapshot().project, receipts = this.receipts(job);
    const issues: string[] = [];
    if (!this.matches(job)) issues.push('Scene fingerprint/receipt mismatch.');
    const root = this.link(job)?.rootId;
    if (!root) return { valid: false, issues: [...issues, 'Job has no committed assembly.'], metrics: null };
    issues.push(...validateProject(project).map(i => i.message));
    for (const step of this.steps(job)) {
      if (step.operation?.required && !receipts[step.key]) issues.push(`Required operation ${step.key} missing.`);
      if (step.connector?.required && !receipts[step.key]) issues.push(`Required connector ${step.key} missing.`);
      if (step.instanceId && job.plan.instances.find(i => i.id === step.instanceId)?.required && !receipts[`${step.instanceId}/$group`])
        issues.push(`Required component ${step.instanceId} missing.`);
    }
    for (const requirement of job.plan.requirements) {
      const body = Object.entries(receipts).find(([key]) => key.startsWith(`${requirement.instanceId}/`) && !key.endsWith('$group'))?.[1].objectId;
      const source = project.geometrySourcesById[project.objectsById[body ?? '']?.sourceId ?? ''];
      const check = requirement.check;
      let passed = false;
      if (check.kind === 'connector') {
        const c = job.plan.connectors.find(c => c.id === check.connectorId)!;
        const object = project.objectsById[receipts[`connector/${c.id}`]?.objectId];
        passed = object?.connector?.connectorId === c.identity.connectorId &&
          object.connector.designation === c.identity.designation && object.connector.connectionPoints.length === c.grid.pinCount &&
          object.parentId === receipts[`${requirement.instanceId}/$group`]?.objectId;
      } else if (source) {
        const geometry = source.type === 'cad' ? undefined : compileGeometry(source.id, project);
        const positions = source.type === 'cad' ? source.display.positions : Array.from(geometry!.getAttribute('position').array);
        const indices = source.type === 'cad' ? source.display.indices : Array.from(geometry!.index!.array);
        const bounds = new Box3().setFromPoints(Array.from({ length: positions.length / 3 }, (_, i) => new Vector3().fromArray(positions, i * 3)));
        if (check.kind === 'bounds') {
          const size = bounds.getSize(new Vector3()).toArray();
          passed = size.every((n, i) => Math.abs(n - check.dimensions[i]) <= check.tolerance);
        } else {
          const matchingCut = source.type !== 'cad' || source.history.some(h => h.feature.kind === 'boolean' && h.feature.operation === 'subtract' &&
            h.feature.tool.kind === 'cylinder' && Math.abs(h.feature.tool.radius - check.radius) <= check.tolerance &&
            (!h.feature.rotation || (Math.abs(h.feature.rotation[0]) < 1e-8 && Math.abs(h.feature.rotation[1]) < 1e-8)) &&
            h.feature.position.every((n, i) => Math.abs(n - check.position[i]) <= check.tolerance));
          const offsets = [[0, 0], ...[0, 1, 2, 3].map(i => [(check.radius - check.tolerance) * Math.cos(i * Math.PI / 2),
            (check.radius - check.tolerance) * Math.sin(i * Math.PI / 2)])];
          const boreInsideEnvelope = check.position[0] - check.radius >= bounds.min.x - check.tolerance &&
            check.position[0] + check.radius <= bounds.max.x + check.tolerance &&
            check.position[1] - check.radius >= bounds.min.y - check.tolerance &&
            check.position[1] + check.radius <= bounds.max.y + check.tolerance &&
            check.position[2] >= bounds.min.z - check.tolerance && check.position[2] <= bounds.max.z + check.tolerance;
          passed = matchingCut && boreInsideEnvelope && check.radius > check.tolerance && offsets.every(([dx, dy]) => {
            const ray = new Ray(new Vector3(check.position[0] + dx, check.position[1] + dy, bounds.min.z - 1), new Vector3(0, 0, 1));
            const a = new Vector3(), b = new Vector3(), c = new Vector3(), hit = new Vector3();
            for (let i = 0; i < indices.length; i += 3) {
              if (ray.intersectTriangle(a.fromArray(positions, indices[i] * 3), b.fromArray(positions, indices[i + 1] * 3),
                c.fromArray(positions, indices[i + 2] * 3), false, hit)) return false;
            }
            return true;
          });
        }
        if (source.type === 'cad' && !(source.display.volume > 0)) issues.push(`Component ${requirement.instanceId} has nonpositive volume.`);
        geometry?.dispose();
      }
      if (!passed && requirement.required) issues.push(`Protected requirement ${requirement.id} failed (${check.kind}). No tolerance repair was applied.`);
    }
    const descendants = new Set(subtreeIds(project, root));
    for (const [key, receipt] of Object.entries(receipts)) {
      if (!descendants.has(receipt.objectId)) issues.push(`Receipt ${key} is outside the job hierarchy.`);
    }
    const metrics = geometryStats(project, root);
    if (job.budgetBlock) issues.push(...job.budgetBlock.failures);
    if (metrics.triangles > job.plan.budget.triangles) issues.push(`Expanded triangles ${metrics.triangles} exceed budget ${job.plan.budget.triangles}.`);
    if (job.plan.budget.maxDrawCalls && metrics.drawCalls > job.plan.budget.maxDrawCalls) issues.push('Actual display draw calls exceed budget.');
    if (job.plan.budget.maxMaterials && metrics.materials > job.plan.budget.maxMaterials) issues.push('Actual display material count exceeds budget.');
    return { valid: issues.length === 0, issues: [...new Set(issues)], metrics,
      scope: 'Authored local bounds, Z-axis bore clearance rays + retained analytic cut, connector identity/count, hierarchy, positive volume and actual display cost. Not full CAD comparison.' };
  }
}

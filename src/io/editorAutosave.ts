import { EditorStore, editorStore } from '../model/store';
import type { Project } from '../model/types';
import { loadAutosaveSnapshot, loadRecoverySnapshot, saveAutosave } from './autosave';

export const AUTOSAVE_IDLE_MS = 850;
export const AUTOSAVE_MAX_WAIT_MS = 2000;
const recoveryBlock = 'Browser recovery is pending. Resolve the recovery dialog in the editor before making changes or saving autosave.';
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);
type Recovery = { latest: Project | null; previous: Project | null; latestSavedAt: number | null; previousSavedAt: number | null };
type State = {
  status: string;
  checking: boolean;
  recovery: Recovery | null;
  error: string | null;
};

export class EditorAutosave {
  private state: State = { status: 'Checking browser storage…', checking: true, recovery: null, error: null };
  private listeners = new Set<() => void>();
  private ready = false;
  private disposed = false;
  private startup: Promise<void> | null = null;
  private savedRevision: number;
  private flight: Promise<void> | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | undefined;
  private maxTimer: ReturnType<typeof setTimeout> | undefined;
  private unsubscribe: () => void;

  constructor(private readonly store: EditorStore, private readonly persist = saveAutosave) {
    this.savedRevision = store.getSnapshot().revision;
    store.setWriteBlock(recoveryBlock);
    this.unsubscribe = store.subscribe(() => {
      if (!this.ready) return;
      this.update({ status: 'Unsaved changes · waiting…' });
      this.schedule();
    });
  }

  getSnapshot = (): State => this.state;
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  private update(change: Partial<State>): void {
    if (this.disposed) return;
    this.state = { ...this.state, ...change };
    for (const listener of this.listeners) listener();
  }
  private clearTimers(): void {
    clearTimeout(this.idleTimer);
    clearTimeout(this.maxTimer);
    this.idleTimer = this.maxTimer = undefined;
  }
  private schedule(): void {
    if (this.flight || !this.ready || this.disposed || this.state.checking) return;
    clearTimeout(this.idleTimer);
    const checkpoint = () => {
      // flush reports the failure in observable UI state; background timers have no caller.
      void this.flush().catch(() => {});
    };
    this.idleTimer = setTimeout(checkpoint, AUTOSAVE_IDLE_MS);
    this.maxTimer ??= setTimeout(checkpoint, AUTOSAVE_MAX_WAIT_MS);
  }
  start(): Promise<void> {
    return this.startup ??= this.readSnapshots(false);
  }
  private async readSnapshots(alwaysShow: boolean, priorError?: string): Promise<void> {
    const [latest, previous] = await Promise.allSettled([loadAutosaveSnapshot(), loadRecoverySnapshot()]);
    if (this.disposed) return;
    const recovery = {
      latest: latest.status === 'fulfilled' ? latest.value?.project ?? null : null,
      previous: previous.status === 'fulfilled' ? previous.value?.project ?? null : null,
      latestSavedAt: latest.status === 'fulfilled' ? latest.value?.savedAt ?? null : null,
      previousSavedAt: previous.status === 'fulfilled' ? previous.value?.savedAt ?? null : null,
    };
    const errors = [latest, previous].flatMap(result => result.status === 'rejected' ? [errorText(result.reason)] : []);
    if (priorError) errors.unshift(priorError);
    if (alwaysShow || recovery.latest || recovery.previous || errors.length) {
      this.update({ checking: false, recovery, status: 'Review browser snapshots · autosave paused', error: errors.join(' ') || null });
    } else {
      this.ready = true;
      this.store.setWriteBlock(null);
      this.update({ checking: false, status: 'Autosave ready' });
      this.savedRevision = -1;
      this.schedule();
    }
  }
  async review(): Promise<void> {
    await this.start();
    if (!this.ready) return;
    this.store.setWriteBlock(recoveryBlock);
    this.clearTimers();
    this.update({ checking: true, status: 'Checking browser storage…' });
    let error: string | undefined;
    try { await this.flush(); }
    catch (value) { error = errorText(value); }
    this.ready = false;
    await this.readSnapshots(true, error);
  }
  resolveRecovery(project: Project | null): void {
    if (this.state.checking || !this.state.recovery) throw new Error('Browser snapshots are not ready for review.');
    this.store.setWriteBlock(null);
    try {
      if (project) {
        this.store.replaceProject(project);
        if (project === this.state.recovery.latest) this.savedRevision = this.store.getSnapshot().revision;
      }
    } catch (error) {
      this.store.setWriteBlock(recoveryBlock);
      throw error;
    }
    this.ready = true;
    this.update({ recovery: null, status: 'Autosave ready', error: project ? null : this.state.error });
    if (this.store.getSnapshot().revision > this.savedRevision) this.schedule();
  }
  async flush(): Promise<void> {
    if (this.disposed) throw new Error('Browser autosave has been disposed.');
    if (!this.ready) throw new Error(recoveryBlock);
    const targetRevision = this.store.getSnapshot().revision;
    this.clearTimers();
    while (this.savedRevision < targetRevision) {
      if (!this.ready) throw new Error(recoveryBlock);
      if (!this.flight) {
        this.clearTimers();
        const snapshot = this.store.getSnapshot();
        this.update({ status: 'Saving to IndexedDB…' });
        // Capture the immutable store snapshot now, not later in a queued React effect.
        let saving: Promise<void>;
        try { saving = this.persist(snapshot.project); }
        catch (error) {
          this.update({ status: 'Autosave failed · download a project', error: errorText(error) });
          throw error;
        }
        this.flight = saving.then(() => {
          this.savedRevision = snapshot.revision;
          this.update({
            status: this.store.getSnapshot().revision === snapshot.revision
              ? `Browser saved ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
              : 'Unsaved changes · waiting…',
            error: null,
          });
        }).catch(error => {
          this.update({ status: 'Autosave failed · download a project', error: errorText(error) });
          throw error;
        }).finally(() => {
          this.flight = null;
          if (this.store.getSnapshot().revision > snapshot.revision) this.schedule();
        });
      }
      await this.flight;
    }
  }
  dispose(): void {
    this.disposed = true;
    this.clearTimers();
    this.unsubscribe();
    this.listeners.clear();
    this.store.setWriteBlock(null);
  }
}

export const editorAutosave = new EditorAutosave(editorStore);

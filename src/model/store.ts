import type { Project } from './types';
import { createProject, validateProject } from './document';
import { cloneDocument } from './helpers';
import { protectConstructionDependencies } from './source-usage';
import { protectSkinBindings } from './skinning';
import { protectMechanismBindings } from './mechanisms';
import { protectCadSnapshots } from '../cad/guards';

type Snapshot = { project: Project; revision: number; canUndo: boolean; canRedo: boolean };
const readonlyBytes = new WeakSet<Uint8Array>();
const mutatingMethods = new Set(['set', 'fill', 'copyWithin', 'reverse', 'sort']);
function protectBytes(value: Uint8Array): Uint8Array {
  if (readonlyBytes.has(value)) return value;
  // Copy only on ingress. All subsequent snapshots share the guarded payload.
  const bytes = new Uint8Array(value);
  const proxy = new Proxy(bytes, {
    set() { throw new Error('Asset bytes are immutable. Replace the asset instead.'); },
    defineProperty() { throw new Error('Asset bytes are immutable.'); },
    deleteProperty() { throw new Error('Asset bytes are immutable.'); },
    setPrototypeOf() { throw new Error('Asset bytes are immutable.'); },
    get(target, property) {
      if (property === 'buffer') return target.buffer.slice(0);
      if (property === 'constructor') return Uint8Array;
      if (typeof property === 'string' && mutatingMethods.has(property)) return () => { throw new Error('Asset bytes are immutable. Replace the asset instead.'); };
      if (property === 'subarray') return (start?: number, end?: number) => protectBytes(target.subarray(start, end));
      const result = Reflect.get(target, property, target);
      // Callback-based typed-array methods expose their receiver as an argument.
      if (typeof result === 'function') return (...args: unknown[]) => Reflect.apply(result, target.slice(), args);
      return result;
    },
  });
  readonlyBytes.add(proxy);
  return proxy;
}
function freezeShared<T>(next: T, previous?: T): T {
  if (next instanceof Uint8Array) return protectBytes(next) as T;
  if (!next || typeof next !== 'object') return next;
  const nextRecord = next as Record<string, unknown>, previousRecord = previous as Record<string, unknown> | undefined;
  for (const key of Object.keys(nextRecord)) nextRecord[key] = freezeShared(nextRecord[key], previousRecord?.[key]);
  if (previous && typeof previous === 'object') {
    const keys = Object.keys(nextRecord);
    if (keys.length === Object.keys(previous).length && keys.every(key => nextRecord[key] === previousRecord![key])) return previous;
  }
  return Object.freeze(next);
}
function checked(project: unknown): asserts project is Project {
  const issues = validateProject(project);
  if (issues.length) throw new Error(issues.slice(0, 12).map(issue => `${issue.code}: ${issue.message}`).join('\n'));
}

export class EditorStore {
  private snapshot: Snapshot;
  private past: Project[] = [];
  private future: Project[] = [];
  private listeners = new Set<() => void>();
  private executing = false;
  private writeBlock: string | null = null;
  private owned: { token: symbol; input: Project; revision: number } | null = null;
  private generation = 0;
  constructor(project: Project = createProject()) {
    checked(project);
    this.snapshot = Object.freeze({ project: freezeShared(cloneDocument(project)), revision: 0, canUndo: false, canRedo: false });
  }
  getSnapshot = (): Snapshot => this.snapshot;
  get documentGeneration(): number { return this.generation; }
  get canEdit(): boolean { return this.writeBlock === null; }
  setWriteBlock(reason: string | null): void { this.writeBlock = reason; }
  assertWritable(): void {
    if (this.writeBlock) throw new Error(this.writeBlock);
  }
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  private publish(project: Project): void {
    this.snapshot = Object.freeze({ project, revision: this.snapshot.revision + 1, canUndo: this.past.length > 0, canRedo: this.future.length > 0 });
    for (const listener of [...this.listeners]) {
      try { listener(); } catch (error) { console.error('Editor store subscriber failed', error); }
    }
  }
  execute(label: string, mutate: (draft: Project) => void): void {
    this.assertWritable();
    if (this.executing) throw new Error('Nested document commands are not supported.');
    this.owned = null;
    this.executing = true;
    try {
      const current = this.snapshot.project, draft = cloneDocument(current);
      const result = mutate(draft) as unknown;
      if (result && typeof (result as Promise<unknown>).then === 'function') throw new Error('Document commands must be synchronous.');
      checked(draft);
      protectConstructionDependencies(current, draft);
      protectCadSnapshots(current, draft);
      protectSkinBindings(current, draft);
      protectMechanismBindings(current, draft);
      const next = freezeShared(draft, current);
      if (next === current) return;
      this.past.push(current);
      if (this.past.length > 80) this.past.shift();
      this.future = [];
      this.publish(next);
    } catch (error) {
      throw new Error(`${label || 'Command'} failed: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    } finally { this.executing = false; }
  }
  /** Session-only ownership; replacing this result never rewrites arbitrary history. */
  executeOwned(label: string, mutate: (draft: Project) => void): symbol | null {
    const input = this.snapshot.project;
    this.execute(label, mutate);
    if (this.snapshot.project === input) return null;
    const token = Symbol(label);
    this.owned = { token, input, revision: this.snapshot.revision };
    return token;
  }
  closeOperation(): void { this.owned = null; }
  ownsOperation(token: symbol): boolean {
    return this.owned?.token === token && this.owned.revision === this.snapshot.revision;
  }
  reviseOwned(token: symbol, label: string, mutate: (draft: Project) => void): void {
    this.assertWritable();
    if (this.executing) throw new Error('Nested document commands are not supported.');
    const owned = this.owned;
    if (!owned || !this.ownsOperation(token) || this.past.at(-1) !== owned.input) {
      throw new Error('This operation is no longer the latest owned result. Start a new operation.');
    }
    this.executing = true;
    try {
      const draft = cloneDocument(owned.input);
      const result = mutate(draft) as unknown;
      if (result && typeof (result as Promise<unknown>).then === 'function') throw new Error('Document commands must be synchronous.');
      checked(draft);
      protectConstructionDependencies(owned.input, draft);
      protectCadSnapshots(owned.input, draft);
      protectSkinBindings(owned.input, draft);
      protectMechanismBindings(owned.input, draft);
      const next = freezeShared(draft, this.snapshot.project);
      if (next === this.snapshot.project) return;
      owned.revision = this.snapshot.revision + 1;
      this.publish(next);
    } catch (error) {
      throw new Error(`${label} failed: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    } finally { this.executing = false; }
  }
  undo(): void {
    this.assertWritable();
    if (this.executing) throw new Error('Cannot undo during a document command.');
    this.closeOperation();
    const previous = this.past.pop();
    if (!previous) return;
    this.future.push(this.snapshot.project); this.publish(previous);
  }
  redo(): void {
    this.assertWritable();
    if (this.executing) throw new Error('Cannot redo during a document command.');
    this.closeOperation();
    const next = this.future.pop();
    if (!next) return;
    this.past.push(this.snapshot.project); this.publish(next);
  }
  replaceProject(project: Project): void {
    this.assertWritable();
    if (this.executing) throw new Error('Cannot replace the project during a command.');
    checked(project);
    this.closeOperation();
    const next = freezeShared(cloneDocument(project));
    this.generation++;
    this.past = []; this.future = []; this.publish(next);
  }
}

export const editorStore = new EditorStore();

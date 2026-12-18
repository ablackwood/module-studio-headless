import type { Project } from '../model/types';
import { decodeProject, encodeProject } from './project';

export const AUTOSAVE_DATABASE = 'module-editor-autosave';
const STORE = 'snapshots';
type Snapshot = { bytes: Uint8Array; savedAt: number };
export type RecoverySnapshot = { project: Project; savedAt: number | null };

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') return reject(new Error('IndexedDB is unavailable. Download a .moduleproj file to save your work.'));
    const request = indexedDB.open(AUTOSAVE_DATABASE, 1);
    let blocked = false;
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE);
    };
    request.onerror = () => reject(new Error(`Cannot open autosave storage: ${request.error?.message ?? 'permission or quota error'}. Download a .moduleproj backup.`));
    request.onblocked = () => { blocked = true; reject(new Error('Autosave storage is blocked by another tab. Close older editor tabs and retry.')); };
    request.onsuccess = () => {
      if (blocked) { request.result.close(); return; }
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
  });
}

function readSnapshot(db: IDBDatabase, key: string): Promise<Snapshot | undefined> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly');
    const request = tx.objectStore(STORE).get(key);
    tx.oncomplete = () => resolve(request.result as Snapshot | undefined);
    tx.onerror = tx.onabort = () => reject(new Error(`Cannot read autosave: ${tx.error?.message ?? 'transaction failed'}.`));
  });
}

let saveQueue: Promise<void> = Promise.resolve();

/** Atomically update latest and a validated preceding snapshot. Errors reach the UI. */
export function saveAutosave(project: Project): Promise<void> {
  // Encode immediately: later editor changes cannot replace this committed snapshot.
  const encoded = encodeProject(project);
  // Attach a rejection handler now even if a preceding save keeps the queue busy.
  const prepared = encoded.then(bytes => ({ bytes }), error => ({ error }));
  const operation = saveQueue.then(async () => {
    const result = await prepared;
    if ('error' in result) throw result.error;
    const bytes = result.bytes;
    const db = await openDatabase();
    try {
      const previous = await readSnapshot(db, 'latest');
      let good: Snapshot = { bytes, savedAt: Date.now() };
      if (previous) {
        try { await decodeProject(previous.bytes); good = previous; }
        catch {
          const recovery = await readSnapshot(db, 'last-known-good');
          if (recovery) {
            try { await decodeProject(recovery.bytes); good = recovery; } catch { /* Current validated save repairs both corrupt records. */ }
          }
        }
      }
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE, 'readwrite');
        tx.oncomplete = () => resolve();
        tx.onerror = tx.onabort = () => reject(new Error(`Autosave failed: ${tx.error?.message ?? 'quota or transaction error'}. Your previous recovery snapshot was not changed; download a .moduleproj backup.`));
        try {
          tx.objectStore(STORE).put(good, 'last-known-good');
          tx.objectStore(STORE).put({ bytes, savedAt: Date.now() } satisfies Snapshot, 'latest');
        } catch (error) {
          tx.abort();
          reject(new Error(`Autosave failed: ${error instanceof Error ? error.message : String(error)}. Download a .moduleproj backup.`));
        }
      });
    } finally { db.close(); }
  });
  saveQueue = operation.catch(() => undefined);
  return operation;
}

async function load(key: string): Promise<RecoverySnapshot | null> {
  await saveQueue;
  const db = await openDatabase();
  try {
    const saved = await readSnapshot(db, key);
    if (!saved) return null;
    try {
      const project = await decodeProject(saved.bytes);
      return { project, savedAt: typeof saved.savedAt === 'number' && saved.savedAt > 0 && Number.isFinite(new Date(saved.savedAt).getTime()) ? saved.savedAt : null };
    }
    catch (error) {
      throw new Error(`${key === 'latest' ? 'Latest autosave is unreadable; try Recover last-known-good.' : 'Recovery snapshot is unreadable; open a downloaded project.'} ${error instanceof Error ? error.message : String(error)}`);
    }
  } finally { db.close(); }
}

export function loadAutosaveSnapshot(): Promise<RecoverySnapshot | null> { return load('latest'); }
export function loadRecoverySnapshot(): Promise<RecoverySnapshot | null> { return load('last-known-good'); }
export async function loadAutosave(): Promise<Project | null> { return (await loadAutosaveSnapshot())?.project ?? null; }
export async function loadRecovery(): Promise<Project | null> { return (await loadRecoverySnapshot())?.project ?? null; }

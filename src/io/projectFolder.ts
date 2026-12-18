export interface ProjectFileHandle {
  createWritable(): Promise<Pick<FileSystemWritableFileStream, 'write' | 'close' | 'abort'>>;
}
export interface ProjectDirectory {
  name: string;
  queryPermission(options: { mode: 'readwrite' }): Promise<PermissionState>;
  requestPermission(options: { mode: 'readwrite' }): Promise<PermissionState>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<ProjectFileHandle>;
}
export interface ProjectFolder {
  directory: ProjectDirectory;
}
type DirectoryPickerWindow = Window & {
  showDirectoryPicker?: (options: { id: string; mode: 'readwrite' }) => Promise<ProjectDirectory>;
};

export function safeFileStem(name: string): string {
  const stem = name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '-').trim().replace(/[. ]+$/, '') || 'module';
  return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(stem) ? `_${stem}` : stem;
}

export function folderSavingSupported(): boolean {
  return typeof window !== 'undefined' && typeof (window as DirectoryPickerWindow).showDirectoryPicker === 'function';
}

export async function chooseProjectFolder(): Promise<ProjectFolder | null> {
  if (!folderSavingSupported()) throw new Error('Picking an export folder is not supported here. Use browser downloads instead.');
  try {
    const directory = await (window as DirectoryPickerWindow).showDirectoryPicker!({ id: 'module-studio-exports', mode: 'readwrite' });
    return { directory };
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') return null;
    throw error;
  }
}

/** Call from the Save/Export gesture, before potentially slow encoding loses activation. */
export async function ensureFolderWriteAccess(folder: ProjectFolder): Promise<void> {
  const options = { mode: 'readwrite' } as const;
  if (await folder.directory.queryPermission(options) === 'granted') return;
  if (await folder.directory.requestPermission(options) !== 'granted')
    throw new Error(`Write permission for "${folder.directory.name}" was not granted. Choose an export folder again or switch to Downloads.`);
}

export async function findFolderFile(folder: ProjectFolder, name: string): Promise<ProjectFileHandle | undefined> {
  if (!name || /[<>:"/\\|?*\x00-\x1f]/.test(name) || /[. ]$/.test(name) ||
    /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name))
    throw new Error('Choose a valid filename without directories or reserved Windows names.');
  try {
    return await folder.directory.getFileHandle(name);
  } catch (error) {
    if (!(error instanceof DOMException && error.name === 'NotFoundError')) throw error;
  }
}

export async function commitFileBytes(file: ProjectFileHandle, data: Uint8Array | ArrayBuffer, requireCurrent: () => void): Promise<void> {
  requireCurrent();
  const stream = await file.createWritable();
  try {
    requireCurrent();
    await stream.write(data instanceof Uint8Array ? new Uint8Array(data).buffer : data);
    requireCurrent();
    await stream.close();
  } catch (error) {
    try { await stream.abort(); }
    catch (abortError) {
      throw new AggregateError([error, abortError],
        `File save failed and its temporary write could not be aborted. ${error instanceof Error ? error.message : String(error)}`);
    }
    throw error;
  }
}


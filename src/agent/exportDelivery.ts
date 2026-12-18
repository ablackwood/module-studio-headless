import type { AgentResult } from './api';
import type { ExportReport } from '../io/export';
import { downloadBrowserFile } from '../io/browserDownload';
import { openWorkspaceViewer } from '../io/viewerHandoff';
import { safeFileStem } from '../io/projectFolder';

export async function deliverExportArtifacts(name: string, revision: number, artifacts: {
  glbBytes: ArrayBuffer; sidecarBytes?: Uint8Array; report: ExportReport;
}, destination: 'downloads' | 'workspace'): Promise<AgentResult<unknown>> {
  const stem = safeFileStem(name), { glbBytes, sidecarBytes, report } = artifacts;
  if (destination === 'workspace') {
    try {
      await openWorkspaceViewer(async () => ({ glb: new File([glbBytes], `${stem}.glb`, { type: 'model/gltf-binary' }),
        ...(sidecarBytes ? { mechanism: new File([new Uint8Array(sidecarBytes)], `${stem}.mechanism.json`, { type: 'application/json' }) } : {}) }));
      return { ok: true, revision, result: { destination: 'workspace', status: 'initiated', report,
        note: 'Browser-owned blob transfer initiated. Viewer consumption is not acknowledged by this API.' } };
    } catch (error) { return { ok: false, code: 'WORKSPACE_HANDOFF_FAILED', error: error instanceof Error ? error.message : String(error) }; }
  }
  const files: { filename: string; byteLength: number; status: 'initiated' | 'failed'; error?: string }[] = [];
  for (const [filename, bytes, mime] of [
    [`${stem}.glb`, glbBytes, 'model/gltf-binary'],
    ...(sidecarBytes ? [[`${stem}.mechanism.json`, sidecarBytes, 'application/json'] as const] : []),
  ] as const) {
    try { downloadBrowserFile(bytes, filename, mime); files.push({ filename, byteLength: bytes.byteLength, status: 'initiated' }); }
    catch (error) { files.push({ filename, byteLength: bytes.byteLength, status: 'failed', error: error instanceof Error ? error.message : String(error) }); }
  }
  if (files.some(file => file.status === 'failed')) return { ok: false, code: 'PARTIAL_DOWNLOAD', error: 'One or more browser downloads failed.', details: { files, report } };
  return { ok: true, revision, result: { files, report,
    note: 'Downloads initiated; no filesystem destination/completion or two-file transaction guarantee.' } };
}

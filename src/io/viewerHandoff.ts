/** A browser-owned blob URL transfers the export without uploading or downloading a file. */
export interface WorkspaceArtifacts { glb: File; mechanism?: File }
export async function openWorkspaceViewer(createFile: () => Promise<File | WorkspaceArtifacts>): Promise<void> {
  const viewer = window.open('about:blank', '_blank');
  if (!viewer) throw new Error('Allow pop-ups for this editor to open the integration viewer.');
  viewer.opener = null;
  viewer.document.title = 'Preparing integration viewer';
  viewer.document.body.textContent = 'Preparing the current workspace model…';
  let url: string | undefined;
  let mechanismUrl: string | undefined;
  try {
    const result = await createFile();
    const file = result instanceof File ? result : result.glb;
    if (viewer.closed) throw new Error('The integration viewer was closed before the model was ready.');
    url = URL.createObjectURL(file);
    const fragment = new URLSearchParams({ workspace: url, name: file.name });
    if (!(result instanceof File) && result.mechanism) {
      mechanismUrl = URL.createObjectURL(result.mechanism);
      fragment.set('mechanism', mechanismUrl);
      fragment.set('mechanismName', result.mechanism.name);
    }
    viewer.location.replace(`/viewer.html#${fragment}`);
    // The viewer revokes after reading; also expire transfers that never reach it.
    const transferredUrl = url;
    setTimeout(() => URL.revokeObjectURL(transferredUrl), 60_000);
    if (mechanismUrl) {
      const transferredMechanism = mechanismUrl;
      setTimeout(() => URL.revokeObjectURL(transferredMechanism), 60_000);
    }
  } catch (error) {
    if (url) URL.revokeObjectURL(url);
    if (mechanismUrl) URL.revokeObjectURL(mechanismUrl);
    viewer.close();
    throw error;
  }
}

export async function readWorkspaceArtifacts(): Promise<WorkspaceArtifacts | null> {
  const fragment = new URLSearchParams(window.location.hash.slice(1));
  const url = fragment.get('workspace');
  if (url === null) return null;
  const mechanism = fragment.get('mechanism');
  if (![url, ...(mechanism ? [mechanism] : [])].every(value => value.startsWith(`blob:${window.location.origin}/`))) {
    throw new Error('The workspace model must be a local browser-owned GLB.');
  }
  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error('Could not read the workspace model. Open the viewer again from the editor.');
    const glb = new File([await response.blob()], fragment.get('name') || 'workspace.glb', { type: 'model/gltf-binary' });
    if (!mechanism) return { glb };
    const sidecar = await fetch(mechanism);
    if (!sidecar.ok) throw new Error('Could not read the workspace mechanism. Open the viewer again from the editor.');
    return { glb, mechanism: new File([await sidecar.blob()], fragment.get('mechanismName') || 'workspace.mechanism.json', { type: 'application/json' }) };
  } finally {
    URL.revokeObjectURL(url);
    if (mechanism) URL.revokeObjectURL(mechanism);
    window.history.replaceState(null, '', window.location.pathname + window.location.search);
  }

}

export async function readWorkspaceGlb(): Promise<File | null> {
  return (await readWorkspaceArtifacts())?.glb ?? null;
}

export function downloadBrowserFile(data: Uint8Array | ArrayBuffer, name: string, type: string): void {
  const bytes = data instanceof Uint8Array ? new Uint8Array(data).buffer : data;
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

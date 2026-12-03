import type { App } from '@/core/app';
import { dirname, normalizePath } from '@/core/path';

/** Creates a folder chain when it is missing. */
export async function ensureFolder(app: App, folder: string): Promise<void> {
  if (folder && !app.vault.exists(folder)) await app.vault.createFolder(folder);
}

/** Creates a note at `path`, making parent folders first. Fails when the path is taken. */
export async function createNoteAt(app: App, path: string, content: string) {
  path = normalizePath(path);
  await ensureFolder(app, dirname(path));
  return app.vault.create(path, content);
}

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Reports a failure as an error notice and logs it. */
export function reportError(app: App, what: string, err: unknown): void {
  console.error(what, err);
  app.ui.notice(`${what}: ${errorMessage(err)}`, { kind: 'error' });
}

/** Offers the text for download in the browser or webview. */
export function downloadBlob(name: string, data: BlobPart, type: string): void {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

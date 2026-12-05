import type { App } from '@/core/app';
import type { VaultEntry } from '@/core/vault';
import { basename, joinPath, normalizePath } from '@/core/path';
import { configurationStamp, excludedAttachment, scanAttachments, type AttachmentScan, type ScanOptions } from './scanner';

export interface TrashReceipt { path: string; recovery: string }
export interface AttachmentActionResult { completed: string[]; skipped: string[]; failed: string[]; receipts: TrashReceipt[] }
export interface AttachmentActionOptions extends ScanOptions { mutationProgress?: (done: number, total: number) => void; possible?: string[] }

export function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  if (size < 1024 * 1024 * 1024) return `${(size / (1024 * 1024)).toFixed(1)} MB`;
  return `${(size / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

export async function trashAttachments(app: App, entries: VaultEntry[], options: AttachmentActionOptions = {}): Promise<AttachmentActionResult> {
  entries = entries.map((entry) => ({ ...entry, stat: { ...entry.stat } }));
  const explicit = new Set(options.possible);
  const result: AttachmentActionResult = { completed: [], skipped: [], failed: [], receipts: [] };
  if (!entries.length || !await app.ui.confirm({
    title: explicit.size ? 'Delete possibly referenced attachments' : 'Delete unused attachments',
    message: `Move ${entries.length} attachment${entries.length === 1 ? '' : 's'} (${formatBytes(entries.reduce((n, e) => n + e.stat.size, 0))}) to ${app.settings.store.files.trash === 'system' && app.fs.systemTrash ? 'system trash' : 'vault recovery'}? Each file is checked again before deletion.${explicit.size ? ' The selected files may be referenced by broken links. Deleting them can remove the intended link targets.' : ''}`,
    confirmLabel: 'Delete attachments', danger: true,
  })) return result;
  let revision = 0;
  let deleting = '';
  const off = [
    ...(['create', 'modify', 'rename', 'loaded'] as const).map((event) => app.vault.on(event, () => revision++)),
    app.vault.on('delete', (entry) => { if (entry.path !== deleting) revision++; }),
  ];
  const buffers = () => app.workspace.leaves().map((leaf) => leaf.editor).filter((e) => !!e).map((e) => [e!.path, e!.cm.state.doc] as const);
  const changedBuffers = (before: ReturnType<typeof buffers>) => {
    const after = buffers();
    return after.length !== before.length || after.some((b, i) => b[0] !== before[i][0] || b[1] !== before[i][1]);
  };
  let checked = -1;
  let snapshot: AttachmentScan | undefined;
  let possible = new Set<string>();
  let open = buffers();
  try {
    for (const entry of entries) {
      options.signal?.throwIfAborted();
      if (checked !== revision || changedBuffers(open)) {
        const before = revision;
        open = buffers();
        snapshot = await scanAttachments(app, options);
        possible = new Set(snapshot.possible.map(({ entry }) => entry.path));
        if (before !== revision || changedBuffers(open)) {
          result.skipped.push(...entries.slice(result.completed.length + result.skipped.length + result.failed.length).map((e) => e.path));
          break;
        }
        checked = revision;
      }
      const stat = await app.fs.stat(entry.path);
      const configuration = await configurationStamp(app);
      if (configuration !== snapshot!.configuration) { checked = -1; result.skipped.push(entry.path); continue; }
      if (checked !== revision || changedBuffers(open) || !stat || stat.type !== 'file' || stat.size !== entry.stat.size || stat.mtime !== entry.stat.mtime || snapshot!.errors.length || snapshot!.references.has(entry.path) || (possible.has(entry.path) && !explicit.has(entry.path)) || excludedAttachment(app, entry.path)) {
        result.skipped.push(entry.path);
        continue;
      }
      try {
        const mode = app.settings.store.files.trash === 'system' ? 'system' : 'vault';
        deleting = entry.path;
        const recovery = await app.vault.delete(entry.path, mode);
        if (recovery) result.receipts.push({ path: entry.path, recovery });
        result.completed.push(entry.path);
      } catch { result.failed.push(entry.path); }
      finally { deleting = ''; }
      options.mutationProgress?.(result.completed.length + result.skipped.length + result.failed.length, entries.length);
    }
  } catch (error) {
    if (!options.signal?.aborted) {
      const reached = new Set([...result.completed, ...result.skipped, ...result.failed]);
      result.failed.push(...entries.filter((entry) => !reached.has(entry.path)).map((entry) => entry.path));
      app.ui.notice(`Attachment cleanup stopped: ${String(error)}`, { kind: 'error' });
    }
  } finally { off.forEach((stop) => stop()); }
  return result;
}

export async function restoreAttachments(app: App, receipts: TrashReceipt[]): Promise<TrashReceipt[]> {
  const refused: TrashReceipt[] = [];
  for (const item of receipts) {
    try { await app.vault.restoreTrash(item.recovery, item.path); }
    catch { refused.push(item); }
  }
  return refused;
}

export async function keepAttachments(app: App, paths: string[]): Promise<void> {
  app.settings.set('files', 'attachmentIgnore', [...new Set([...(app.settings.store.files.attachmentIgnore ?? []), ...paths])]);
  await app.settings.flush();
}

export async function moveAttachments(app: App, entries: VaultEntry[]): Promise<void> {
  const value = await app.ui.prompt({ title: 'Move attachments to folder', placeholder: 'Attachments', confirmLabel: 'Move' });
  if (value === null) return;
  const folder = normalizePath(value);
  if (folder.split('/').some((p) => p.startsWith('.'))) throw new Error('Choose a visible folder inside the vault.');
  const destinations = new Set<string>();
  for (const entry of entries) {
    const dest = joinPath(folder, basename(entry.path));
    if (destinations.has(dest.toLowerCase())) throw new Error(`More than one selected file would become "${dest}".`);
    destinations.add(dest.toLowerCase());
    if (dest !== entry.path && app.vault.findCaseInsensitive(dest)) throw new Error(`"${dest}" already exists.`);
  }
  for (const leaf of app.workspace.leaves()) await leaf.editor?.save?.();
  const completed: { from: string; to: string }[] = [];
  try {
    for (const entry of entries) {
      const dest = joinPath(folder, basename(entry.path));
      if (entry.path === dest) continue;
      await app.files.rename(entry.path, dest);
      completed.push({ from: entry.path, to: dest });
    }
  } catch (error) {
    for (const move of completed.reverse()) await app.files.rename(move.to, move.from);
    throw error;
  }
}

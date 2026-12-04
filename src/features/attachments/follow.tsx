import { createSignal, onCleanup, Show } from 'solid-js';
import type { App } from '@/core/app';
import { attachmentFolder, existingAttachmentFolder } from '@/core/attachmentPath';
import { renameFile, type FileApp } from '@/core/fileRename';
import { folderForNote } from '@/core/folderNotes';
import { isInside, isMarkdown, joinPath, normalizePath } from '@/core/path';
import { metadataIdle } from '@/core/metadata';
import { Button } from '@/ui/primitives/controls';
import { VirtualList } from '@/ui/primitives/VirtualList';
import { scanAttachments } from './scanner';
import { extraReferenceRewriter } from './followReferences';
import { FollowEdits } from './followEdits';
import './attachments.css';

export interface AttachmentMove { from: string; to: string }
export interface FollowPlan { moves: AttachmentMove[]; skipped: string[] }

export async function planAttachmentMove(app: FileApp, source: string, destination: string): Promise<FollowPlan> {
  const files = app.settings.store.files;
  const plan: FollowPlan = { moves: [], skipped: [] };
  const oldFolder = existingAttachmentFolder(app.vault, attachmentFolder(files, source));
  const newFolder = existingAttachmentFolder(app.vault, attachmentFolder(files, destination));
  if (!oldFolder || oldFolder.toLowerCase() === newFolder.toLowerCase()) return plan;
  const scan = await scanAttachments(app);
  if (scan.errors.length) throw new Error(`Attachments could not be checked: ${scan.errors.join('; ')}`);
  for (const entry of app.vault.all()) {
    if (entry.isFolder || isMarkdown(entry.path) || !isInside(entry.path, oldFolder)) continue;
    const sources = scan.references.get(entry.path);
    if (scan.computed.has(entry.path) || (sources && (sources.size !== 1 || !sources.has(source)))) { plan.skipped.push(entry.path); continue; }
    const to = joinPath(newFolder, entry.path.slice(oldFolder.length + 1));
    if (app.vault.findCaseInsensitive(to)) throw new Error(`"${to}" already exists. No files moved.`);
    plan.moves.push({ from: entry.path, to });
  }
  return plan;
}

function preview(app: FileApp, moves: AttachmentMove[]): Promise<boolean> {
  return new Promise((resolve) => {
    let answered = false;
    app.ui.modal({ title: 'Move note attachments', content: (close) => {
      const finish = (value: boolean) => { answered = true; resolve(value); close(); };
      onCleanup(() => { if (!answered) resolve(false); });
      return <div class="att-dialog"><p>{moves.length} {moves.length === 1 ? 'attachment' : 'attachments'} will move with the note.</p>
        <div class="att-preview"><VirtualList items={moves} rowHeight={64}>{(move) => <p><code>{move.from}</code><br /><span>to </span><code>{move.to}</code></p>}</VirtualList></div>
        <div class="att-actions"><Button onClick={() => finish(false)}>Cancel</Button><Button variant="primary" onClick={() => finish(true)}>Move files</Button></div>
      </div>;
    } });
  });
}

export async function renameWithAttachments(app: FileApp, path: string, destination: string, detach = false): Promise<number> {
  const files = app.settings.store.files;
  const newPath = normalizePath(destination);
  if (!files.attachmentsFollowNote || !isMarkdown(path) || app.vault.get(path)?.isFolder || !(files.attachmentLocation === 'note' || files.attachmentFolder.includes('{{notename}}'))) return renameFile(app, path, newPath, detach);
  // A folder note renames together with its folder, which carries the attachments inside it.
  if (!detach && folderForNote(app.vault, files, path)) return renameFile(app, path, newPath);
  if (path === newPath) return 0;
  if (app.vault.findCaseInsensitive(newPath) && path.toLowerCase() !== newPath.toLowerCase()) throw new Error(`"${newPath}" already exists`);
  const workspace = (app as Partial<App>).workspace;
  for (const leaf of workspace?.leaves() ?? []) await leaf.editor?.save?.();
  let plan = await planAttachmentMove(app, path, newPath);
  if (!plan.moves.length) return renameFile(app, path, newPath, detach);
  if (plan.moves.length + 1 > 5) {
    if (!await preview(app, plan.moves)) return 0;
    const fresh = await planAttachmentMove(app, path, newPath);
    if (JSON.stringify(fresh.moves) !== JSON.stringify(plan.moves)) throw new Error('Attachment references changed. Run the move again to review them.');
    plan = fresh;
  }
  const steps = [...plan.moves, { from: path, to: newPath }];
  const edits = new FollowEdits(app);
  const rewriteExtra = extraReferenceRewriter(app, await app.vault.read(path), path, newPath, plan.moves);
  const completed: AttachmentMove[] = [];
  const restore = async () => {
    await edits.check();
    for (const step of [...completed].reverse()) {
      await app.vault.rename(step.to, step.from);
      edits.renamed(step.to, step.from);
    }
    await edits.restore();
  };
  try {
    for (const step of steps) {
      try {
        await renameFile(app, step.from, step.to, true, true, edits.apply);
        edits.renamed(step.from, step.to);
        completed.push(step);
      } catch (error) {
        if (!app.vault.exists(step.from) && app.vault.exists(step.to)) {
          edits.renamed(step.from, step.to);
          completed.push(step);
        }
        throw error;
      }
    }
    await edits.apply(newPath, rewriteExtra);
  } catch (error) {
    try { await restore(); }
    catch (rollback) { throw new Error(`${String(error)} Rollback stopped: ${String(rollback)}`); }
    throw error;
  }
  app.ui.modal({ title: 'Note and attachments moved', content: () => {
    const [busy, setBusy] = createSignal(false);
    const [message, setMessage] = createSignal(`${plan.moves.length} attachment${plan.moves.length === 1 ? '' : 's'} moved.${plan.skipped.length ? ` ${plan.skipped.length} attachment${plan.skipped.length === 1 ? '' : 's'} with shared or computed references stayed in place.` : ''}`);
    const [undone, setUndone] = createSignal(false);
    const undo = async () => {
      setBusy(true);
      try {
        for (const leaf of workspace?.leaves() ?? []) await leaf.editor?.save?.();
        for (const step of steps) if (app.vault.exists(step.from) || !app.vault.exists(step.to)) throw new Error('A file path changed after the move. Undo was skipped.');
        await restore();
        await metadataIdle(app.metadata);
        setUndone(true);
        setMessage('Restored the note and its attachments.');
      } catch (error) { setMessage(String(error)); }
      finally { setBusy(false); }
    };
    return <div class="att-dialog"><p role="status">{message()}</p><Show when={!undone()}><Button disabled={busy()} onClick={() => void undo()}>Undo move</Button></Show></div>;
  } });
  return edits.changedFiles;
}

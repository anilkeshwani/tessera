import type { App } from '@/core/app';
import { basename, dirname, isInside, isMarkdown, joinPath, stem } from '@/core/path';
import type { VaultEntry } from '@/core/vault';
import { fuzzy } from '@/ui/primitives/fuzzy';
import { wsOf } from '@/ui/shell/leafMenu';
import { folderOption } from './suggestRows';

export async function newNote(app: App, folder?: string, opts?: { target?: 'current' | 'tab' }): Promise<VaultEntry | null> {
  try {
    const entry = await app.files.createNote({ folder, sourcePath: app.workspace.activeFile() });
    await app.workspace.openFile(entry.path, { target: opts?.target ?? 'current' });
    return entry;
  } catch (err) {
    app.ui.notice(`Could not create the note: ${(err as Error).message}`, { kind: 'error' });
    return null;
  }
}

export async function newFolder(app: App, parent: string): Promise<VaultEntry | null> {
  try {
    const path = app.vault.availablePath(parent, 'Untitled', '');
    return await app.vault.createFolder(path);
  } catch (err) {
    app.ui.notice(`Could not create the folder: ${(err as Error).message}`, { kind: 'error' });
    return null;
  }
}

export async function duplicate(app: App, path: string): Promise<VaultEntry | null> {
  const e = app.vault.get(path);
  if (!e) return null;
  try {
    if (e.isFolder) {
      const dest = app.vault.availablePath(dirname(path), `${e.name} copy`, '');
      await app.vault.createFolder(dest);
      for (const f of [...app.vault.all()].filter((x) => isInside(x.path, path) && x.path !== path)) {
        const target = dest + f.path.slice(path.length);
        if (f.isFolder) await app.vault.createFolder(target);
        else await app.vault.create(target, await app.vault.readBinary(f.path));
      }
      return app.vault.get(dest) ?? null;
    }
    const dest = app.vault.availablePath(dirname(path), e.stem, e.ext);
    return await app.vault.create(dest, await app.vault.readBinary(path));
  } catch (err) {
    app.ui.notice(`Could not duplicate: ${(err as Error).message}`, { kind: 'error' });
    return null;
  }
}

/** Moves paths into a folder through the link-aware file manager. */
export async function moveInto(app: App, paths: string[], folder: string): Promise<void> {
  // Moving a folder also moves its children; skip paths already covered.
  const roots = paths.filter((p) => !paths.some((q) => q !== p && isInside(p, q)));
  for (const p of roots) {
    if (dirname(p) === folder || isInside(folder, p)) continue;
    const e = app.vault.get(p);
    if (!e) continue;
    const dest = joinPath(folder, e.name);
    if (app.vault.exists(dest)) {
      app.ui.notice(`"${e.name}" already exists in ${folder || 'the vault root'}`, { kind: 'error' });
      continue;
    }
    try {
      await app.files.rename(p, dest);
    } catch (err) {
      app.ui.notice(`Could not move "${e.name}": ${(err as Error).message}`, { kind: 'error' });
    }
  }
}

/** Folder picker, then move. */
export function pickFolderAndMove(app: App, paths: string[]): void {
  if (!paths.length) return;
  const folders = ['', ...app.vault.folders().map((f) => f.path)].filter((f) => !paths.some((p) => isInside(f, p)));
  app.ui.suggest<string>({
    placeholder: paths.length === 1 ? `Move "${basename(paths[0])}" to...` : `Move ${paths.length} items to...`,
    items: (q) => {
      if (!q) return folders.slice(0, 200);
      return folders
        .map((f) => ({ f, m: fuzzy(q, f || '/') }))
        .filter((x) => x.m)
        .sort((a, b) => b.m!.score - a.m!.score)
        .slice(0, 200)
        .map((x) => x.f);
    },
    render: (f, q) => folderOption(f, q),
    onChoose: (f) => void moveInto(app, paths, f),
    instructions: [{ key: '↵', label: 'move' }, { key: 'esc', label: 'cancel' }],
  });
}

export async function deletePaths(app: App, paths: string[]): Promise<void> {
  const roots = paths.filter((p) => !paths.some((q) => q !== p && isInside(p, q)));
  if (roots.length > 1 && app.settings.store.files.confirmDelete) {
    const ok = await app.ui.confirm({ title: `Delete ${roots.length} items?`, confirmLabel: 'Delete', danger: true });
    if (!ok) return;
    // Confirmed once for the whole batch, so go straight to the vault.
    for (const p of roots) {
      try {
        await app.vault.delete(p, app.settings.store.files.trash);
      } catch (err) {
        app.ui.notice(`Could not delete: ${(err as Error).message}`, { kind: 'error' });
      }
    }
    return;
  }
  for (const p of roots) {
    try {
      await app.files.delete(p);
    } catch (err) {
      app.ui.notice(`Could not delete: ${(err as Error).message}`, { kind: 'error' });
    }
  }
}

/** Copies files dropped from the operating system into a vault folder. */
export async function importFiles(app: App, files: FileList | File[], folder: string): Promise<void> {
  let n = 0;
  for (const f of [...files]) {
    try {
      const data = new Uint8Array(await f.arrayBuffer());
      if (isMarkdown(f.name)) {
        const dot = f.name.lastIndexOf('.');
        await app.vault.create(app.vault.availablePath(folder, f.name.slice(0, dot), f.name.slice(dot + 1).toLowerCase()), data);
      } else await app.files.saveAttachment(f.name, data, app.workspace.activeFile() ?? '', 'drop', folder);
      n++;
    } catch (err) {
      app.ui.notice(`Could not import "${f.name}": ${(err as Error).message}`, { kind: 'error' });
    }
  }
  if (n) app.ui.notice(n === 1 ? 'Imported 1 file' : `Imported ${n} files`);
}

export function revealInOs(app: App, path: string): (() => void) | null {
  const fs = app.fs as typeof app.fs & { reveal?: (p: string) => Promise<void> };
  if (!fs.absolutePath || !fs.reveal) return null;
  return () => void fs.reveal!(path).catch((err) => app.ui.notice(`Could not reveal: ${(err as Error).message}`, { kind: 'error' }));
}

export async function renamePrompt(app: App, path: string): Promise<void> {
  const e = app.vault.get(path);
  if (!e) return;
  const v = await app.ui.prompt({ title: e.isFolder ? 'Rename folder' : 'Rename file', value: e.isFolder ? e.name : e.ext === 'md' ? e.stem : e.name, confirmLabel: 'Rename' });
  if (v === null) return;
  const name = v.trim();
  if (!name) return;
  const newName = e.isFolder || e.ext !== 'md' ? name : `${name}.md`;
  const dest = joinPath(dirname(path), newName);
  if (dest === path) return;
  try {
    await app.files.rename(path, dest);
  } catch (err) {
    app.ui.notice(`Could not rename: ${(err as Error).message}`, { kind: 'error' });
  }
}

export function displayName(e: VaultEntry, showAllExtensions: boolean): string {
  if (e.isFolder) return e.name;
  if (e.ext === 'md') return e.stem;
  return showAllExtensions ? e.name : stem(e.path);
}

export function revealActiveInExplorer(app: App): void {
  const f = app.workspace.activeFile();
  if (f) wsOf(app).revealInExplorer?.(f);
}

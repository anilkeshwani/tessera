import type { App } from '@/core/app';
import { updateFrontmatter } from '@/core/frontmatter';
import { deletePath, formatPath, getPath, parsePath, renamePathKey, resolvePath, setPath } from '@/core/metadata/propertyPath';
import { propertyTypes } from '@/core/metadata/propertyTypes';
import type { PropertyType } from '@/core/metadata/types';
import { runBulk } from '../shared/bulk/BulkDialog';
import type { BulkJob, TransformResult } from '../shared/bulk/engine';
import { coerceValue, TYPE_LABELS } from './typeLogic';

/**
 * Vault-wide property actions with the same preview, apply and undo flow as tag edits: rename a
 * property (or a nested key, addressed by dot path), delete it, or change its type and convert
 * every value. Each note changes through the surgical frontmatter writer.
 */

function notesWith(app: App, path: string): string[] {
  const out: string[] = [];
  for (const f of app.vault.markdownFiles()) {
    const fm = app.metadata.getCache(f.path)?.frontmatter;
    if (fm && resolvePath(fm, path)) out.push(f.path);
  }
  return out;
}

function frontmatterEdit(text: string, fn: (fm: Record<string, unknown>) => boolean): TransformResult | null {
  let hit = false;
  const next = updateFrontmatter(text, (fm) => {
    hit = fn(fm);
  });
  return hit && next !== text ? { text: next, count: 1 } : null;
}

const label = (path: string) => `"${path}"`;

/** Type store key: the plain name at the top level, the escaped dot path below it (as in the Properties widget). */
function storeKey(path: string): string {
  const segs = parsePath(path);
  return segs.length === 1 ? segs[0] : path;
}

export function renamePropertyJob(app: App, path: string, newKey: string): BulkJob {
  const segs = parsePath(path);
  const parent = segs.slice(0, -1);
  const newPath = formatPath([...parent, newKey]);
  const paths = notesWith(app, path);
  let clashes = 0;
  for (const p of paths) {
    const fm = app.metadata.getCache(p)?.frontmatter;
    if (fm && newKey.toLowerCase() !== segs[segs.length - 1].toLowerCase() && resolvePath(fm, newPath)) clashes++;
  }
  const types = propertyTypes(app);
  return {
    title: `Rename property ${label(path)} to ${label(newPath)}`,
    action: 'Rename property',
    done: `Renamed ${label(path)} to ${label(newPath)}`,
    undoLabel: 'Undo property rename',
    unit: ['property', 'properties'],
    paths,
    warning: clashes ? `${clashes === 1 ? '1 note already has' : `${clashes.toLocaleString()} notes already have`} a property named ${label(newPath)}; those notes are skipped.` : undefined,
    transform: (text) => frontmatterEdit(text, (fm) => renamePathKey(fm, path, newKey)),
    afterApply: () => types.rename(storeKey(path), storeKey(newPath)),
    revert: () => types.rename(storeKey(newPath), storeKey(path)),
  };
}

export function deletePropertyJob(app: App, path: string): BulkJob {
  return {
    title: `Delete property ${label(path)} from all notes`,
    action: 'Delete property',
    done: `Deleted ${label(path)}`,
    undoLabel: 'Undo property delete',
    unit: ['property', 'properties'],
    paths: notesWith(app, path),
    danger: true,
    transform: (text) => frontmatterEdit(text, (fm) => deletePath(fm, path)),
  };
}

export function changeTypeJob(app: App, path: string, type: PropertyType): BulkJob {
  const types = propertyTypes(app);
  const previous = types.overrides()[storeKey(path).toLowerCase()] ?? null;
  return {
    title: `Change ${label(path)} to ${TYPE_LABELS[type]}`,
    action: 'Change type',
    done: `Changed ${label(path)} to ${TYPE_LABELS[type]}`,
    undoLabel: 'Undo type change',
    unit: ['value', 'values'],
    paths: notesWith(app, path),
    warning: 'Values that cannot be converted become empty. Notes whose values already fit are left as they are.',
    transform: (text) =>
      frontmatterEdit(text, (fm) => {
        const resolved = resolvePath(fm, path);
        if (!resolved) return false;
        const cur = getPath(fm, path);
        const next = coerceValue(cur, type);
        if (JSON.stringify(next) === JSON.stringify(cur)) return false;
        return setPath(fm, formatPath(resolved), next);
      }),
    afterApply: () => types.set(storeKey(path), type),
    revert: () => types.set(storeKey(path), previous),
  };
}

/** Assigns the type everywhere. With values to convert, the preview dialog runs first; otherwise it applies at once. */
export async function changePropertyType(app: App, path: string, type: PropertyType): Promise<void> {
  const job = changeTypeJob(app, path, type);
  const needs = job.paths.some((p) => {
    const v = getPath(app.metadata.getCache(p)?.frontmatter, path);
    return JSON.stringify(coerceValue(v, type)) !== JSON.stringify(v);
  });
  if (!needs) {
    await propertyTypes(app).set(storeKey(path), type);
    return;
  }
  await runBulk(app, job);
}

export async function renamePropertyInVault(app: App, path: string): Promise<void> {
  const segs = parsePath(path);
  const last = segs[segs.length - 1];
  const input = await app.ui.prompt({ title: `Rename property ${label(path)}`, value: last, confirmLabel: 'Preview' });
  const to = input?.trim();
  if (!to || to === last) return;
  await runBulk(app, renamePropertyJob(app, path, to));
}

export async function deletePropertyInVault(app: App, path: string): Promise<void> {
  await runBulk(app, deletePropertyJob(app, path));
}

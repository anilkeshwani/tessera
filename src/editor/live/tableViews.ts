import type { App } from '@/core/app';

export interface TableViewState { position: number; fingerprint: string; widths: number[]; sticky: boolean }
type Saved = Record<string, TableViewState[] | undefined>;
const KEY = 'tableViews';

export function tableFingerprint(header: readonly string[]): string { return header.map(h => h.trim()).join('\u001f'); }

export function tableViewState(app: App | null, path: string, position: number, header: string[]): TableViewState {
  const fingerprint = tableFingerprint(header);
  const stored = app?.settings.data?.<Saved>(KEY, {})?.[path];
  const candidates = Array.isArray(stored) ? stored.filter(v => v && typeof v.fingerprint === 'string' && Number.isFinite(v.position) && Array.isArray(v.widths)) : [];
  const found = candidates.filter(v => v.fingerprint === fingerprint).sort((a, b) => Math.abs(a.position - position) - Math.abs(b.position - position))[0];
  return found ? { ...found, widths: found.widths.map(w => Number.isFinite(w) && w > 0 ? w : 0), sticky: found.sticky === true } : { position, fingerprint, widths: [], sticky: false };
}

export function saveTableView(app: App | null, path: string, old: TableViewState, next: TableViewState): void {
  if (!app) return;
  const saved = app.settings.data<Saved>(KEY, {});
  const rows = (saved[path] ?? []).filter(v => !(v.position === old.position && v.fingerprint === old.fingerprint));
  app.settings.setData(KEY, { ...saved, [path]: [...rows, { ...next, widths: [...next.widths] }] });
}

export function installTableViews(app: App): () => void {
  const saved = app.settings.data<Saved>(KEY, {});
  const stale = Object.keys(saved).filter(path => saved[path] && !app.vault.exists(path));
  if (stale.length) app.settings.setData(KEY, { ...saved, ...Object.fromEntries(stale.map(path => [path, undefined])) });
  const rename = app.vault.on('rename', (entry, old) => {
    const data = app.settings.data<Saved>(KEY, {});
    if (!data[old]) return;
    const next = { ...data, [entry.path]: data[old], [old]: undefined }; app.settings.setData(KEY, next);
  });
  const remove = app.vault.on('delete', entry => {
    const data = app.settings.data<Saved>(KEY, {});
    if (!data[entry.path]) return;
    const next = { ...data, [entry.path]: undefined }; app.settings.setData(KEY, next);
  });
  return () => { rename(); remove(); };
}

import { createMemo, createSignal, createUniqueId, For, onCleanup, onMount, Show } from 'solid-js';
import type { App } from '@/core/app';
import type { VaultEntry } from '@/core/vault';
import { dirname, IMAGE_EXTS } from '@/core/path';
import { Button, Select, TextInput } from '@/ui/primitives/controls';
import { VirtualList, type VirtualListHandle } from '@/ui/primitives/VirtualList';
import { Icon } from '@/ui/Icon';
import { scanAttachments, type AttachmentScan, type MissingAttachment } from './scanner';
import { formatBytes, keepAttachments, moveAttachments, restoreAttachments, trashAttachments, type TrashReceipt } from './actions';
import './attachments.css';

function Thumbnail(props: { app: App; entry: VaultEntry }) {
  const [url, setUrl] = createSignal('');
  let disposed = false;
  onMount(() => {
    if (IMAGE_EXTS.has(props.entry.ext)) void props.app.vault.resourceUrl(props.entry.path).then((value) => {
      if (disposed) { if (value.startsWith('blob:')) URL.revokeObjectURL(value); }
      else setUrl(value);
    }).catch(() => {});
  });
  onCleanup(() => { disposed = true; if (url().startsWith('blob:')) URL.revokeObjectURL(url()); });
  return <div class="att-thumbnail"><Show when={url()} fallback={<Icon name="file" />}><img src={url()} alt="" loading="lazy" /></Show></div>;
}

type Row = { id: string; path: string; entry?: VaultEntry; missing?: MissingAttachment; sources?: string[] };

export function AttachmentsView(props: { app: App }) {
  const app = props.app;
  const id = createUniqueId();
  const [scan, setScan] = createSignal<AttachmentScan>();
  const [tab, setTab] = createSignal<'unused' | 'possible' | 'missing'>('unused');
  const [busy, setBusy] = createSignal(false);
  const [progress, setProgress] = createSignal({ done: 0, total: 0 });
  const [phase, setPhase] = createSignal('Checking references');
  const [status, setStatus] = createSignal('');
  const [filter, setFilter] = createSignal('');
  let filterInput!: HTMLInputElement;
  const [type, setType] = createSignal('');
  const [folder, setFolder] = createSignal('');
  const [sort, setSort] = createSignal('path');
  const [selected, setSelected] = createSignal(new Set<string>());
  const [active, setActive] = createSignal(0);
  const [receipts, setReceipts] = createSignal<TrashReceipt[]>([]);
  const [rowHeight, setRowHeight] = createSignal(64);
  const [possibleRowHeight, setPossibleRowHeight] = createSignal(rowHeight());
  let root!: HTMLDivElement;
  let list: VirtualListHandle | undefined;
  let controller: AbortController | undefined;
  let filterTimer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  let anchor = 0;
  const progressUpdate = (done: number, total: number) => {
    if (done === total || done % 24 === 0) { setPhase('Checking references'); setProgress({ done, total }); }
  };
  const refresh = async () => {
    controller?.abort();
    const current = controller = new AbortController();
    setBusy(true); setStatus(''); setProgress({ done: 0, total: 0 });
    try {
      const result = await scanAttachments(app, { signal: current.signal, progress: progressUpdate });
      if (!disposed && controller === current) { setScan(result); setSelected(new Set<string>()); setActive(0); }
    } catch (error) { if (!disposed) setStatus(current.signal.aborted ? 'Scan canceled. Refresh to check the vault again.' : String(error)); }
    finally { if (!disposed && controller === current) setBusy(false); }
  };
  onMount(() => {
    setRowHeight(parseFloat(getComputedStyle(root).getPropertyValue('--att-row-height')) || 64);
    setPossibleRowHeight(parseFloat(getComputedStyle(root).getPropertyValue('--att-possible-row-height')) || rowHeight());
    void refresh();
  });
  onCleanup(() => { disposed = true; controller?.abort(); clearTimeout(filterTimer); });
  const unused = () => scan()?.unused ?? [];
  const filtered = () => !!(filter() || (tab() === 'unused' && (type() || folder())));
  const clearFilters = () => {
    clearTimeout(filterTimer);
    setFilter(''); setType(''); setFolder(''); setActive(0);
    filterInput.value = '';
    filterInput.focus();
  };
  const types = createMemo(() => [...new Set(unused().map((e) => e.ext))].sort());
  const folders = createMemo(() => [...new Set(unused().map((e) => dirname(e.path)))].sort());
  const rows = createMemo<Row[]>(() => {
    if (tab() === 'possible') return (scan()?.possible ?? []).filter(({ entry }) => entry.path.toLowerCase().includes(filter().toLowerCase())).map(({ entry, sources }) => ({ id: entry.path, path: entry.path, entry, sources }));
    const query = filter().toLowerCase();
    if (tab() === 'missing') return (scan()?.missing ?? []).filter((m) => `${m.source} ${m.target}`.toLowerCase().includes(query)).map((m) => ({ id: `${m.source}:${m.from}`, path: m.source, missing: m }));
    const entries = unused().filter((e) => (!type() || e.ext === type()) && (folder() === '' || (dirname(e.path) || '/') === folder()) && e.path.toLowerCase().includes(query));
    const order = sort();
    entries.sort((a, b) => (order === 'size' ? b.stat.size - a.stat.size : order === 'modified' ? b.stat.mtime - a.stat.mtime : 0) || a.path.localeCompare(b.path));
    return entries.map((entry) => ({ id: entry.path, path: entry.path, entry }));
  });
  const selectedEntries = () => [...unused(), ...(scan()?.possible.map(({ entry }) => entry) ?? [])].filter((entry) => selected().has(entry.path));
  const totalSize = createMemo(() => unused().reduce((sum, entry) => sum + entry.stat.size, 0));
  const changeTab = (value: 'unused' | 'possible' | 'missing') => { setTab(value); setSelected(new Set<string>()); setActive(0); anchor = 0; };
  const toggle = (path: string) => setSelected((before) => { const next = new Set(before); next.has(path) ? next.delete(path) : next.add(path); return next; });
  const preview = (row: Row) => {
    if (row.missing) void app.workspace.openFile(row.path, { target: 'tab', state: { mode: 'source', line: row.missing.line, select: { from: row.missing.from, to: row.missing.to } } });
    else void app.workspace.openFile(row.path, { target: 'tab' });
  };
  const showSources = (sources: string[]) => app.ui.modal({ title: 'Referencing notes', content: (close) => <div class="att-preview"><VirtualList items={sources} rowHeight={rowHeight()}>{(source) => <div class="att-row"><button onClick={() => { close(); void app.workspace.openFile(source, { target: 'tab' }); }}>{source}</button></div>}</VirtualList></div> });
  const key = (event: KeyboardEvent) => {
    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLButtonElement) return;
    const count = rows().length;
    if (!count) return;
    const current = Math.min(active(), count - 1);
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a' && tab() === 'unused') {
      event.preventDefault(); setSelected(new Set(rows().map((row) => row.path))); return;
    }
    if (event.key === ' ' && (event.ctrlKey || event.metaKey) && tab() !== 'missing') {
      event.preventDefault(); toggle(rows()[current].path); return;
    }
    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); preview(rows()[current]); return; }
    let next = current;
    if (event.key === 'ArrowDown') next++;
    else if (event.key === 'ArrowUp') next--;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = count - 1;
    else return;
    event.preventDefault(); next = Math.max(0, Math.min(count - 1, next));
    if (event.shiftKey && tab() === 'unused') setSelected(new Set(rows().slice(Math.min(anchor, next), Math.max(anchor, next) + 1).map((row) => row.path)));
    else anchor = next;
    setActive(next); list?.scrollToIndex(next);
  };
  const run = async (action: 'trash' | 'keep' | 'move' | 'undo') => {
    if (busy()) return;
    setBusy(true); setStatus('');
    controller = new AbortController();
    try {
      if (action === 'trash') {
        const result = await trashAttachments(app, selectedEntries(), { possible: tab() === 'possible' ? [...selected()] : [], signal: controller.signal, progress: progressUpdate, mutationProgress: (done, total) => { setPhase('Deleting attachments'); setProgress({ done, total }); } });
        setReceipts((old) => [...old, ...result.receipts]);
        setStatus(`${result.completed.length} deleted. ${result.skipped.length} skipped after re-checking. ${result.failed.length} failed.${result.skipped.length ? ` Skipped: ${result.skipped.join(', ')}.` : ''}`);
        const gone = new Set(result.completed);
        setScan((before) => before && ({ ...before, unused: before.unused.filter((entry) => !gone.has(entry.path)), possible: before.possible.filter(({ entry }) => !gone.has(entry.path)) }));
      } else if (action === 'keep') {
        const paths = [...selected()];
        await keepAttachments(app, paths);
        setScan((before) => before && ({ ...before, unused: before.unused.filter((entry) => !selected().has(entry.path)), possible: before.possible.filter(({ entry }) => !selected().has(entry.path)) }));
        setStatus(`${paths.length} attachment${paths.length === 1 ? '' : 's'} kept. Manage kept paths in Files and links settings.`);
      } else if (action === 'undo') {
        const old = receipts();
        const refused = await restoreAttachments(app, old);
        setReceipts(refused);
        const result = await scanAttachments(app, { signal: controller.signal, progress: progressUpdate });
        setScan(result);
        setStatus(`${old.length - refused.length} attachment${old.length - refused.length === 1 ? '' : 's'} restored.${refused.length ? ` ${refused.length} could not be restored because their paths changed.` : ''}`);
      } else {
        await moveAttachments(app, selectedEntries());
        setScan(await scanAttachments(app, { signal: controller.signal, progress: progressUpdate }));
        setStatus('Attachment move finished.');
      }
      setSelected(new Set<string>());
      setActive(0);
      anchor = 0;
    } catch (error) { setStatus(controller.signal.aborted ? 'Operation canceled. Completed changes remain available to undo.' : String(error)); }
    finally { if (!disposed) setBusy(false); }
  };
  return <div ref={root} class="att-view" data-scan-ms={scan()?.elapsedMs} data-scan-slice-ms={scan()?.maxSliceMs}>
    <header class="att-header"><div><h2>Attachment manager</h2><p>{scan() ? `${unused().length} unused attachment${unused().length === 1 ? '' : 's'}, ${formatBytes(totalSize())} reclaimable.` : 'Check attachment references across the vault.'}</p></div>
      <Button icon="refresh-cw" disabled={busy()} onClick={() => void refresh()}>Refresh</Button></header>
    <div class="att-tabs" role="tablist" aria-label="Attachment reports" onKeyDown={(e) => {
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); const tabs = ['unused', 'possible', 'missing'] as const; changeTab(tabs[(tabs.indexOf(tab()) + (e.key === 'ArrowRight' ? 1 : 2)) % 3]); (e.currentTarget.querySelector('[aria-selected="true"]') as HTMLElement)?.focus(); }
    }}><button id={`${id}-unused-tab`} role="tab" aria-selected={tab() === 'unused'} aria-controls={`${id}-report`} tabIndex={tab() === 'unused' ? 0 : -1} onClick={() => changeTab('unused')}>Unused attachments</button>
      <button id={`${id}-possible-tab`} role="tab" aria-selected={tab() === 'possible'} aria-controls={`${id}-report`} tabIndex={tab() === 'possible' ? 0 : -1} onClick={() => changeTab('possible')}>Possibly referenced by a broken link ({scan()?.possible.length ?? 0})</button>
      <button id={`${id}-missing-tab`} role="tab" aria-selected={tab() === 'missing'} aria-controls={`${id}-report`} tabIndex={tab() === 'missing' ? 0 : -1} onClick={() => changeTab('missing')}>Missing attachments ({scan()?.missing.length ?? 0})</button></div>
    <div class="att-filters"><TextInput ref={(el) => { filterInput = el; }} value={filter()} type="search" live placeholder="Filter paths" aria-label="Filter attachment paths" onChange={(value) => { clearTimeout(filterTimer); filterTimer = setTimeout(() => { setFilter(value); setActive(0); }, 120); }} />
      <Show when={tab() === 'unused'}><Select value={type()} options={[{ value: '', label: 'All types' }, ...types().map((ext) => ({ value: ext, label: ext || 'No extension' }))]} onChange={(v) => { setType(v); setActive(0); }} aria-label="Attachment type" />
        <Select value={folder()} options={[{ value: '', label: 'All folders' }, ...folders().map((path) => ({ value: path || '/', label: path || 'Vault root' }))]} onChange={(v) => { setFolder(v); setActive(0); }} aria-label="Attachment folder filter" />
        <Select value={sort()} options={[{ value: 'path', label: 'Path' }, { value: 'size', label: 'Largest first' }, { value: 'modified', label: 'Recently modified' }]} onChange={setSort} aria-label="Sort attachments" /></Show></div>
    <div class="att-progress-slot"><Show when={busy()}><div class="att-progress" role="status"><progress max={progress().total || 1} value={progress().done} aria-label={phase()} /><span>{phase()}: {progress().done} of {progress().total}</span><Button onClick={() => controller?.abort()}>Cancel</Button></div></Show></div>
    <Show when={scan()?.errors.length}><div class="att-errors" role="alert"><p>Some sources could not be checked. No files are listed as unused.</p><For each={scan()!.errors}>{(error) => <p>{error}</p>}</For></div></Show>
    <Show when={scan()?.warnings.length}><div class="att-status" role="status"><For each={scan()!.warnings}>{(warning) => <p>{warning}</p>}</For></div></Show>
    <Show when={status()}><p class="att-status" role="status">{status()}</p></Show>
    <div id={`${id}-report`} role="tabpanel" aria-labelledby={`${id}-${tab()}-tab`} class="att-report">
      <Show when={tab() !== 'missing'}><div class="att-actions"><Show when={tab() === 'unused'}><label><input class="db-check" type="checkbox" aria-label="Select all filtered attachments" checked={!!rows().length && rows().every((row) => selected().has(row.path))} onChange={(e) => setSelected(e.currentTarget.checked ? new Set(rows().map((row) => row.path)) : new Set<string>())} />Select all</label></Show><span>{selected().size} selected</span>
        <Button disabled={busy() || !selected().size} onClick={() => void run('keep')}>Keep</Button><Button disabled={busy() || !selected().size} onClick={() => void run('move')}>Move to folder</Button><Button disabled={busy() || !selected().size} onClick={() => void run('trash')}>Delete</Button>
        <Show when={receipts().length}><Button disabled={busy()} onClick={() => void run('undo')}>Undo delete</Button></Show></div></Show>
      <Show when={tab() === 'possible'}><p class="att-help">These files may be referenced by broken links. Check the referencing notes before selecting files to delete. Select all excludes this group.</p></Show>
      <Show when={rows().length}><p class="att-help" id={`${id}-keyboard-help`}>Arrow keys navigate. Shift+arrows select a range. Ctrl+Space or Cmd+Space selects a file. Enter or Space opens a preview.</p></Show>
      <Show when={rows().length} fallback={<div class="att-empty">
        <Icon name={filtered() ? 'search' : 'paperclip'} />
        <h3>{busy() ? 'Checking attachments' : filtered() ? 'No matching attachments' : tab() === 'possible' ? 'No possible references' : `No ${tab()} attachments`}</h3>
        <p>{busy() ? 'Checking references across the vault.' : filtered() ? 'Change the filters to see more attachments.' : tab() === 'unused' ? 'Every checked attachment is referenced or kept.' : tab() === 'possible' ? 'No checked attachments have possible references from broken links.' : 'All checked attachment references have a file.'}</p>
        <Show when={!busy() && filtered()}><Button onClick={clearFilters}>Clear filters</Button></Show>
      </div>}>
        <div class="att-grid" role="grid" aria-label={tab() === 'unused' ? 'Unused attachments' : tab() === 'possible' ? 'Possibly referenced by a broken link' : 'Missing attachments'} aria-rowcount={rows().length + (tab() === 'unused' ? 1 : 0)} aria-colcount={tab() !== 'missing' ? 5 : 1} aria-multiselectable={tab() !== 'missing'} tabIndex={0} aria-describedby={`${id}-keyboard-help`} aria-activedescendant={`${id}-row-${active()}`} onKeyDown={key}>
          <Show when={tab() === 'unused'}><div class="att-columns" role="row" aria-rowindex={1}><span role="columnheader" aria-colspan={3} class="att-path">Attachment</span><span role="columnheader" class="att-size">Size</span><span role="columnheader" class="att-date">Modified</span></div></Show>
          <VirtualList items={rows()} rowHeight={tab() === 'possible' ? possibleRowHeight() : rowHeight()} ref={(handle) => { list = handle; }}>
            {(row, index) => <div id={`${id}-row-${index()}`} role="row" aria-rowindex={index() + (tab() === 'unused' ? 2 : 1)} aria-selected={selected().has(row.path)} class="att-row" classList={{ 'is-active': index() === active() }} onClick={() => { setActive(index()); anchor = index(); }}>
              <Show when={row.entry} keyed>{(entry) => <><div role="gridcell"><input class="db-check" type="checkbox" aria-label={`Select ${entry.path}`} checked={selected().has(entry.path)} onChange={() => toggle(entry.path)} /></div><div role="gridcell"><Thumbnail app={app} entry={entry} /></div></>}</Show>
              <div role="gridcell" class="att-path"><button onClick={() => preview(row)}>{row.missing?.target ?? row.path}</button><Show when={row.sources}>{(sources) => <button onClick={() => sources().length === 1 ? void app.workspace.openFile(sources()[0], { target: 'tab' }) : showSources(sources())}>{sources()[0]}{sources().length > 1 ? ` and ${sources().length - 1} more notes` : ''}</button>}</Show><Show when={row.missing}><span>{row.path}, line {row.missing!.line + 1}</span></Show></div>
              <Show when={row.entry} keyed>{(entry) => <><span role="gridcell" class="att-size">{formatBytes(entry.stat.size)}</span><time role="gridcell" dateTime={new Date(entry.stat.mtime).toISOString()}>{new Date(entry.stat.mtime).toLocaleDateString()}</time></>}</Show>
            </div>}
          </VirtualList>
        </div>
      </Show>
    </div>
  </div>;
}

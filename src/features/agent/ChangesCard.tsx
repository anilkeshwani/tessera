import { For, Show } from 'solid-js';
import type { App } from '@/core/app';
import { Button } from '@/ui/primitives/controls';
import type { AgentController, ChangesItem } from './controller';
import type { AgentFileChange, AgentSession } from './types';

const LETTER: Record<AgentFileChange['status'], string> = { added: 'A', modified: 'M', deleted: 'D' };
const count = (n: number) => `${n} ${n === 1 ? 'file' : 'files'}`;

export function ChangesCard(props: { app: App; controller: AgentController; session: AgentSession; item: ChangesItem }) {
  const busy = () => props.session.status() !== 'idle';
  const restore = async (paths?: string[]) => {
    const { app, session, item } = props;
    const n = paths?.length ?? item.files.length;
    const ok = await app.ui.confirm({
      title: `Restore ${count(n)} to how ${n === 1 ? 'it was' : 'they were'} before this turn? Your own edits to ${n === 1 ? 'it' : 'them'} since then are lost too.`,
      confirmLabel: 'Restore',
      danger: true,
    });
    if (!ok) return;
    try {
      // The session adds its own note to the transcript.
      await session.restore(item.from, paths ?? item.files.map((f) => f.path));
    } catch (err) {
      app.ui.notice(`Could not restore: ${(err as Error).message}`, { kind: 'error' });
    }
  };
  const open = async (path: string) => {
    if (!props.app.vault.exists(path)) {
      // Dot files are not indexed, so the review is the one place that can show them.
      if (await props.app.vault.fs.stat(path)) return props.controller.review(props.item, path);
      return props.app.ui.notice(`${path} no longer exists.`);
    }
    void props.app.workspace.openFile(path).catch((err) => props.app.ui.notice(`Could not open ${path}: ${(err as Error).message}`, { kind: 'error' }));
  };
  return (
    <div class="ag-changes">
      <div class="ag-changes-head">
        <span>{count(props.item.files.length)} changed</span>
        <Button variant="ghost" disabled={busy()} onClick={() => void restore()}>Restore all</Button>
      </div>
      <ul class="ag-changes-list">
        <For each={props.item.files}>
          {(file) => (
            <li class="ag-change" data-status={file.status}>
              <span class="ag-change-status" role="img" aria-label={file.status} title={file.status}>{LETTER[file.status]}</span>
              <button type="button" class="ag-change-name" title={file.path} onClick={() => void open(file.path)}>{file.path}</button>
              <span class="ag-change-count">
                <Show when={!file.binary} fallback="binary">
                  <span class="ag-added">+{file.added}</span> <span class="ag-removed">{`\u2212${file.removed}`}</span>
                </Show>
              </span>
              <span class="ag-change-actions">
                <Button variant="ghost" aria-label={`Review ${file.path}`} onClick={() => props.controller.review(props.item, file.path)}>Review</Button>
                <Button variant="ghost" aria-label={`Restore ${file.path}`} disabled={busy()} onClick={() => void restore([file.path])}>Restore</Button>
              </span>
            </li>
          )}
        </For>
      </ul>
    </div>
  );
}

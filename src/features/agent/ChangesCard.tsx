import { createSignal, For, Show } from 'solid-js';
import type { App } from '@/core/app';
import { basename, dirname } from '@/core/path';
import { Button, IconButton } from '@/ui/primitives/controls';
import type { AgentController, ChangesItem } from './controller';
import { revertQuestion } from './review/revertQuestion';
import type { AgentFileChange, AgentSession } from './types';

const LETTER: Record<AgentFileChange['status'], string> = { added: 'A', modified: 'M', deleted: 'D' };
/** A turn can change thousands of files, and a row for each would stall the pane. */
const FIRST_ROWS = 100;
const MORE_ROWS = 500;
const count = (n: number) => `${n} ${n === 1 ? 'file' : 'files'}`;

export function ChangesCard(props: { app: App; agent: AgentController; session: AgentSession; item: ChangesItem }) {
  const [limit, setLimit] = createSignal(FIRST_ROWS);
  const more = () => Math.min(MORE_ROWS, props.item.files.length - limit());
  /** Any agent, because a revert would change files under one that works. */
  const busy = () => props.agent.hub.turnRunning();
  const revert = async (files: readonly AgentFileChange[]) => {
    const { app, session, item } = props;
    const paths = files.map((f) => f.path);
    if (!(await app.ui.confirm(revertQuestion(paths, files.filter((f) => f.status === 'added').map((f) => f.path))))) return;
    try {
      // The session adds its own note to the transcript.
      await session.restore(item.from, paths);
    } catch (err) {
      app.ui.notice(`Could not revert: ${(err as Error).message}`, { kind: 'error' });
    }
  };
  const counts = (file: AgentFileChange) => (file.binary ? 'binary' : `${file.added} added, ${file.removed} removed`);
  return (
    <div class="ag-changes">
      <div class="ag-changes-head">
        <span>{count(props.item.files.length)} changed</span>
        <Button variant="ghost" disabled={busy()} onClick={() => void revert(props.item.files)}>Revert all</Button>
      </div>
      <Show when={props.item.overlapped}>
        <p class="ag-changes-note">Another agent was working during this turn, so some of these changes may be its.</p>
      </Show>
      <ul class="ag-changes-list">
        <For each={props.item.files.slice(0, limit())}>
          {(file) => (
            <li class="ag-change" data-status={file.status}>
              <button type="button" class="ag-change-open" title={file.path} aria-label={`Review ${file.path}, ${file.status}, ${counts(file)}`} onClick={() => props.agent.review(props.item, file.path)}>
                <span class="ag-change-status">{LETTER[file.status]}</span>
                <span class="ag-change-name">{basename(file.path)}</span>
                <span class="ag-change-dir">{dirname(file.path)}</span>
                <span class="ag-change-count">
                  <Show when={!file.binary} fallback="binary">
                    <span class="ag-added">+{file.added}</span> <span class="ag-removed">{`\u2212${file.removed}`}</span>
                  </Show>
                </span>
              </button>
              <IconButton icon="undo-2" label={`Revert ${file.path}`} disabled={busy()} onClick={() => void revert([file])} />
            </li>
          )}
        </For>
      </ul>
      <Show when={more() > 0}>
        <Button variant="ghost" onClick={() => setLimit(limit() + MORE_ROWS)}>Show {more()} more</Button>
      </Show>
    </div>
  );
}

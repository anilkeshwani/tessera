import { createResource, For, Show } from 'solid-js';
import type { App } from '@/core/app';
import type { GitCommit, GitCommitFile } from '@/platform/gitNative';
import { Icon } from '@/ui/Icon';
import { Button } from '@/ui/primitives/controls';
import type { GitStore } from '../api';
import type { GitFlows } from '../flows';
import { absoluteDate, relativeDate, shortHash } from './format';
import { RefChips } from './RefChips';
import type { RefChip } from './refs';

const STATUS_LABEL: Record<string, string> = { A: 'Added', M: 'Modified', D: 'Deleted', R: 'Renamed', C: 'Copied', T: 'Type changed', U: 'Conflict' };

export interface CommitActions {
  openChanges(hash: string, paths?: string[]): void;
  select(hash: string): void;
  chips(commit: GitCommit): RefChip[];
}

function Person(props: { role: string; name: string; email: string; date: number }) {
  return (
    <div class="gh-meta-row">
      <span class="gh-meta-label">{props.role}</span>
      <span class="gh-meta-value">
        <span class="gh-meta-name">{props.name}</span>
        <span class="gh-meta-email">{props.email}</span>
        <span class="gh-meta-date" title={relativeDate(props.date)}>
          {absoluteDate(props.date)}
        </span>
      </span>
    </div>
  );
}

function FileRow(props: { file: GitCommitFile; onOpen: () => void }) {
  const i = () => props.file.path.lastIndexOf('/');
  return (
    <button type="button" class="gh-file" onClick={props.onOpen} title={props.file.origPath ? `${props.file.origPath} to ${props.file.path}` : props.file.path}>
      <span class={`gh-status gh-status-${props.file.status}`} title={STATUS_LABEL[props.file.status] ?? props.file.status}>
        {props.file.status}
      </span>
      <span class="gh-file-name">{props.file.path.slice(i() + 1)}</span>
      <Show when={i() > 0}>
        <span class="gh-file-dir">{props.file.path.slice(0, i())}</span>
      </Show>
    </button>
  );
}

/** The selected commit: message, fuller metadata, changed files and actions. */
export function CommitDetail(props: { app: App; store: GitStore; flows: GitFlows; commit: GitCommit; actions: CommitActions; onClose?: () => void }) {
  const [details] = createResource(
    () => props.commit.hash,
    async (hash) => {
      const git = props.store.native;
      if (!git) return null;
      return git.commitDetails(props.store.vaultId, hash);
    },
  );
  // The list row already holds the message and dates; the resource adds the file list and any fuller body.
  const commit = () => details()?.commit ?? props.commit;
  const files = () => details()?.files ?? [];
  const hash = () => props.commit.hash;
  return (
    <section class="gh-detail" aria-label="Commit details">
      <header class="gh-detail-head">
        <h2 class="gh-detail-subject">{commit().subject || '(no message)'}</h2>
        <Show when={props.onClose}>
          <button type="button" class="icon-btn" aria-label="Close details" onClick={props.onClose}>
            <Icon name="x" size={14} />
          </button>
        </Show>
      </header>
      <Show when={commit().body.trim()}>
        <pre class="gh-detail-body">{commit().body.trim()}</pre>
      </Show>
      <div class="gh-actions">
        <Button variant="primary" icon="file-search" onClick={() => props.actions.openChanges(hash())}>
          Open changes
        </Button>
        <Button onClick={() => void props.flows.cherryPick(hash())}>Cherry-pick</Button>
        <Button onClick={() => void props.flows.revertCommit(hash())}>Revert</Button>
        <Button onClick={() => void props.flows.checkoutCommit(hash())}>Checkout</Button>
        <Button onClick={() => void props.flows.createBranch(hash())}>Branch here</Button>
        <Button onClick={() => void props.flows.createTag(hash())}>Tag here</Button>
        <Button icon="copy" onClick={() => void props.flows.copyHash(hash())}>
          Copy hash
        </Button>
      </div>
      <div class="gh-meta">
        <Person role="Author" name={commit().authorName} email={commit().authorEmail} date={commit().authorDate} />
        <Person role="Committer" name={commit().committerName} email={commit().committerEmail} date={commit().committerDate} />
        <div class="gh-meta-row">
          <span class="gh-meta-label">Commit</span>
          <button type="button" class="gh-hash" title="Copy hash" onClick={() => void props.flows.copyHash(hash())}>
            {hash()}
          </button>
        </div>
        <Show when={commit().parents.length}>
          <div class="gh-meta-row">
            <span class="gh-meta-label">{commit().parents.length > 1 ? 'Parents' : 'Parent'}</span>
            <span class="gh-meta-value">
              <For each={commit().parents}>
                {(p) => (
                  <button type="button" class="gh-hash" onClick={() => props.actions.select(p)}>
                    {shortHash(p)}
                  </button>
                )}
              </For>
            </span>
          </div>
        </Show>
        <Show when={props.actions.chips(commit()).length}>
          <div class="gh-meta-row">
            <span class="gh-meta-label">Refs</span>
            <span class="gh-meta-value">
              <RefChips chips={props.actions.chips(commit())} max={20} />
            </span>
          </div>
        </Show>
      </div>
      <div class="gh-files-head">
        <span>Changed files</span>
        <Show when={details()}>
          <span class="ps-count">{files().length}</span>
        </Show>
      </div>
      <div class="gh-files">
        <Show when={!details.loading} fallback={<div class="gh-note">Loading files...</div>}>
          <Show when={!details.error} fallback={<div class="gh-note">Could not read the changed files.</div>}>
            <For each={files()} fallback={<div class="gh-note">{commit().parents.length > 1 ? 'A merge commit lists no files of its own.' : 'No files changed.'}</div>}>
              {(f) => <FileRow file={f} onOpen={() => props.actions.openChanges(hash(), f.origPath ? [f.path, f.origPath] : [f.path])} />}
            </For>
          </Show>
        </Show>
      </div>
    </section>
  );
}

import { createEffect, createMemo, createSignal, Index, onCleanup, Show } from 'solid-js';
import type { App } from '@/core/app';
import type { GitStore } from '@/features/git/api';
import { openDiff } from '@/features/git/diff/open';
import { relativeDate, shortHash } from '@/features/git/history/format';
import type { GitCommitFiles } from '@/platform/gitNative';
import { hideTooltip, showTooltip } from '@/ui/primitives/Tooltip';
import { glazeOf, useFolderColors } from './folderColorState';
import { topFolder } from './glaze';
import './commitStrip.css';

export function dominantCommitFolder(paths: readonly string[], toVaultPath: (path: string) => string | null): string {
  const counts = new Map<string, number>();
  for (const path of paths) {
    const vaultPath = toVaultPath(path);
    const folder = vaultPath === null ? '' : topFolder(vaultPath);
    if (folder) counts.set(folder, (counts.get(folder) ?? 0) + 1);
  }
  let dominant = '';
  let most = 0;
  // Insertion order keeps the first path's folder when the final counts tie.
  for (const [folder, count] of counts) {
    if (count > most) {
      dominant = folder;
      most = count;
    }
  }
  return dominant;
}

export default function CommitStrip(props: { app: App; store: GitStore }) {
  const { app, store } = props;
  useFolderColors(app);
  const [commits, setCommits] = createSignal<{ commit: GitCommitFiles; folder: string }[]>([]);
  const [cursor, setCursor] = createSignal(0);
  let strip: HTMLDivElement | undefined;
  const revision = createMemo(() => {
    const repo = store.repo();
    const head = store.status()?.head;
    return repo?.root && head ? JSON.stringify([repo.root, repo.prefix, head]) : null;
  });

  createEffect(() => {
    const key = revision();
    let current = true;
    onCleanup(() => {
      current = false;
      hideTooltip();
    });
    if (!key || !store.native) {
      setCommits([]);
      return;
    }
    void store.native.logFiles(store.vaultId, { limit: 30 }).then(
      (rows) => {
        if (!current) return;
        hideTooltip();
        setCommits(rows.slice(0, 30).map((commit) => ({
          commit,
          folder: dominantCommitFolder(commit.paths, (path) => store.toVaultPath(path)),
        })));
        setCursor((index) => Math.max(0, Math.min(index, rows.length - 1)));
      },
      () => {
        if (!current) return;
        hideTooltip();
        setCommits([]);
      },
    );
  });
  onCleanup(hideTooltip);

  const label = (commit: GitCommitFiles) => `${commit.subject || '(no message)'} · ${relativeDate(commit.authorDate)}`;
  const open = (commit: GitCommitFiles) => {
    hideTooltip();
    openDiff(app, { request: { kind: 'commit', ref: commit.hash }, title: `${shortHash(commit.hash)} ${commit.subject}` });
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const last = commits().length - 1;
    let next = cursor();
    switch (event.key) {
      case 'ArrowLeft': case 'ArrowUp': next = Math.max(0, next - 1); break;
      case 'ArrowRight': case 'ArrowDown': next = Math.min(last, next + 1); break;
      case 'Home': next = 0; break;
      case 'End': next = last; break;
      case 'Enter': {
        event.preventDefault();
        event.stopPropagation();
        const selected = commits()[next];
        if (selected) open(selected.commit);
        return;
      }
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
    setCursor(next);
    strip?.querySelectorAll<HTMLButtonElement>('button')[next]?.focus();
  };

  return (
    <Show when={commits().length}>
      <div class="cs-head">
        <span class="cs-title">Last {commits().length} commits</span>
        <span class="cs-note">by folder touched</span>
      </div>
      <div ref={strip} class="cs-strip" role="toolbar" aria-label="Recent commits, newest first" aria-orientation="horizontal" onKeyDown={onKeyDown}>
        <Index each={commits()}>
          {(item, index) => (
            <button
              type="button"
              class="cs-tile"
              data-glaze={glazeOf(item().folder, true) || undefined}
              aria-label={label(item().commit)}
              tabIndex={cursor() === index ? 0 : -1}
              onFocus={(event) => {
                setCursor(index);
                showTooltip(event.currentTarget, label(item().commit));
              }}
              onBlur={hideTooltip}
              onPointerEnter={(event) => showTooltip(event.currentTarget, label(item().commit), event)}
              onPointerLeave={hideTooltip}
              onPointerDown={hideTooltip}
              onClick={() => open(item().commit)}
            />
          )}
        </Index>
      </div>
      <div class="cs-dates" aria-hidden="true">
        <span>{relativeDate(commits()[commits().length - 1].commit.authorDate)}</span>
        <span>{relativeDate(commits()[0].commit.authorDate)}</span>
      </div>
    </Show>
  );
}

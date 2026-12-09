import { createMemo, createSignal, For, onCleanup, Show } from 'solid-js';
import { render } from 'solid-js/web';
import type { App } from '@/core/app';
import { openFileFor } from '../shared/common';
import { parseClock, todayDay } from './model/days';
import { parseQuery, runQuery } from './model/query';
import type { Task } from './model/task';
import { editTasks, setStatusOf, toggleTasks } from './actions';
import { applyDateChoice } from './editorCommands';
import { taskSettings } from './settings';
import type { TaskIndex } from './taskIndex';
import { TaskRow } from './TasksPane';
import { openDatePopover, openStatusPopover } from './ui/popovers';

const PAGE = 100;

/** Lines about the note holding the block; the query language itself knows nothing of notes. */
function scope(src: string, sourcePath: string): { rest: string; keep: (t: Task) => boolean } {
  const folder = sourcePath.includes('/') ? sourcePath.slice(0, sourcePath.lastIndexOf('/')) : '';
  let keep = (_t: Task) => true;
  const rest = src.split(/\r?\n/).filter((l) => {
    const m = /^\s*(?:in|from) this (note|file|folder)\s*$/i.exec(l);
    if (!m) return true;
    keep = m[1].toLowerCase() === 'folder' ? (t) => (folder ? t.path.startsWith(folder + '/') : !t.path.includes('/')) : (t) => t.path === sourcePath;
    return false;
  }).join('\n');
  return { rest, keep };
}

/** A live task list inside a note, from a ```tasks block. */
export function QueryBlock(props: { app: App; index: TaskIndex; source: string; sourcePath: string }) {
  const { app, index } = props;
  const [today, setToday] = createSignal(todayDay());
  const timer = setInterval(() => setToday(todayDay()), 60_000);
  onCleanup(() => clearInterval(timer));
  const [ready, setReady] = createSignal(false);
  void index.ready.then(() => setReady(true));
  const parsed = createMemo(() => {
    const { rest, keep } = scope(props.source, props.sourcePath);
    return { q: parseQuery(rest, today()), keep };
  });
  // A block without a limit shows the first PAGE matches, so a broad query cannot render thousands of rows.
  const [pages, setPages] = createSignal(1);
  const result = createMemo(() => {
    index.version();
    const { q, keep } = parsed();
    const capped = q.limit === undefined ? { ...q, limit: PAGE * pages() } : q;
    return runQuery(capped, index.all().filter(keep), { today: today(), blocked: index.blocked });
  });
  const explicit = () => parsed().q.limit !== undefined;
  const shown = () => result().groups.reduce((n, g) => n + g.tasks.length, 0);
  const pickDate = (t: Task, el: HTMLElement) => {
    const rem = t.reminder;
    openDatePopover({
      anchor: el, today: today(), day: t.due, repeat: t.recurrence,
      time: rem ? parseClock(rem.length > 10 ? rem.slice(11) : rem) ?? undefined : undefined,
      onApply: (c) => {
        void editTasks(app, index, [t], (l) => applyDateChoice(l, c, taskSettings(app).format));
        if (c.time != null) void import('./reminders/permission').then((m) => m.ensurePermission(app));
      },
    });
  };
  return (
    <div class="tk-block" data-query-errors={parsed().q.errors.length || undefined}>
      <div class="tk-block-head">
        <span class="tk-block-title">Tasks</span>
        <Show when={ready()}><span>{result().total === shown() ? `${result().total}` : `${shown()} of ${result().total}`}</span></Show>
      </div>
      <Show when={parsed().q.errors.length}>
        <div class="tk-block-errors" role="note">
          Not understood, so left out: <For each={parsed().q.errors}>{(e, i) => <>{i() ? ', ' : ''}line {e.line} <code>{e.text}</code></>}</For>
        </div>
      </Show>
      <Show when={ready()} fallback={<div class="tk-block-empty">Reading tasks…</div>}>
        <For each={result().groups}>{(g) => (
          <>
            <Show when={g.title}><div class="tk-block-group">{g.title}</div></Show>
            <For each={g.tasks}>{(t) => (
              <TaskRow app={app} index={index} row={{ kind: 'task', key: `${t.path}:${t.line}`, task: t, depth: 0 }} today={today()} cursor={false} selected={false}
                showFile={t.path !== props.sourcePath}
                onClick={(e) => openFileFor(app, t.path, e, { state: { line: t.line } })}
                onToggle={() => void toggleTasks(app, index, [t])}
                onDate={(el) => pickDate(t, el)}
                onStatus={(el) => openStatusPopover(el, t.status, (s) => void setStatusOf(app, index, [t], s))}
                onMenu={(e) => { e.preventDefault(); openStatusPopover({ x: e.clientX, y: e.clientY }, t.status, (s) => void setStatusOf(app, index, [t], s)); }}
                onDragStart={(e) => e.preventDefault()} onDragEnd={() => {}} />
            )}</For>
          </>
        )}</For>
        <Show when={!shown()}><div class="tk-block-empty">No matching tasks.</div></Show>
        <Show when={shown() < result().total}>
          <div class="tk-block-more">
            <Show when={!explicit()} fallback={<>{result().total - shown()} more not shown (limit).</>}>
              <button type="button" class="tk-block-show" onClick={() => setPages((n) => n + 1)}>Show {Math.min(PAGE, result().total - shown())} more</button>
              <span> of {result().total - shown()} not shown</span>
            </Show>
          </div>
        </Show>
      </Show>
    </div>
  );
}

export function renderQueryBlock(app: App, index: TaskIndex, source: string, el: HTMLElement, sourcePath: string): () => void {
  el.classList.add('tk-block-host');
  return render(() => <QueryBlock app={app} index={index} source={source} sourcePath={sourcePath} />, el);
}


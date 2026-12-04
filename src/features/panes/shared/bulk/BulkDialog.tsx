import { createSignal, For, Match, onCleanup, onMount, Show, Switch } from 'solid-js';
import { render } from 'solid-js/web';
import type { App } from '@/core/app';
import { Icon } from '@/ui/Icon';
import { Button } from '@/ui/primitives/controls';
import { VirtualList } from '@/ui/primitives/VirtualList';
import { apply, scan, undo, type BulkJob, type Cancel, type JournalEntry, type Plan, type PlanItem, type Progress } from './engine';
import './bulk.css';

type Phase = { kind: 'scanning'; progress: Progress } | { kind: 'preview'; plan: Plan } | { kind: 'applying'; plan: Plan; progress: Progress };

const plural = (n: number, [one, many]: [string, string]) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

function ProgressBar(props: { progress: Progress; label: string }) {
  const pct = () => (props.progress.total ? Math.round((props.progress.done / props.progress.total) * 100) : 0);
  return (
    <div class="bw-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct()} aria-label={props.label}>
      <div class="bw-progress-text">
        {props.label} {props.progress.done.toLocaleString()} of {props.progress.total.toLocaleString()}
      </div>
      <div class="bw-progress-track">
        <div class="bw-progress-fill" style={{ width: `${pct()}%` }} />
      </div>
    </div>
  );
}

function Row(props: { item: PlanItem; app: App; close: () => void }) {
  return (
    <div class="bw-row">
      <div class="bw-row-head">
        <button
          type="button"
          class="bw-path"
          title={props.item.path}
          onClick={() => {
            props.close();
            void props.app.workspace.openFile(props.item.path);
          }}
        >
          {props.item.path.replace(/\.md$/i, '')}
        </button>
        <span class="bw-count">{props.item.count}</span>
      </div>
      <div class="bw-snippet bw-before" title={props.item.before}>
        <Icon name="minus" size={12} />
        <span>{props.item.before}</span>
      </div>
      <div class="bw-snippet bw-after" title={props.item.after}>
        <Icon name="plus" size={12} />
        <span>{props.item.after}</span>
      </div>
    </div>
  );
}

/**
 * Opens the preview dialog for a bulk job: scans, lists the affected notes with before and after
 * snippets, applies with progress and cancel, then offers undo.
 */
export function runBulk(app: App, job: BulkJob): Promise<void> {
  return new Promise((resolve) => {
    const [phase, setPhase] = createSignal<Phase>({ kind: 'scanning', progress: { done: 0, total: job.paths.length } });
    const cancel: Cancel = { cancelled: false };
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      resolve();
    };

    const handle = app.ui.modal({
      title: job.title,
      class: 'bw-modal',
      content: (close) => {
        onCleanup(() => {
          // Closing the dialog cancels a scan or an apply in progress; applied notes stay undoable.
          cancel.cancelled = true;
          if (phase().kind !== 'applying') finish();
        });
        onMount(() => {
          void scan(app, job, (p) => setPhase({ kind: 'scanning', progress: p }), cancel).then((plan) => {
            if (plan) setPhase({ kind: 'preview', plan });
          });
        });
        const start = async (plan: Plan) => {
          setPhase({ kind: 'applying', plan, progress: { done: 0, total: plan.items.length } });
          const { journal, failed } = await apply(app, job, plan, (p) => setPhase({ kind: 'applying', plan, progress: p }), cancel);
          const wasCancelled = cancel.cancelled;
          close();
          report(app, job, plan, journal, failed, wasCancelled);
          finish();
        };
        return (
          <div class="dialog-body bw-body">
            <Switch>
              <Match when={phase().kind === 'scanning' && phase()} keyed>
                {(p) => (
                  <>
                    <ProgressBar progress={(p as Extract<Phase, { kind: 'scanning' }>).progress} label="Checking notes" />
                    <div class="dialog-actions">
                      <Button onClick={() => close()}>Cancel</Button>
                    </div>
                  </>
                )}
              </Match>
              <Match when={phase().kind !== 'scanning' && (phase() as Exclude<Phase, { kind: 'scanning' }>)}>
                {(p) => {
                  const plan = () => p().plan;
                  const applying = () => p().kind === 'applying';
                  return (
                    <>
                      <p class="bw-summary" data-testid="bulk-summary">
                        <Show when={plan().items.length} fallback="No notes would change.">
                          {plural(plan().items.length, ['note', 'notes'])} and {plural(plan().total, job.unit)} will change.
                        </Show>
                      </p>
                      <Show when={job.warning}>
                        <div class="bw-warning" role="alert">
                          <Icon name="triangle-alert" size={15} />
                          <span>{job.warning}</span>
                        </div>
                      </Show>
                      <Show when={plan().failed.length}>
                        <div class="bw-warning" role="alert">
                          <Icon name="triangle-alert" size={15} />
                          <span>{plural(plan().failed.length, ['note has', 'notes have'])} invalid properties and will be skipped.</span>
                        </div>
                      </Show>
                      <Show when={plan().items.length}>
                        <div class="bw-list-wrap" style={{ '--bw-list-height': `${plan().items.length * 66 + 10}px` }}>
                          <VirtualList<PlanItem> items={plan().items} rowHeight={66} class="bw-list" aria-label="Affected notes" padding={4}>
                            {(item) => <Row item={item} app={app} close={() => handle.close()} />}
                          </VirtualList>
                        </div>
                      </Show>
                      <Show when={applying()}>
                        <ProgressBar progress={(p() as Extract<Phase, { kind: 'applying' }>).progress} label="Updating notes" />
                      </Show>
                      <div class="dialog-actions">
                        <Show
                          when={applying()}
                          fallback={
                            <>
                              <Button onClick={() => close()}>Cancel</Button>
                              <Button
                                variant={job.danger ? 'danger' : 'primary'}
                                disabled={!plan().items.length}
                                data-testid="bulk-apply"
                                ref={(el) => queueMicrotask(() => el.focus())}
                                onClick={() => void start(plan())}
                              >
                                {job.action}
                              </Button>
                            </>
                          }
                        >
                          <Button data-testid="bulk-cancel" onClick={() => (cancel.cancelled = true)}>
                            Stop
                          </Button>
                        </Show>
                      </div>
                    </>
                  );
                }}
              </Match>
            </Switch>
          </div>
        );
      },
    });
  });
}

function report(app: App, job: BulkJob, plan: Plan, journal: JournalEntry[], failed: string[], cancelled: boolean): void {
  if (failed.length) app.ui.notice(`${plural(failed.length, ['note', 'notes'])} could not be changed`, { kind: 'error' });
  if (!journal.length) {
    if (cancelled) app.ui.notice('Stopped before any note changed');
    return;
  }
  const n = journal.length;
  const message = cancelled
    ? `Stopped after ${plural(n, ['note', 'notes'])} of ${plan.items.length.toLocaleString()}`
    : `${job.done} in ${plural(n, ['note', 'notes'])}`;
  undoToast(message, job.undoLabel, async () => {
    const r = await undo(app, journal, job);
    const skipped = r.skipped.length ? `, ${plural(r.skipped.length, ['note', 'notes'])} changed since and kept` : '';
    app.ui.notice(`Restored ${plural(r.restored, ['note', 'notes'])}${skipped}`);
  });
}

interface Toast {
  id: number;
  message: string;
  label: string;
  run: () => Promise<void>;
}

// One stack per window, created on first use and shared by every vault the window opens.
let stack: { toasts: () => Toast[]; set: (fn: (l: Toast[]) => Toast[]) => void } | null = null;
let toastId = 0;

function toastStack() {
  if (stack) return stack;
  const [toasts, setToasts] = createSignal<Toast[]>([]);
  stack = { toasts, set: setToasts };
  const host = document.createElement('div');
  document.body.appendChild(host);
  const dismiss = (id: number) => setToasts((l) => l.filter((x) => x.id !== id));
  render(
    () => (
      <div class="bw-toast-stack" aria-live="polite">
        <For each={toasts()}>
          {(t) => (
            <div class="bw-toast" role="status" data-testid="bulk-undo-toast">
              <span class="bw-toast-text">{t.message}</span>
              <button
                type="button"
                class="bw-toast-action"
                onClick={() => {
                  dismiss(t.id);
                  void t.run();
                }}
              >
                {t.label}
              </button>
              <button type="button" class="icon-btn bw-toast-close" aria-label="Dismiss" onClick={() => dismiss(t.id)}>
                <Icon name="x" size={14} />
              </button>
            </div>
          )}
        </For>
      </div>
    ),
    host,
  );
  return stack;
}

/** A notice with one action button, kept on screen long enough to reach it. */
export function undoToast(message: string, label: string, run: () => Promise<void>, timeout = 15_000): void {
  const s = toastStack();
  const id = ++toastId;
  s.set((l) => [...l.slice(-2), { id, message, label, run }]);
  setTimeout(() => s.set((l) => l.filter((x) => x.id !== id)), timeout);
}

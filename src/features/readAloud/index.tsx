import { createComponent, createSignal, lazy, Show } from 'solid-js';
import type { App, Feature } from '@/core/app';
import type { Command } from '@/core/commands';
import { isMarkdown } from '@/core/path';
import type { ReadAloudRuntime } from './runtime';

/**
 * Read aloud, the part that loads after startup: commands, menu entries, the settings tab and the
 * status bar item. The player, text preparation and engines load on first use (`runtime.tsx`).
 * The entry chunk holds its manifest record (`lazyFeatures.ts`); names and titles are in `featureText.ts`.
 */

export const READ_ALOUD_ID = 'read-aloud';
const DEV_FLAG = 'tessera:read-aloud-dev';

const SettingsTab = lazy(() => import('./ui/SettingsTab'));
const StatusItem = lazy(() => import('./ui/StatusItem'));

/** Fires on `window` when a measurement ends, so open settings show the figures. */
export const MEASURED_EVENT = 'tessera:read-aloud-measured';
let measuring = false;

/** Runs the engine measurement in the main process, with progress as notices and the table at the end. */
async function measureEngines(app: App, native: NonNullable<NonNullable<Window['tesseraNative']>['readAloud']>, stopReading: () => void): Promise<void> {
  if (measuring) return;
  measuring = true;
  stopReading();
  const off = native.onMeasure?.((line) => app.ui.notice(line, { timeout: 4000 }));
  app.ui.notice('Measuring engines. Reading stays off until this finishes.');
  try {
    const results = await native.measureEngines!();
    const done = results.filter((r) => r.budget).length;
    const failed = results.filter((r) => r.error).map((r) => r.engineId);
    app.ui.notice(results.length ? `Measured ${done} of ${results.length} engines.${failed.length ? ` Failed: ${failed.join(', ')}.` : ''} Settings > Read aloud shows the figures.` : 'No voice lab engine is available to measure.');
  } catch (err) {
    app.ui.notice(`Measuring engines failed: ${(err as Error).message}`, { kind: 'error' });
  } finally {
    off?.();
    measuring = false;
    window.dispatchEvent(new Event(MEASURED_EVENT));
  }
}

export const readAloudFeature: Feature = {
  id: READ_ALOUD_ID,
  name: 'Read aloud',
  description: 'Reads notes aloud with on-device voices.',
  setup(app: App) {
    const [runtime, setRuntime] = createSignal<ReadAloudRuntime | null>(null);
    const [developerOptions, setDeveloperOptions] = createSignal(false);
    /** Where the last context menu opened, for "Read from here". */
    let lastPoint: { x: number; y: number } | null = null;
    let loading: Promise<ReadAloudRuntime> | null = null;
    let disposed = false;
    const load = (): Promise<ReadAloudRuntime> => {
      loading ??= import('./runtime').then((m) => {
        const r = m.createRuntime(app, () => lastPoint);
        if (disposed) r.dispose();
        else setRuntime(r);
        return r;
      });
      return loading;
    };
    const active = () => !!runtime()?.ctl.active();
    const editor = () => app.workspace.activeEditor();
    const noteFile = () => {
      const f = app.workspace.activeFile();
      return f && isMarkdown(f) ? f : null;
    };
    const fail = (err: unknown) => app.ui.notice(`Read aloud failed: ${(err as Error).message}`, { kind: 'error' });
    const withRuntime = (fn: (r: ReadAloudRuntime) => unknown) => void load().then(fn).catch(fail);

    const when = (ok: () => boolean, run: (r: ReadAloudRuntime) => unknown) => (checking: boolean) => {
      if (!ok()) return false;
      if (!checking) withRuntime(run);
      return true;
    };

    const commands: Command[] = [
      { id: 'read-aloud:read-note', name: 'Read aloud: read note from the top', icon: 'audio-lines', check: when(() => !!noteFile(), (r) => r.readNote(noteFile()!)) },
      { id: 'read-aloud:read-from-cursor', name: 'Read aloud: read from cursor', icon: 'audio-lines', check: when(() => !!editor(), (r) => r.readFromCursor()) },
      { id: 'read-aloud:read-section', name: 'Read aloud: read current section', icon: 'heading', check: when(() => !!editor(), (r) => r.readSection()) },
      { id: 'read-aloud:read-selection', name: 'Read aloud: read selection', icon: 'text-select', check: when(() => !!editor()?.getSelection(), (r) => r.readSelection()) },
      {
        id: 'read-aloud:toggle',
        name: 'Read aloud: play or pause',
        icon: 'play',
        check: when(() => active() || !!noteFile(), (r) => (r.ctl.active() ? r.ctl.toggle() : r.readFromCursorOrTop())),
      },
      { id: 'read-aloud:stop', name: 'Read aloud: stop', icon: 'square', check: when(active, (r) => r.ctl.stop()) },
      { id: 'read-aloud:next-sentence', name: 'Read aloud: next sentence', icon: 'skip-forward', check: when(active, (r) => r.ctl.next()) },
      { id: 'read-aloud:previous-sentence', name: 'Read aloud: previous sentence', icon: 'skip-back', check: when(active, (r) => r.ctl.previous()) },
      { id: 'read-aloud:faster', name: 'Read aloud: speed up', icon: 'fast-forward', check: when(active, (r) => r.faster(1)) },
      { id: 'read-aloud:slower', name: 'Read aloud: slow down', icon: 'rewind', check: when(active, (r) => r.faster(-1)) },
      { id: 'read-aloud:go-to-note', name: 'Read aloud: go to the note being read', icon: 'locate', check: when(active, (r) => r.revealNote()) },
      { id: 'read-aloud:choose-voice', name: 'Read aloud: choose voice', icon: 'mic-vocal', run: () => withRuntime((r) => r.chooseVoice()) },
      { id: 'read-aloud:rate-voice', name: 'Read aloud: rate this voice', icon: 'star', check: when(active, (r) => r.rateVoice()) },
      { id: 'read-aloud:export-ratings', name: 'Read aloud: export engine trial notes', icon: 'file-down', run: () => withRuntime((r) => r.exportRatings()) },
      {
        id: 'read-aloud:measure-engines',
        name: 'Read aloud: measure engines on this Mac',
        icon: 'gauge',
        check: (checking) => {
          const native = window.tesseraNative?.readAloud;
          if (!native?.measureEngines) return false;
          if (!checking) void measureEngines(app, native, () => runtime()?.ctl.stop());
          return true;
        },
      },
      {
        id: 'read-aloud:toggle-developer-options',
        name: 'Read aloud: toggle developer options',
        hidden: true,
        run: () => {
          const enabled = localStorage.getItem(DEV_FLAG) !== '1';
          localStorage.setItem(DEV_FLAG, enabled ? '1' : '0');
          setDeveloperOptions(enabled);
          app.ui.notice(`Read aloud developer options are ${enabled ? 'on' : 'off'}.`);
        },
      },
      // Run from the native context menu, which reports where the click was.
      { id: 'read-aloud:read-from-here', name: 'Read aloud: read from here', icon: 'audio-lines', hidden: true, run: () => withRuntime((r) => r.readFromContextPoint()) },
      { id: 'read-aloud:read-section-here', name: 'Read aloud: read this section', icon: 'heading', hidden: true, run: () => withRuntime((r) => r.readSectionAtContextPoint()) },
    ];
    const offs = commands.map((c) => app.commands.register(c));

    offs.push(
      app.workspace.registerFileMenu((paths) =>
        paths.length === 1 && isMarkdown(paths[0]) ? [{ label: 'Read aloud', icon: 'audio-lines', onClick: () => withRuntime((r) => r.readNote(paths[0])) }] : [],
      ),
      app.workspace.registerSettingsTab({
        id: READ_ALOUD_ID, title: 'Read aloud', icon: 'audio-lines', section: 'features', order: 45,
        component: () => {
          setDeveloperOptions(localStorage.getItem(DEV_FLAG) === '1');
          return createComponent(SettingsTab, { app, load, get developerOptions() { return developerOptions(); } });
        },
      }),
      app.workspace.registerStatusBarItem({
        id: 'read-aloud:status',
        order: 4,
        component: () => (
          <Show when={runtime()?.ctl.active()}>
            <StatusItem runtime={runtime()!} />
          </Show>
        ),
      }),
    );

    // The desktop app adds "Read aloud" entries to the native context menu of note text.
    const native = window.tesseraNative?.readAloud;
    const onContext = (e: MouseEvent) => {
      lastPoint = { x: e.clientX, y: e.clientY };
    };
    if (native) {
      native.setContextMenu(true);
      document.addEventListener('contextmenu', onContext, true);
    }

    return () => {
      disposed = true;
      for (const off of offs) off();
      if (native) {
        native.setContextMenu(false);
        document.removeEventListener('contextmenu', onContext, true);
      }
      runtime()?.dispose();
    };
  },
};

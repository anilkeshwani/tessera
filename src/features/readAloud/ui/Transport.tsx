import { createEffect, createMemo, createSignal, For, on, onCleanup, Show } from 'solid-js';
import type { App } from '@/core/app';
import type { MenuItem } from '@/ui/api';
import { IconButton } from '@/ui/primitives';
import { visibleEngines } from '../engines/registry';
import { engineStanding } from '../engines/types';
import type { ReadAloudRuntime } from '../runtime';
import { RATE_STEPS, readSettings } from '../settings';

import { formatLeft, formatRate } from './format';

export { formatLeft, formatRate };

/** Engine and voice choices as one menu: engines on top, the current engine's voices below. */
export function voiceMenu(rt: Pick<ReadAloudRuntime, 'ctl'>): MenuItem[] {
  const ctl = rt.ctl;
  // Heavy engines are chosen in settings; the menu keeps the one in use.
  const engines = visibleEngines().filter((e) => e.info.id === ctl.engineId() || engineStanding(e.info) !== 'heavy');
  const items: MenuItem[] = [];
  if (engines.length > 1) {
    items.push(...engines.map((e) => ({ label: e.info.name, checked: e.info.id === ctl.engineId(), onClick: () => void ctl.setEngine(e.info.id) })), { type: 'separator' as const });
  }
  const voices = ctl.voices();
  // Long system voice lists group by language so English voices stay on the first screen.
  const byLang = new Map<string, typeof voices>();
  for (const v of voices) byLang.set(v.lang, [...(byLang.get(v.lang) ?? []), v]);
  const primary = voices[0]?.lang.slice(0, 2) ?? 'en';
  for (const [lang, list] of byLang) {
    const entries = list.map((v) => ({ label: v.description ? `${v.name} (${v.description})` : v.name, checked: v.id === ctl.voiceId(), onClick: () => ctl.setVoice(v.id) }));
    if (lang.startsWith(primary) || byLang.size <= 3) items.push(...entries);
    else items.push({ label: lang, submenu: entries });
  }
  if (!voices.length) items.push({ label: 'No voices', disabled: true });
  return items;
}

/**
 * The player. It appears while a note is being read and is gone otherwise. It is a small bar at the
 * bottom of the window (a tile in Mosaic, a ruled strip in Editorial, a readout in Instrument), and it
 * can shrink to its status bar item.
 */
export function Transport(props: { app: App; rt: ReadAloudRuntime }) {
  const ctl = props.rt.ctl;
  const [tick, setTick] = createSignal(0);
  const timer = setInterval(() => setTick((t) => t + 1), 1000);
  onCleanup(() => clearInterval(timer));

  const total = () => ctl.end();
  const pos = () => Math.max(0, ctl.index());
  const left = createMemo(() => {
    tick();
    ctl.index();
    return formatLeft(ctl.secondsLeft());
  });
  const progress = () => (total() ? Math.min(1, pos() / total()) : 0);
  const busy = () => ctl.status() === 'starting' || ctl.status() === 'loading';
  const busyLabel = () => ctl.played() ? 'Catching up' : 'Preparing voice';
  const timeFigure = () => ctl.notice() ?? ctl.loadMessage() ?? (busy() ? busyLabel() : `${left()} left`);
  let pauseWhenReady = false;
  createEffect(on(ctl.status, (status) => {
    if (status === 'playing' && pauseWhenReady) ctl.pause();
    if (status !== 'loading') pauseWhenReady = false;
  }));
  const toggle = () => {
    const wasBusy = busy();
    ctl.toggle();
    // The controller can pause after it has a session, so remember a press during engine load.
    pauseWhenReady = wasBusy && busy() && !pauseWhenReady;
  };
  let announcedPreparing = false;
  const announcement = createMemo((previous: string) => {
    const status = ctl.status();
    if (status === 'idle' || status === 'starting') announcedPreparing = false;
    const notice = ctl.notice();
    if (notice) return notice;
    if (status === 'paused') return 'Paused';
    if (status === 'playing') return `Reading ${ctl.noteTitle()}`;
    if (!busy() || ctl.played()) return '';
    if (announcedPreparing) return previous === 'Preparing voice' ? previous : '';
    announcedPreparing = true;
    return 'Preparing voice';
  }, '');
  const elsewhere = () => props.app.workspace.activeFile() !== ctl.path();
  const engineName = () => visibleEngines().find((e) => e.info.id === ctl.engineId())?.info.name ?? '';
  const voiceName = () => ctl.voices().find((v) => v.id === ctl.voiceId())?.name ?? engineName();

  const rateMenu = (e: MouseEvent) => {
    const r = ctl.rate();
    props.app.ui.menu(RATE_STEPS.map((s) => ({ label: formatRate(s), checked: Math.abs(s - r) < 0.001, onClick: () => ctl.setRate(s) })), anchor(e));
  };
  const anchor = (e: MouseEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    return { x: r.left, y: r.top - 4 };
  };

  // These buttons remove the player, so keyboard focus goes back to the note instead of being lost.
  const leave = (act: () => void) => {
    act();
    props.app.workspace.activeEditor()?.focus();
  };

  const onKey = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement;
    if (e.key === 'Escape') {
      e.preventDefault();
      props.app.workspace.activeEditor()?.focus();
    } else if ((e.key === ' ' || e.key === 'k') && t.tagName !== 'BUTTON') {
      e.preventDefault();
      toggle();
    } else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      // Arrow keys move between the player's buttons, as in a toolbar.
      const buttons = [...(e.currentTarget as HTMLElement).querySelectorAll<HTMLElement>('button:not([disabled])')];
      const i = buttons.indexOf(document.activeElement as HTMLElement);
      if (i < 0) return;
      e.preventDefault();
      buttons[(i + (e.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length].focus();
    } else if (e.key === '-' || e.key === '_') {
      e.preventDefault();
      props.rt.faster(-1);
    } else if (e.key === '=' || e.key === '+') {
      e.preventDefault();
      props.rt.faster(1);
    }
  };

  return (
    <>
      <Show when={ctl.active() && props.rt.expanded()}>
        <div class="ra-player" role="toolbar" aria-label="Read aloud" data-status={ctl.status()} onKeyDown={onKey}>
          <button type="button" class="ra-title" classList={{ 'is-elsewhere': elsewhere() }} onClick={() => void props.rt.revealNote()} title={elsewhere() ? 'Go to the note being read' : 'Scroll to the sentence being read'}>
            <span class="ra-glyph" aria-hidden="true">
              <For each={[0, 1, 2]}>{() => <i />}</For>
            </span>
            <span class="ra-title-text">{ctl.noteTitle()}</span>
          </button>
          <div class="ra-controls">
            <IconButton class="ra-btn" icon="skip-back" label="Previous sentence" onClick={() => ctl.previous()} disabled={pos() <= 0} />
            <IconButton class="ra-btn ra-play" data-preparing={busy() || undefined} icon={ctl.status() === 'paused' ? 'play' : 'pause'} label={busy() ? busyLabel() : ctl.status() === 'playing' ? 'Pause' : 'Resume'} onClick={toggle} />
            <IconButton class="ra-btn" icon="skip-forward" label="Next sentence" onClick={() => ctl.next()} disabled={pos() >= total() - 1} />
          </div>
          <div class="ra-progress" role="progressbar" aria-label="Progress through the note" aria-valuemin={0} aria-valuemax={total()} aria-valuenow={pos()} aria-valuetext={`Sentence ${pos() + 1} of ${total()}, ${left()} left`}>
            <div class="ra-track">
              <div class="ra-fill" style={{ transform: `scaleX(${progress()})` }} />
            </div>
            <span class="ra-figure ra-count">{`${pos() + 1}/${total()}`}</span>
            <span class="ra-figure ra-left" title={timeFigure()}>{timeFigure()}</span>
            <Show when={ctl.noticeAction()}>
              {(a) => <button type="button" class="ra-notice-action" onClick={() => a().run()}>{a().label}</button>}
            </Show>
          </div>
          <button type="button" class="ra-chip ra-rate" onClick={rateMenu} aria-label={`Speed ${formatRate(ctl.rate())}`} title="Speed">
            {formatRate(ctl.rate())}
          </button>
          <button type="button" class="ra-chip ra-voice" onClick={(e) => {
            ctl.preload();
            props.app.ui.menu(voiceMenu(props.rt), anchor(e));
          }} title={`${engineName()}: ${voiceName()}`} aria-label={`Voice: ${voiceName()}`}>
            <span class="ra-voice-text">{voiceName()}</span>
          </button>
          <Show when={props.rt.detached()}>
            <IconButton class="ra-btn" icon="locate-fixed" label="Back to reading position" onClick={() => props.rt.reattach()} />
          </Show>
          <Show when={readSettings(props.app).trial}>
            <IconButton class="ra-btn" icon="star" label="Rate this voice" onClick={() => props.rt.rateVoice()} />
          </Show>
          <IconButton class="ra-btn" icon="chevron-down" label="Shrink to the status bar" onClick={() => leave(() => props.rt.setExpanded(false))} />
          <IconButton class="ra-btn" icon="x" label="Stop reading" onClick={() => leave(() => ctl.stop())} />
        </div>
      </Show>
      <span class="ra-sr" aria-live="polite">{announcement()}</span>
    </>
  );
}

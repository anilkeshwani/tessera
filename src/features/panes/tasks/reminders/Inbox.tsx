import { For, Show } from 'solid-js';
import { Popover, type Anchor } from '@/features/bases/ui/Popover';
import { formatClock, todayDay } from '../model/days';
import { dayLabel } from '../model/query';
import { BellGlyph } from '../TasksPane';
import { mountPopover } from '../ui/popovers';
import type { ReminderService } from './service';
import type { ReminderEntry } from './schedule';

function when(e: ReminderEntry): string {
  const d = new Date(e.at);
  const day = Math.floor((Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())) / 86_400_000);
  return `${dayLabel(day, todayDay(), true)} at ${formatClock(d.getHours() * 60 + d.getMinutes())}`;
}

/** Missed reminders: what fired while the app was closed or asleep. Open, complete, snooze or dismiss each. */
export function InboxPopover(props: { anchor: Anchor; service: ReminderService; onClose: () => void }) {
  const s = props.service;
  return (
    <Popover anchor={props.anchor} label="Missed reminders" class="tk-pop tk-inbox-pop" placement="bottom-end" onClose={props.onClose}>
      <div class="tk-inbox-head">
        <span>Missed reminders</span>
        <button type="button" onClick={() => { s.dismiss(null); props.onClose(); }}>Clear all</button>
      </div>
      <For each={[...s.missed()].reverse()}>{(e) => (
        <div class="tk-inbox-item">
          <button type="button" class="tk-inbox-text" role="menuitem" onClick={() => { s.open(e); s.dismiss(e); props.onClose(); }}>
            <span class="tk-inbox-title">{e.text}</span>
            <span class="tk-inbox-when">{when(e)} · {e.path.slice(e.path.lastIndexOf('/') + 1).replace(/\.md$/i, '')}</span>
          </button>
          <button type="button" class="tk-mini" title="Mark the task done" onClick={() => void s.done(e)}>Done</button>
          <button type="button" class="tk-mini" title="Remind again in an hour" onClick={() => s.snooze(e, 60 * 60_000)}>1 h</button>
          <button type="button" class="tk-mini" aria-label="Dismiss" title="Dismiss" onClick={() => s.dismiss(e)}>×</button>
        </div>
      )}</For>
      <Show when={!s.missed().length}><div class="tk-block-empty">Nothing missed.</div></Show>
    </Popover>
  );
}

/** A quiet status bar entry that appears only when reminders were missed. */
export function InboxStatus(props: { service: ReminderService }) {
  let open: (() => void) | null = null;
  return (
    <Show when={props.service.missed().length}>
      <button type="button" class="tk-status-dot bl-status" title="Reminders you missed while Tessera was closed"
        onClick={(e) => {
          if (open) return;
          const anchor = e.currentTarget;
          open = mountPopover((close) => <InboxPopover anchor={anchor} service={props.service} onClose={close} />, () => (open = null));
        }}>
        <BellGlyph />
        {props.service.missed().length} missed
      </button>
    </Show>
  );
}

export function openInbox(service: ReminderService, anchor: Anchor): void {
  mountPopover((close) => <InboxPopover anchor={anchor} service={service} onClose={close} />);
}

import type { AgentController } from '../controller';
import type { App } from '@/core/app';
import { platform } from '@/platform/platform';
import { revealAgent } from '../placementStore';
import type { HistoryEntry } from './store';

export { createHistoryStore, type HistoryEntry, type HistoryStore } from './store';
export { CONVERSATION_KEY, findConversationNote, renderTranscriptNote, saveTranscriptNote } from './transcriptNote';

const RELATIVE = new Intl.RelativeTimeFormat('en', { numeric: 'auto', style: 'short' });
const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [['year', 31_536_000], ['month', 2_592_000], ['day', 86_400], ['hour', 3600], ['minute', 60]];

export function relativeDate(time: number, now = Date.now()): string {
  const seconds = Math.max(0, (now - time) / 1000);
  const unit = UNITS.find(([, size]) => seconds >= size);
  return unit ? RELATIVE.format(-Math.floor(seconds / unit[1]), unit[0]) : 'just now';
}

export async function showHistory(app: App, controller: AgentController): Promise<void> {
  const entries = await controller.history();
  app.ui.suggest<HistoryEntry>({
    placeholder: 'Search conversations',
    emptyText: 'No saved conversations',
    items: (query) => entries.filter((e) => e.title.toLowerCase().includes(query.trim().toLowerCase())),
    render: (e) => (
      <span class="ag-recent-row">
        <span class="ag-recent-name">{e.title}</span>
        <span class="ag-recent-date">{relativeDate(e.updatedAt)}</span>
      </span>
    ),
    onChoose: (e, ev) => {
      if (ev.mod && e.notePath) return void controller.openConversationNote(e.id);
      revealAgent(app);
      void controller.openConversation(e.id);
    },
    instructions: [{ key: '↵', label: 'to continue' }, { key: platform.isApple ? '⌘↵' : 'Ctrl+↵', label: 'to open the note' }],
  });
}

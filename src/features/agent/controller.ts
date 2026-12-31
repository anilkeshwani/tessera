import { batch, createMemo, createRoot, createSignal, type Accessor } from 'solid-js';
import type { App } from '@/core/app';
import type { AgentHub } from './hub';
import { openReview } from './review';
import type { AgentProvider, AgentSession, TranscriptItem } from './types';

export type ChangesItem = Extract<TranscriptItem, { kind: 'changes' }>;

/** Where a transcript was scrolled to: the first visible item, and how far it is scrolled past in pixels. */
export interface ScrollAnchor {
  index: number;
  offset: number;
}

/** One agent: a conversation, its provider and what the user is typing. Exactly one surface shows it. */
export interface AgentController {
  readonly hub: AgentHub;
  /** Whose CLI the next message goes to. */
  readonly provider: Accessor<AgentProvider>;
  /** Also makes it the one that the next new agent starts with. */
  chooseProvider(provider: AgentProvider): void;
  readonly session: Accessor<AgentSession | null>;
  /** Id of the conversation that is shown or being opened. */
  readonly conversation: Accessor<string | null>;
  /** The conversation is shown, or is being opened. While another one opens, the shown one is still this agent's. Reactive. */
  has(conversation: string): boolean;
  /** What waits for the user's approval, oldest first. */
  readonly approvals: Accessor<readonly string[]>;
  /** Sends to the shown conversation, starting one when there is none. */
  send(text: string): Promise<void>;
  newConversation(): Promise<void>;
  /** Does nothing when another agent has the conversation. */
  openConversation(id: string): Promise<void>;
  /** Deletes the shown conversation after asking. Its note stays. */
  deleteConversation(): Promise<void>;
  review(item: ChangesItem, path: string): void;
  readonly draft: Accessor<string>;
  setDraft(text: string): void;
  focusComposer(): void;
  /** Kept while the transcript is unmounted, by a move or behind another tab. No entry means at the bottom. */
  readonly scrollAnchors: WeakMap<AgentSession, ScrollAnchor>;
  /** The mounted composer. Returns its removal. */
  registerComposer(el: HTMLTextAreaElement): () => void;
  dispose(): void;
}

const FOCUS_WAIT_MS = 3000;
/** An editor that opens in the place the agent left takes the focus within this time. */
const FOCUS_HOLD_FRAMES = 2;

/** Created by the hub, which keeps the list of its agents. */
export function createAgentController(app: App, hub: AgentHub, startProvider: AgentProvider): AgentController {
  return createRoot((disposeRoot) => {
    const { conversations } = hub;
    const [provider, setProvider] = createSignal(startProvider);
    const [session, setSession] = createSignal<AgentSession | null>(null);
    const [opening, setOpening] = createSignal<string | null>(null);
    const [draft, setDraft] = createSignal('');
    const approvals = createMemo(() => (session()?.items ?? []).flatMap((i) => (i.kind === 'tool' && i.status === 'awaiting-approval' && i.approval ? [i.approval.title] : [])));

    function leave(current: AgentSession): void {
      setSession(null);
      conversations.close(current);
    }

    async function confirmStop(current: AgentSession, title: string, confirmLabel: string): Promise<boolean> {
      if (current.status() === 'idle') return true;
      const ok = await app.ui.confirm({ title, message: 'The agent is still working. This stops it.', confirmLabel, cancelFocused: true });
      return ok && session() === current;
    }

    let composer: HTMLTextAreaElement | undefined;
    let focusUntil = 0;
    function holdFocus(frames = FOCUS_HOLD_FRAMES): void {
      if (Date.now() > focusUntil || !composer?.isConnected) return;
      composer.focus();
      if (frames) requestAnimationFrame(() => holdFocus(frames - 1));
      else if (document.activeElement === composer) focusUntil = 0;
    }

    const controller: AgentController = {
      hub,
      provider,
      chooseProvider(next) {
        batch(() => {
          setProvider(next);
          hub.consent.update({ provider: next });
        });
      },
      session,
      conversation: () => opening() ?? session()?.id ?? null,
      has: (id) => opening() === id || session()?.id === id,
      approvals,
      async send(text) {
        const current = session() ?? hub.createSession(provider);
        setSession(current);
        conversations.mark(current);
        await current.send(text);
      },
      async newConversation() {
        const current = session();
        if (current && (await confirmStop(current, 'Start a new conversation?', 'Stop and start new'))) leave(current);
      },
      async openConversation(id) {
        const shown = session();
        if (hub.agents().some((a) => a.has(id))) return;
        setOpening(id);
        try {
          const saved = await conversations.load(id);
          if (opening() !== id || session() !== shown) return;
          if (!saved) return app.ui.notice('This conversation could not be loaded.', { kind: 'error' });
          if (shown && !(await confirmStop(shown, 'Open another conversation?', 'Stop and open'))) return;
          // The user can have chosen yet another one while the question was open.
          if (opening() !== id || session() !== shown) return;
          batch(() => {
            if (shown) leave(shown);
            setProvider(saved.provider ?? 'claude');
            setSession(hub.createSession(provider, saved));
          });
        } finally {
          if (opening() === id) setOpening(null);
        }
      },
      async deleteConversation() {
        const current = session();
        if (!current) return;
        const notePath = conversations.entries().find((e) => e.id === current.id)?.notePath;
        const ok = await app.ui.confirm({
          title: 'Delete this conversation?',
          message: `This removes it from the history on this device.${notePath ? ` Its note, ${notePath}, stays in the vault.` : ' A note saved for it stays in the vault.'}`,
          confirmLabel: 'Delete',
          danger: true,
        });
        if (!ok || session() !== current) return;
        setSession(null);
        await conversations.remove(current);
      },
      review(item, path) {
        openReview(app, { from: item.from, path, conversation: session()?.id ?? '' });
      },
      draft,
      setDraft,
      focusComposer() {
        focusUntil = Date.now() + FOCUS_WAIT_MS;
        holdFocus();
      },
      scrollAnchors: new WeakMap(),
      registerComposer(el) {
        composer = el;
        queueMicrotask(holdFocus);
        return () => {
          if (composer === el) composer = undefined;
        };
      },
      dispose() {
        setOpening(null);
        const current = session();
        if (current) leave(current);
        disposeRoot();
      },
    };
    return controller;
  });
}

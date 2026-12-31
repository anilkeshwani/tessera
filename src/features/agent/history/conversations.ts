import { createSignal, type Accessor } from 'solid-js';
import type { App } from '@/core/app';
import { joinPath } from '@/core/path';
import { vaultIdentity } from '@/features/customize/plugins/deviceStore';
import { toVaultPath } from '../policy';
import type { TurnLog } from '../turns';
import type { AgentPaths, AgentPrefs, AgentSession, Exclusion, SessionSnapshot } from '../types';
import { createHistoryStore, type HistoryEntry } from './store';
import { findConversationNote, saveTranscriptNote } from './transcriptNote';

const SAVE_DELAY_MS = 500;
/** Longest wait for the changed files of the last turn before a conversation is saved without them. */
const SETTLE_MS = 10_000;

/** The saved conversations of a vault: the history on this device and the notes. All agents of a window share it. */
export interface Conversations {
  /** Newest first. Reactive; `refresh` reads them again. */
  readonly entries: Accessor<HistoryEntry[]>;
  refresh(): Promise<HistoryEntry[]>;
  /** Waits for saves that are still running. */
  load(id: string): Promise<SessionSnapshot | null>;
  /** The conversation has something to save once it closes. */
  mark(session: AgentSession): void;
  /** Saves the conversation soon. */
  changed(session: AgentSession): void;
  /** Ends the session, along with its turn, and saves it. The process ends at once, and `load` waits for the save. */
  close(session: AgentSession): void;
  /** Ends the session and removes the conversation from the history. Its note stays. */
  remove(session: AgentSession): Promise<void>;
  openNote(id: string): Promise<void>;
  flush(): Promise<unknown>;
}

interface ConversationDeps {
  app: App;
  prefs: Accessor<AgentPrefs>;
  exclusion: Exclusion;
  turns: TurnLog;
  /** Null for a vault without a folder on this computer. */
  place: { root: string; paths: AgentPaths } | null;
  /** The session that shows a conversation now. */
  openSession(id: string): AgentSession | undefined;
  settleMs?: number;
}

export function createConversations({ app, prefs, exclusion, turns, place, openSession, settleMs = SETTLE_MS }: ConversationDeps): Conversations {
  // The folder name alone would mix the conversations of two vaults with the same name.
  const store = createHistoryStore(vaultIdentity(app));
  const [entries, setEntries] = createSignal<HistoryEntry[]>([]);
  const refresh = async () => {
    try {
      setEntries(await store.list());
    } catch (err) {
      console.warn('Could not read the agent history', err);
    }
    return entries();
  };

  /** Conversations with changes not saved yet. */
  const dirty = new Map<string, { session: AgentSession; timer?: ReturnType<typeof setTimeout> }>();
  /** Saves of one conversation run in order, so two cannot each create a note. */
  const saves = new Map<string, Promise<void>>();
  /** New notes are created one at a time, because two conversations can want the same name. */
  let created: Promise<unknown> = Promise.resolve();
  function createNote<T>(fn: () => Promise<T>): Promise<T> {
    const run = created.then(fn);
    created = run.catch(() => {});
    return run;
  }
  const notePaths = new Map<string, string>();
  const reported = new Set<string>();
  /** Conversations whose note was held back, which is said once. */
  const heldBack = new Set<string>();

  function saveFailed(id: string, err: unknown): void {
    console.warn('Saving the agent conversation failed', err);
    if (reported.has(id)) return;
    reported.add(id);
    app.ui.notice(`Could not save the conversation: ${(err as Error).message}`, { kind: 'error' });
  }

  function queue(id: string, fn: () => Promise<void>): Promise<void> {
    const run = (saves.get(id) ?? Promise.resolve()).then(fn).catch((err) => saveFailed(id, err));
    saves.set(id, run);
    return run;
  }

  /** Why a conversation note may not be written at a path, or null. A link can lead a folder of the vault anywhere. */
  async function noteBlocked(path: string): Promise<string | null> {
    if (exclusion.isExcluded(path)) return `"${path}" is excluded from the agent`;
    if (!place) return null;
    const [root, real] = await place.paths.realPaths([place.root, `${place.root.replace(/[\\/]+$/, '')}/${path}`]).catch(() => []);
    if (!root || !real) return `it could not be checked where "${path}" leads`;
    const led = toVaultPath(real, root);
    if (led === null) return `"${path}" leads outside the vault`;
    return exclusion.isExcluded(led) ? `"${path}" leads to an excluded folder` : null;
  }

  function holdBack(id: string, reason: string): void {
    if (heldBack.has(id)) return;
    heldBack.add(id);
    const text = `This conversation was not saved as a note, because ${reason}.`;
    const session = openSession(id);
    if (session) session.addNotice(text);
    else app.ui.notice(text);
  }

  async function write(snapshot: SessionSnapshot, withNote: boolean): Promise<void> {
    if (!snapshot.items.length) return;
    const { id } = snapshot;
    const { saveTranscripts, transcriptFolder } = prefs();
    // The note is still written when device storage fails.
    await store.save(snapshot).catch((err) => saveFailed(id, err));
    if (withNote && saveTranscripts) {
      const hint = notePaths.get(id) ?? (await refresh()).find((e) => e.id === id)?.notePath;
      const known = (await findConversationNote(app, id, hint)) ?? undefined;
      const blocked = await noteBlocked(known ?? joinPath(transcriptFolder));
      const saveNote = () => saveTranscriptNote(app, snapshot, transcriptFolder, known, exclusion.isExcluded);
      const path = blocked ? null : await (known ? saveNote() : createNote(saveNote));
      if (blocked) holdBack(id, blocked);
      if (path) {
        turns.savedNote(path);
        notePaths.set(id, path);
        await store.save(snapshot, path);
      }
    }
    await refresh();
  }

  /** Waits for the changes card of a turn that just ended. */
  async function settle(session: AgentSession): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>((resolve) => (timer = setTimeout(resolve, settleMs)));
    await Promise.race([session.settled(), timeout]);
    clearTimeout(timer);
  }

  function forget(id: string): boolean {
    clearTimeout(dirty.get(id)?.timer);
    return dirty.delete(id);
  }

  /** Stores the conversation without waiting for its earlier saves: a closing window has only a few seconds. */
  const saveAtOnce = (session: AgentSession) => store.save(session.snapshot()).catch((err) => saveFailed(session.id, err));

  /** Saves what is pending now. A running turn goes to the history only, never to the note. */
  function saveNow(session: AgentSession): void {
    const stored = saveAtOnce(session);
    if (session.status() !== 'idle') {
      return void queue(session.id, async () => {
        await stored;
        await refresh();
      });
    }
    forget(session.id);
    void queue(session.id, async () => {
      await settle(session);
      await write(session.snapshot(), session.status() === 'idle');
    });
  }

  return {
    entries,
    refresh,
    async load(id) {
      try {
        await saves.get(id);
        return await store.load(id);
      } catch (err) {
        console.warn('Could not load the agent conversation', err);
        return null;
      }
    },
    mark(session) {
      if (!dirty.has(session.id)) dirty.set(session.id, { session });
    },
    changed(session) {
      clearTimeout(dirty.get(session.id)?.timer);
      const timer = setTimeout(() => {
        // A turn that started meanwhile reports again when it ends.
        if (session.status() === 'idle') saveNow(session);
      }, SAVE_DELAY_MS);
      dirty.set(session.id, { session, timer });
    },
    close(session) {
      const unsaved = forget(session.id) || session.status() !== 'idle';
      const count = session.items.length;
      session.dispose();
      if (unsaved) void saveAtOnce(session);
      void queue(session.id, async () => {
        await settle(session);
        if (unsaved || session.items.length !== count) await write(session.snapshot(), true);
      });
    },
    async remove(session) {
      forget(session.id);
      session.dispose();
      await queue(session.id, () => store.remove(session.id));
      await refresh();
    },
    async openNote(id) {
      try {
        const hint = notePaths.get(id) ?? entries().find((e) => e.id === id)?.notePath;
        const path = await findConversationNote(app, id, hint);
        if (!path) return app.ui.notice('The note of this conversation was not found.');
        await app.workspace.openFile(path);
      } catch (err) {
        app.ui.notice(`Could not open the note: ${(err as Error).message}`, { kind: 'error' });
      }
    },
    flush() {
      for (const { session, timer } of [...dirty.values()]) {
        clearTimeout(timer);
        saveNow(session);
      }
      return Promise.all(saves.values());
    },
  };
}

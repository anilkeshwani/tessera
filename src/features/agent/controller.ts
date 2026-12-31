import { createMemo, createRoot, createSignal, createEffect, on, type Accessor } from 'solid-js';
import type { App } from '@/core/app';
import { joinPath } from '@/core/path';
import type { NativeAgent } from '@/platform/agentNative';
import { localDeviceStore, vaultIdentity } from '../customize/plugins/deviceStore';
import { createConsentStore, createExclusion } from './consent';
import { createHistoryStore, type HistoryEntry } from './history/store';
import { CONVERSATION_KEY, findConversationNote, saveTranscriptNote } from './history/transcriptNote';
import { toVaultPath } from './policy';
import { createAgentSession } from './session';
import { openReview } from './review';
import { createCheckpoints, createElectronTransport, createPaths } from './transport';
import { createVaultTools } from './tools';
import { DEFAULT_PREFS, type AgentCheckpoints, type AgentCliInfo, type AgentPrefs, type AgentSession, type ConsentStore, type SessionSnapshot, type TranscriptItem } from './types';

export type ChangesItem = Extract<TranscriptItem, { kind: 'changes' }>;

export interface AgentController {
  readonly consent: ConsentStore;
  readonly prefs: Accessor<AgentPrefs>;
  setPrefs(patch: Partial<AgentPrefs>): void;
  /** False for a vault without a folder on this computer. */
  readonly available: boolean;
  /** Undefined until the first probe answers. */
  readonly cli: Accessor<AgentCliInfo | undefined>;
  recheck(): void;
  readonly session: Accessor<AgentSession | null>;
  /** Sends to the shown conversation, starting one when there is none. */
  send(text: string): Promise<void>;
  newConversation(): Promise<void>;
  /** Saved conversations on this device, newest first. Reactive; `history` reads them again. */
  readonly entries: Accessor<HistoryEntry[]>;
  history(): Promise<HistoryEntry[]>;
  openConversation(id: string): Promise<void>;
  /** Asks first. The conversation's note stays. */
  deleteConversation(id: string): Promise<void>;
  openConversationNote(id: string): Promise<void>;
  /** The conversation whose note is the active file, unless it is the one shown. */
  readonly noteConversation: Accessor<HistoryEntry | null>;
  review(item: ChangesItem, path: string): void;
  /** Null for a vault without a folder on this computer. */
  readonly checkpoints: AgentCheckpoints | null;
  /** Bumped by `sessionChanged`. */
  readonly revision: Accessor<number>;
  sessionChanged(session: AgentSession): void;
  readonly draft: Accessor<string>;
  setDraft(text: string): void;
  focusComposer(): void;
  /** The mounted composer. Returns its removal. */
  registerComposer(el: HTMLTextAreaElement): () => void;
  dispose(): void;
}

const EFFORTS: readonly string[] = ['', 'low', 'medium', 'high'];
const FOCUS_WAIT_MS = 3000;
const SAVE_DELAY_MS = 500;
/** Longest wait for the changed files of the last turn before a conversation is saved without them. */
const SETTLE_MS = 10_000;

/** The vault can come from someone else, so nothing read from its settings is trusted. */
export function parsePrefs(value: unknown): AgentPrefs {
  const v = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const { model, effort, saveTranscripts, transcriptFolder } = v;
  const folder = typeof transcriptFolder === 'string' ? transcriptFolder.trim().replace(/\/+$/, '') : '';
  const safeFolder = !!folder && folder.length <= 500 && !folder.startsWith('/') && !folder.includes('\\') && !folder.split('/').some((p) => p === '..' || p === '.' || p.startsWith('.'));
  return {
    model: typeof model === 'string' && /^[A-Za-z0-9][A-Za-z0-9._[\]-]{0,99}$/.test(model) ? model : DEFAULT_PREFS.model,
    effort: typeof effort === 'string' && EFFORTS.includes(effort) ? (effort as AgentPrefs['effort']) : DEFAULT_PREFS.effort,
    saveTranscripts: typeof saveTranscripts === 'boolean' ? saveTranscripts : DEFAULT_PREFS.saveTranscripts,
    transcriptFolder: safeFolder ? folder : DEFAULT_PREFS.transcriptFolder,
  };
}

export function createAgentController(app: App, native: NativeAgent): AgentController {
  return createRoot((disposeRoot) => {
    const vaultId = (app.fs as unknown as { vault?: { id?: string } }).vault?.id;
    const vaultRoot = app.fs.absolutePath?.('');
    const consent = createConsentStore(localDeviceStore(), vaultIdentity(app));
    const prefs = createMemo(() => parsePrefs(app.settings.data<unknown>('agent', DEFAULT_PREFS)));

    const [cli, setCli] = createSignal<AgentCliInfo | undefined>();
    let probes = 0;
    const recheck = () => {
      const mine = ++probes;
      setCli(undefined);
      void native.probe(consent.consent().cliPath || undefined).then(
        (info) => mine === probes && setCli(info),
        (err) => mine === probes && setCli({ found: false, git: false, sandbox: false, error: (err as Error).message }),
      );
    };
    const cliPath = createMemo(() => consent.consent().cliPath);
    createEffect(on(cliPath, recheck));

    const [session, setSession] = createSignal<AgentSession | null>(null);
    const [revision, setRevision] = createSignal(0);
    const [draft, setDraft] = createSignal('');

    // The folder name alone would mix the conversations of two vaults with the same name.
    const store = createHistoryStore(vaultIdentity(app));
    const exclusion = createExclusion(app, consent);
    const [entries, setEntries] = createSignal<HistoryEntry[]>([]);
    const history = async () => {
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
      if (!vaultId || !vaultRoot) return null;
      const [root, real] = await native.realPaths(vaultId, [vaultRoot, `${vaultRoot.replace(/[\\/]+$/, '')}/${path}`]).catch(() => []);
      if (!root || !real) return `it could not be checked where "${path}" leads`;
      const led = toVaultPath(real, root);
      if (led === null) return `"${path}" leads outside the vault`;
      return exclusion.isExcluded(led) ? `"${path}" leads to an excluded folder` : null;
    }

    function holdBack(id: string, reason: string): void {
      if (heldBack.has(id)) return;
      heldBack.add(id);
      const text = `This conversation was not saved as a note, because ${reason}.`;
      const shown = session();
      if (shown?.id === id) shown.addNotice(text);
      else app.ui.notice(text);
    }

    async function write(snapshot: SessionSnapshot, withNote: boolean): Promise<void> {
      if (!snapshot.items.length) return;
      const { id } = snapshot;
      const { saveTranscripts, transcriptFolder } = prefs();
      // The note is still written when device storage fails.
      await store.save(snapshot).catch((err) => saveFailed(id, err));
      if (withNote && saveTranscripts) {
        const hint = notePaths.get(id) ?? (await history()).find((e) => e.id === id)?.notePath;
        const known = (await findConversationNote(app, id, hint)) ?? undefined;
        const blocked = await noteBlocked(known ?? joinPath(transcriptFolder));
        const path = blocked ? null : await saveTranscriptNote(app, snapshot, transcriptFolder, known, exclusion.isExcluded);
        if (blocked) holdBack(id, blocked);
        if (path) {
          notePaths.set(id, path);
          await store.save(snapshot, path);
        }
      }
      await history();
    }

    /** Waits for the changes card of a turn that just ended. */
    async function settle(current: AgentSession): Promise<void> {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<void>((resolve) => (timer = setTimeout(resolve, SETTLE_MS)));
      await Promise.race([current.settled(), timeout]);
      clearTimeout(timer);
    }

    const mark = (current: AgentSession) => {
      if (!dirty.has(current.id)) dirty.set(current.id, { session: current });
    };

    function forget(id: string): boolean {
      clearTimeout(dirty.get(id)?.timer);
      return dirty.delete(id);
    }

    /** Stores the conversation without waiting for its earlier saves: a closing window has only a few seconds. */
    const saveAtOnce = (current: AgentSession) => store.save(current.snapshot()).catch((err) => saveFailed(current.id, err));

    /** Saves what is pending now. A running turn goes to the history only, never to the note. */
    function saveNow(current: AgentSession): void {
      const stored = saveAtOnce(current);
      if (current.status() !== 'idle') {
        return void queue(current.id, async () => {
          await stored;
          await history();
        });
      }
      forget(current.id);
      void queue(current.id, async () => {
        await settle(current);
        await write(current.snapshot(), current.status() === 'idle');
      });
    }

    function flush(): Promise<unknown> {
      for (const { session: current, timer } of [...dirty.values()]) {
        clearTimeout(timer);
        saveNow(current);
      }
      return Promise.all(saves.values());
    }
    const onFlushRequest = (e: Event) => (e as CustomEvent<Promise<unknown>[]>).detail.push(flush());
    window.addEventListener('tessera:flush', onFlushRequest);

    /**
     * Closes the shown conversation, which ends its turn, and saves it. The process ends at once, so it cannot
     * work beside the next conversation; reopening this one waits for the save.
     */
    function leave(current: AgentSession): void {
      const unsaved = forget(current.id) || current.status() !== 'idle';
      const count = current.items.length;
      setSession(null);
      current.dispose();
      if (unsaved) void saveAtOnce(current);
      void queue(current.id, async () => {
        await settle(current);
        if (unsaved || current.items.length !== count) await write(current.snapshot(), true);
      });
    }

    async function confirmStop(current: AgentSession, title: string, confirmLabel: string): Promise<boolean> {
      if (current.status() === 'idle') return true;
      const ok = await app.ui.confirm({ title, message: 'The agent is still working. This stops it.', confirmLabel, cancelFocused: true });
      return ok && session() === current;
    }

    function createSession(restore?: SessionSnapshot): AgentSession {
      if (!vaultId || !vaultRoot) throw new Error('The agent is not available for this vault.');
      return createAgentSession({
        app,
        transport: createElectronTransport(native),
        paths: createPaths(native, vaultId),
        checkpoints: createCheckpoints(native, vaultId),
        consent,
        exclusion,
        tools: createVaultTools(),
        vaultRoot,
        vaultId,
        model: prefs().model,
        effort: prefs().effort,
        restore,
        onChange: (s) => controller.sessionChanged(s),
      });
    }

    const [metaTick, setMetaTick] = createSignal(0);
    const offMetadata = app.metadata.on('changed', (path) => {
      if (path === app.workspace.activeFile()) setMetaTick((n) => n + 1);
    });
    const noteConversation = createMemo(() => {
      metaTick();
      const path = app.workspace.activeFile();
      const id = path ? app.metadata.getCache(path)?.frontmatter?.[CONVERSATION_KEY] : undefined;
      return entries().find((e) => e.id === id && e.id !== session()?.id) ?? null;
    });

    let composer: HTMLTextAreaElement | undefined;
    let focusUntil = 0;
    const applyFocus = () => {
      if (Date.now() > focusUntil || !composer?.isConnected) return;
      composer.focus();
      if (document.activeElement === composer) focusUntil = 0;
    };

    const controller: AgentController = {
      consent,
      prefs,
      setPrefs: (patch) => app.settings.setData('agent', { ...prefs(), ...patch }),
      available: !!vaultId && !!vaultRoot,
      cli,
      recheck,
      session,
      async send(text) {
        let current = session();
        if (!current) {
          current = createSession();
          setSession(current);
        }
        mark(current);
        await current.send(text);
      },
      async newConversation() {
        const current = session();
        if (!current || !(await confirmStop(current, 'Start a new conversation?', 'Stop and start new'))) return;
        leave(current);
      },
      entries,
      history,
      async openConversation(id) {
        const shown = session();
        if (shown?.id === id) return;
        let saved: SessionSnapshot | null = null;
        try {
          await saves.get(id);
          saved = await store.load(id);
        } catch (err) {
          console.warn('Could not load the agent conversation', err);
        }
        if (!saved) return app.ui.notice('This conversation could not be loaded.', { kind: 'error' });
        if (session() !== shown) return;
        if (shown && !(await confirmStop(shown, 'Open another conversation?', 'Stop and open'))) return;
        const next = createSession(saved);
        if (shown) leave(shown);
        setSession(next);
      },
      async deleteConversation(id) {
        const entry = (await history()).find((e) => e.id === id);
        const shown = session()?.id === id;
        const ok = await app.ui.confirm({
          title: 'Delete this conversation?',
          message: `This removes it from the history on this device.${entry?.notePath ? ` Its note, ${entry.notePath}, stays in the vault.` : ' A note saved for it stays in the vault.'}`,
          confirmLabel: 'Delete',
          danger: true,
        });
        if (!ok) return;
        forget(id);
        const current = session();
        if (shown && current?.id === id) {
          setSession(null);
          current.dispose();
        }
        await queue(id, () => store.remove(id));
        await history();
      },
      async openConversationNote(id) {
        try {
          const hint = notePaths.get(id) ?? entries().find((e) => e.id === id)?.notePath;
          const path = await findConversationNote(app, id, hint);
          if (!path) return app.ui.notice('The note of this conversation was not found.');
          await app.workspace.openFile(path);
        } catch (err) {
          app.ui.notice(`Could not open the note: ${(err as Error).message}`, { kind: 'error' });
        }
      },
      noteConversation,
      review(item, path) {
        openReview(app, { from: item.from, path, conversation: session()?.id ?? '' });
      },
      checkpoints: vaultId ? createCheckpoints(native, vaultId) : null,
      revision,
      sessionChanged(changedSession) {
        setRevision((n) => n + 1);
        clearTimeout(dirty.get(changedSession.id)?.timer);
        const timer = setTimeout(() => {
          // A turn that started meanwhile reports again when it ends.
          if (changedSession.status() === 'idle') saveNow(changedSession);
        }, SAVE_DELAY_MS);
        dirty.set(changedSession.id, { session: changedSession, timer });
      },
      draft,
      setDraft,
      focusComposer() {
        focusUntil = Date.now() + FOCUS_WAIT_MS;
        applyFocus();
        // A collapsed sidebar is still hidden in this task.
        if (focusUntil) setTimeout(applyFocus, 0);
      },
      registerComposer(el) {
        composer = el;
        queueMicrotask(applyFocus);
        return () => {
          if (composer === el) composer = undefined;
        };
      },
      dispose() {
        probes++;
        window.removeEventListener('tessera:flush', onFlushRequest);
        offMetadata?.();
        consent.dispose();
        exclusion.dispose();
        void flush();
        const current = session();
        if (current) leave(current);
        disposeRoot();
      },
    };
    if (controller.available) void history();
    return controller;
  });
}

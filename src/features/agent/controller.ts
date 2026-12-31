import { createMemo, createRoot, createSignal, createEffect, on, type Accessor } from 'solid-js';
import type { App } from '@/core/app';
import type { NativeAgent } from '@/platform/agentNative';
import { localDeviceStore, vaultIdentity } from '../customize/plugins/deviceStore';
import { createConsentStore } from './consent';
import { createAgentSession } from './session';
import { createCheckpoints, createElectronTransport } from './transport';
import { createVaultTools } from './tools';
import { DEFAULT_PREFS, type AgentCliInfo, type AgentPrefs, type AgentSession, type ConsentStore, type TranscriptItem } from './types';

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
  review(item: ChangesItem, path: string): void;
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
          if (!vaultId || !vaultRoot) throw new Error('The agent is not available for this vault.');
          current = createAgentSession({
            app,
            transport: createElectronTransport(native),
            checkpoints: createCheckpoints(native, vaultId),
            consent,
            tools: createVaultTools(),
            vaultRoot,
            vaultId,
            model: prefs().model,
            effort: prefs().effort,
            onChange: (s) => controller.sessionChanged(s),
          });
          setSession(current);
        }
        await current.send(text);
      },
      async newConversation() {
        const current = session();
        if (!current) return;
        if (current.status() !== 'idle') {
          const ok = await app.ui.confirm({ title: 'Start a new conversation?', message: 'The agent is still working. Starting a new conversation stops it.', confirmLabel: 'Stop and start new', cancelFocused: true });
          if (!ok || session() !== current) return;
        }
        setSession(null);
        current.dispose();
      },
      review(_item, path) {
        if (!app.vault.exists(path)) return app.ui.notice(`${path} no longer exists.`);
        void app.workspace.openFile(path).catch((err) => app.ui.notice(`Could not open ${path}: ${(err as Error).message}`, { kind: 'error' }));
      },
      revision,
      sessionChanged(_session) {
        setRevision((n) => n + 1);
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
        session()?.dispose();
        setSession(null);
        disposeRoot();
      },
    };
    return controller;
  });
}

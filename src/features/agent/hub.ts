import { batch, createEffect, createMemo, createRoot, createSignal, on, untrack, type Accessor } from 'solid-js';
import type { App } from '@/core/app';
import type { NativeAgent } from '@/platform/agentNative';
import { localDeviceStore, vaultIdentity } from '../customize/plugins/deviceStore';
import { createConsentStore, createExclusion } from './consent';
import { createAgentController, type AgentController } from './controller';
import { createConversations, type Conversations } from './history/conversations';
import type { HistoryEntry } from './history/store';
import { CONVERSATION_KEY } from './history/transcriptNote';
import { noteInView } from './placementStore';
import { parsePrefs, prefNotices } from './prefs';
import { createProviderProbes, type ProviderProbes } from './probes';
import { PROVIDER_IDS } from './providers';
import { createAgentSession } from './session';
import { createVaultTools } from './tools';
import { createCheckpoints, createElectronTransport, createPaths } from './transport';
import { createTurnLog, type TurnLog } from './turns';
import { DEFAULT_PREFS, type AgentCheckpoints, type AgentPrefs, type AgentProvider, type AgentSession, type ConsentStore, type SessionSnapshot } from './types';

/** What the agents of a window share, and the agents themselves. */
export interface AgentHub {
  readonly consent: ConsentStore;
  readonly prefs: Accessor<AgentPrefs>;
  setPrefs(patch: Partial<AgentPrefs>): void;
  /** False for a vault without a folder on this computer. */
  readonly available: boolean;
  /** Null for a vault without a folder on this computer. */
  readonly checkpoints: AgentCheckpoints | null;
  readonly probes: ProviderProbes;
  readonly conversations: Conversations;
  /** Whether the user excluded or locked anything. Reactive. */
  excluding(): boolean;
  readonly agents: Accessor<readonly AgentController[]>;
  /** Without `provider` the agent starts with the one chosen last. */
  create(provider?: AgentProvider): AgentController;
  /** Ends the agent's turn and saves its conversation. No other agent is touched. */
  close(agent: AgentController): void;
  /** Also for the agents whose conversation has not started. */
  chooseDefaultProvider(provider: AgentProvider): void;
  /** Reactive. Any agent, because all of them work in the same vault, and also one that is closed and still ending. */
  turnRunning(): boolean;
  readonly revert: TurnLog['revert'];
  /** The conversation whose note is the active file. */
  readonly noteConversation: Accessor<HistoryEntry | null>;
  /** For an agent of this hub. Throws for a vault without a folder on this computer. */
  createSession(provider: Accessor<AgentProvider>, restore?: SessionSnapshot): AgentSession;
  dispose(): void;
}

export function createAgentHub(app: App, native: NativeAgent): AgentHub {
  return createRoot((disposeRoot) => {
    const vaultId = (app.fs as unknown as { vault?: { id?: string } }).vault?.id;
    const root = app.fs.absolutePath?.('');
    const place = vaultId && root ? { vaultId, root, paths: createPaths(native, vaultId) } : null;
    const consent = createConsentStore(localDeviceStore(), vaultIdentity(app));
    const exclusion = createExclusion(app, consent);
    const storedPrefs = () => app.settings.data<unknown>('agent', DEFAULT_PREFS);
    const prefs = createMemo(() => parsePrefs(storedPrefs()));
    const probes = createProviderProbes(native, consent);
    const turns = createTurnLog();
    const [agents, setAgents] = createSignal<readonly AgentController[]>([]);

    for (const provider of PROVIDER_IDS) {
      const path = createMemo(() => consent.consent().cliPaths[provider]);
      createEffect(on(path, () => probes.recheck(provider), { defer: true }));
    }

    const conversations = createConversations({
      app,
      prefs,
      exclusion,
      turns,
      place,
      openSession: (id) => agents().map((a) => a.session()).find((s) => s?.id === id) ?? undefined,
    });
    const onFlushRequest = (e: Event) => (e as CustomEvent<Promise<unknown>[]>).detail.push(conversations.flush());
    window.addEventListener('tessera:flush', onFlushRequest);

    const [metaTick, setMetaTick] = createSignal(0);
    const offMetadata = app.metadata.on('changed', (path) => {
      if (path === noteInView(app)?.path) setMetaTick((n) => n + 1);
    });
    const noteConversation = createMemo(() => {
      metaTick();
      const path = noteInView(app)?.path;
      const id = path ? app.metadata.getCache(path)?.frontmatter?.[CONVERSATION_KEY] : undefined;
      return conversations.entries().find((e) => e.id === id) ?? null;
    });

    const hub: AgentHub = {
      consent,
      prefs,
      setPrefs: (patch) => app.settings.setData('agent', { ...prefs(), ...patch }),
      available: place !== null,
      checkpoints: place && createCheckpoints(native, place.vaultId),
      probes,
      conversations,
      excluding() {
        void exclusion.policy();
        return exclusion.active();
      },
      agents,
      create(provider = untrack(consent.consent).provider) {
        const agent = createAgentController(app, hub, provider);
        setAgents((all) => [...all, agent]);
        return agent;
      },
      close(agent) {
        setAgents((all) => all.filter((a) => a !== agent));
        agent.dispose();
      },
      chooseDefaultProvider(provider) {
        batch(() => {
          consent.update({ provider });
          for (const agent of agents()) if (!agent.conversation()) agent.chooseProvider(provider);
        });
      },
      turnRunning: turns.running,
      revert: turns.revert,
      noteConversation,
      createSession(provider, restore) {
        if (!place) throw new Error('The agent is not available for this vault.');
        return createAgentSession({
          app,
          transport: createElectronTransport(native),
          paths: place.paths,
          checkpoints: hub.checkpoints,
          consent,
          provider,
          exclusion,
          turns,
          tools: createVaultTools(),
          vaultRoot: place.root,
          vaultId: place.vaultId,
          models: prefs().models,
          effort: prefs().effort,
          startNotices: prefNotices(storedPrefs(), provider()),
          restore,
          onChange: conversations.changed,
        });
      },
      dispose() {
        probes.dispose();
        window.removeEventListener('tessera:flush', onFlushRequest);
        offMetadata?.();
        void conversations.flush();
        for (const agent of agents()) hub.close(agent);
        consent.dispose();
        exclusion.dispose();
        disposeRoot();
      },
    };
    if (hub.available) void conversations.refresh();
    return hub;
  });
}

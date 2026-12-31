import { batch, createEffect, createMemo, createRoot, createSignal, on, Show, untrack, type Accessor } from 'solid-js';
import type { App } from '@/core/app';
import type { Leaf, MenuItem, ViewStatus } from '@/ui/api';
import { AgentPane } from './AgentPane';
import type { AgentController } from './controller';
import { showHistory } from './history';
import type { AgentHub } from './hub';
import {
  AGENT_PANE, AGENT_VIEW, AGENT_VIEW_SPEC, agentPane, agentTabState, placementStore, SIDE_LABEL, SIDES, type AgentPlacement, type AgentSide,
} from './placementStore';

/**
 * Puts each agent of the hub in one place: one is docked in a sidebar, and every agent tab has its own. A tab's
 * agent starts when the tab is first shown, with the conversation that the tab's view state names.
 */
export interface AgentHost {
  readonly hub: AgentHub;
  readonly side: Accessor<AgentSide>;
  readonly docked: Accessor<AgentController>;
  /** The agent the user worked with last. */
  current(): AgentController;
  /** Called by a surface when the user works in it. */
  use(agent: AgentController): void;
  isDocked(agent: AgentController): boolean;
  /** Shows the agent and puts the focus in its message box. */
  reveal(agent: AgentController): void;
  /** Shows the conversation where it is open, or else in this agent. */
  openConversation(id: string, agent: AgentController): void;
  newTab(): void;
  /** Moves the docked agent to a tab and docks a new one. */
  moveToTab(): void;
  /** Docks the agent of a tab. The docked one takes its place in the tab unless it is empty. */
  moveToSidebar(agent: AgentController): void;
  /** Moves the docked agent to a sidebar, stores the choice and shows it there. */
  setSide(side: AgentSide): void;
  /** What the menus of the agent's surface and of its tab offer. */
  menu(agent: AgentController): MenuItem[];
  dispose(): void;
}

function statusOf(agent: AgentController): ViewStatus | undefined {
  if (agent.approvals().length) return 'attention';
  return (agent.session()?.status() ?? 'idle') === 'idle' ? undefined : 'running';
}

export function createAgentHost(app: App, hub: AgentHub): AgentHost {
  return createRoot((disposeRoot) => {
    const { workspace } = app;
    const store = placementStore(app);
    const [docked, setDocked] = createSignal(hub.create());
    const [tabs, setTabs] = createSignal<ReadonlyMap<Leaf, AgentController>>(new Map());
    let used: AgentController | undefined;
    let disposed = false;

    const isAgentTab = (leaf: Leaf) => leaf.viewState().type === AGENT_VIEW;
    const leafOf = (agent: AgentController) => [...tabs()].find(([, a]) => a === agent)?.[0];
    const bind = (leaf: Leaf, agent: AgentController) => setTabs((all) => new Map(all).set(leaf, agent));
    const unbind = (leaf: Leaf) => setTabs((all) => new Map([...all].filter(([l]) => l !== leaf)));

    /** Ends the agents of tabs that were closed or show something else. */
    function closeGone(): void {
      const open = new Set(workspace.leaves().filter(isAgentTab));
      for (const [leaf, agent] of untrack(tabs)) {
        if (open.has(leaf)) continue;
        unbind(leaf);
        hub.close(agent);
      }
    }

    /** The tab with this conversation. That of a tab not shown yet is known from its view state. */
    const tabWith = (id: string) =>
      workspace.leaves().find((leaf) => {
        const agent = tabs().get(leaf);
        return isAgentTab(leaf) && (agent ? agent.has(id) : agentTabState(leaf.viewState()).conversation === id);
      });

    function agentOf(leaf: Leaf): AgentController {
      closeGone();
      const known = tabs().get(leaf);
      if (known) return known;
      const { conversation, provider } = agentTabState(leaf.viewState());
      const agent = hub.create(provider);
      // A saved layout can name a conversation that is open elsewhere by now.
      const free = conversation !== undefined && !docked().has(conversation) && [undefined, leaf].includes(tabWith(conversation));
      if (free) void agent.openConversation(conversation);
      bind(leaf, agent);
      return agent;
    }

    /** Keeps the view state of each tab in step with its agent, for the tab's title and the saved layout. */
    createEffect(() => {
      for (const [leaf, agent] of tabs()) {
        createEffect(() => {
          const provider = agent.provider();
          const conversation = agent.conversation() ?? undefined;
          const session = agent.session();
          const title = session?.title();
          untrack(() => {
            const now = agentTabState(leaf.viewState());
            // Until a conversation is loaded, the tab keeps the title it was saved with.
            const next = { provider, conversation, title: session || !conversation ? title : now.title };
            if (now.provider !== next.provider || now.conversation !== next.conversation || now.title !== next.title) leaf.patchState(next);
          });
        });
      }
    });
    createEffect(on(() => workspace.leaves().filter(isAgentTab), closeGone, { defer: true }));
    const inActiveTab = createMemo(() => {
      const leaf = workspace.activeLeaf();
      return leaf ? tabs().get(leaf) : undefined;
    });
    createEffect(() => {
      const agent = inActiveTab();
      if (!agent) return;
      used = agent;
      // The click that chose the tab moves the focus after this.
      setTimeout(() => {
        if (document.activeElement === document.body && untrack(inActiveTab) === agent) agent.focusComposer();
      });
    });

    async function restoreDocked(): Promise<void> {
      const agent = docked();
      const id = store.dockedConversation();
      const known = id !== null && hub.available && (await hub.conversations.refresh()).some((e) => e.id === id);
      if (known && docked() === agent && !agent.session() && !tabWith(id)) await agent.openConversation(id);
    }
    const host: AgentHost = {
      hub,
      side: store.side,
      docked,
      current: () => (used && hub.agents().includes(used) ? used : docked()),
      use: (agent) => (used = agent),
      isDocked: (agent) => docked() === agent,
      reveal(agent) {
        const leaf = leafOf(agent);
        used = agent;
        if (leaf) workspace.setActiveLeaf(leaf);
        else workspace.revealPane(AGENT_PANE);
        agent.focusComposer();
      },
      openConversation(id, agent) {
        const leaf = tabWith(id);
        if (leaf) return workspace.setActiveLeaf(leaf);
        if (docked().has(id)) return host.reveal(docked());
        host.reveal(agent);
        void agent.openConversation(id);
      },
      newTab() {
        const leaf = workspace.openView(AGENT_VIEW, { target: 'tab', state: { provider: hub.consent.consent().provider } });
        host.reveal(untrack(() => agentOf(leaf)));
      },
      moveToTab() {
        const agent = docked();
        batch(() => {
          setDocked(hub.create(agent.provider()));
          const state = { provider: agent.provider(), conversation: agent.conversation() ?? undefined };
          bind(workspace.openView(AGENT_VIEW, { target: 'tab', state }), agent);
        });
        host.reveal(agent);
      },
      moveToSidebar(agent) {
        const leaf = leafOf(agent);
        if (!leaf) return;
        const before = docked();
        const isEmpty = !before.conversation() && !before.draft().trim();
        batch(() => {
          setDocked(agent);
          if (isEmpty) {
            unbind(leaf);
            workspace.closeLeaf(leaf, { silent: true });
            hub.close(before);
          } else bind(leaf, before);
        });
        host.reveal(agent);
      },
      setSide(side) {
        if (side !== store.side()) {
          unmountPane();
          store.setSide(side);
          unmountPane = mountPane();
        }
        host.reveal(docked());
      },
      menu(agent) {
        const id = agent.session()?.id;
        const entry = hub.conversations.entries().find((e) => e.id === id);
        const moves: MenuItem[] = host.isDocked(agent)
          ? [
              { label: 'Move to a tab', icon: 'maximize-2', onClick: host.moveToTab },
              ...SIDES.filter((side) => side !== store.side()).map((side) => ({ label: `Move to ${SIDE_LABEL[side].toLowerCase()}`, icon: `panel-${side}`, onClick: () => host.setSide(side) })),
            ]
          : [{ label: `Move to ${SIDE_LABEL[store.side()].toLowerCase()}`, icon: `panel-${store.side()}`, onClick: () => host.moveToSidebar(agent) }];
        return [
          { label: 'New agent in a tab', icon: 'plus', onClick: host.newTab },
          ...moves,
          { type: 'separator' },
          { label: 'Open conversation note', icon: 'file-text', disabled: !entry?.notePath, onClick: () => void hub.conversations.openNote(entry!.id) },
          { label: 'Delete conversation', icon: 'trash-2', danger: true, disabled: !entry, onClick: () => void agent.deleteConversation() },
        ];
      },
      // Open agent tabs stay, so that the saved layout brings them back at the next start.
      dispose() {
        disposed = true;
        unmountPane();
        for (const off of offs) off();
        disposeRoot();
      },
    };
    const surface = (agent: () => AgentController | undefined, placement: () => AgentPlacement) => (
      <Show when={agent()} keyed>
        {(shown) => <AgentPane app={app} host={host} agent={shown} placement={placement()} />}
      </Show>
    );

    const mountPane = () =>
      workspace.registerPane({
        ...agentPane(store.side()),
        component: () => surface(docked, store.side),
        badge: () => docked().approvals().length || null,
        status: () => statusOf(docked()),
      });

    let unmountPane = mountPane();
    const offs = [
      workspace.registerView({
        ...AGENT_VIEW_SPEC,
        component: ({ leaf }) => {
          untrack(() => agentOf(leaf));
          return surface(() => tabs().get(leaf), () => 'tab');
        },
        canClose(leaf) {
          const status = tabs().get(leaf)?.session()?.status() ?? 'idle';
          return status === 'idle' || app.ui.confirm({ title: 'Stop the agent and close?', message: 'The agent is still working. The conversation stays in the history.', confirmLabel: 'Stop and close', cancelFocused: true });
        },
        status(leaf) {
          const agent = tabs().get(leaf);
          return agent && statusOf(agent);
        },
        actions(leaf) {
          const agent = tabs().get(leaf);
          if (!agent) return [];
          return [
            { icon: 'history', label: 'History', onClick: () => void showHistory(app, host, agent) },
            { icon: 'square-pen', label: 'New conversation', onClick: () => void agent.newConversation() },
          ];
        },
        menu(leaf) {
          const agent = tabs().get(leaf);
          return agent ? host.menu(agent) : [];
        },
      }),
    ];
    void restoreDocked().finally(() =>
      createRoot((dispose) => {
        if (disposed) return dispose();
        offs.push(dispose);
        createEffect(() => store.setDockedConversation(docked().conversation()));
      }),
    );
    return host;
  });
}

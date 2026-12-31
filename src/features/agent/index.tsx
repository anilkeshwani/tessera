import type { App, Feature } from '@/core/app';
import type { NativeAgent } from '@/platform/agentNative';
import { AgentSettings } from './AgentSettings';
import { showHistory } from './history';
import { createAgentHub, type AgentHub } from './hub';
import { createAgentHost, type AgentHost } from './placement';
import { SIDE_COMMANDS } from './placementStore';
import { reviewViewDefinition, type ReviewDeps } from './review';
import './agent.css';

function addSelection(app: App, host: AgentHost, checking: boolean): boolean {
  const editor = app.workspace.activeEditor();
  const selection = editor?.getSelection() ?? '';
  if (!editor || !selection.trim()) return false;
  if (checking) return true;
  const quote = selection.replace(/\n+$/, '').split('\n').map((l) => (l ? `> ${l}` : '>')).join('\n');
  const agent = host.current();
  const before = agent.draft().replace(/\n+$/, '');
  agent.setDraft(`${before ? `${before}\n\n` : ''}${quote}\n\n${app.metadata.generateLink(editor.path, '')}\n\n`);
  host.reveal(agent);
  return true;
}

export function reviewDeps(app: App, hub: AgentHub, native: NativeAgent): Omit<ReviewDeps, 'checkpoints'> {
  const slashed = (p: string) => p.replace(/\\/g, '/').normalize('NFC');
  return {
    app,
    turnRunning: hub.turnRunning,
    revert: hub.revert,
    onReverted: (id, paths) => hub.agents().map((a) => a.session()).find((s) => s?.id === id)?.noteRestored(paths),
    async isPlainFile(path) {
      const vaultId = (app.fs as unknown as { vault?: { id?: string } }).vault?.id;
      const root = app.fs.absolutePath?.('')?.replace(/[\\/]+$/, '');
      if (!vaultId || !root) return false;
      // The root may itself be reached through a link, so both sides are resolved.
      const [realRoot, real] = await native.realPaths(vaultId, [root, `${root}/${path}`]);
      return !!realRoot && !!real && slashed(real) === slashed(`${realRoot}/${path}`);
    },
  };
}

/** Chat with the CLIs of the providers the user chose. Desktop only: `src/features/index.ts` adds it when building for Electron. */
export const agentFeature: Feature = {
  id: 'agent',
  name: 'Agent',
  defaultOn: false,
  description: "Chat with Claude Code, Codex, Codex (API key) or Grok inside the vault, with several at once if you like. They use the app's search and links, ask before changing notes and let you review and restore every change.",
  setup(app) {
    const native = window.tesseraNative?.agent;
    if (!native) return;
    const hub = createAgentHub(app, native);
    const host = createAgentHost(app, hub);
    const offs = [
      () => host.dispose(),
      ...(hub.checkpoints ? [app.workspace.registerView(reviewViewDefinition({ ...reviewDeps(app, hub, native), checkpoints: hub.checkpoints }))] : []),
      app.workspace.registerSettingsTab({ id: 'agent', title: 'Agent', icon: 'sparkles', section: 'features', order: 46, component: () => <AgentSettings app={app} host={host} /> }),
      app.commands.register({ id: 'agent:open', name: 'Agent: Open agent', icon: 'sparkles', run: () => host.reveal(host.docked()) }),
      app.commands.register({ id: 'agent:new-tab', name: 'Agent: New agent in a tab', icon: 'plus', run: host.newTab }),
      app.commands.register({
        id: 'agent:move-to-tab',
        name: 'Agent: Move this conversation to a tab',
        icon: 'maximize-2',
        check: (checking) => {
          if (!host.isDocked(host.current())) return false;
          if (!checking) host.moveToTab();
          return true;
        },
      }),
      app.commands.register({
        id: 'agent:move-to-sidebar',
        name: 'Agent: Move this conversation to the sidebar',
        icon: 'panel-right',
        check: (checking) => {
          const agent = host.current();
          if (host.isDocked(agent)) return false;
          if (!checking) host.moveToSidebar(agent);
          return true;
        },
      }),
      ...SIDE_COMMANDS.map(({ id, name, icon, side }) =>
        app.commands.register({
          id,
          name,
          icon,
          check: (checking) => {
            if (host.side() === side) return false;
            if (!checking) host.setSide(side);
            return true;
          },
        }),
      ),
      app.commands.register({ id: 'agent:new-conversation', name: 'Agent: New conversation', icon: 'square-pen', run: () => host.current().newConversation() }),
      app.commands.register({
        id: 'agent:stop',
        name: 'Agent: Stop',
        icon: 'square',
        check: (checking) => {
          const session = host.current().session();
          const status = session?.status();
          if (!session || (status !== 'running' && status !== 'starting')) return false;
          if (!checking) session.stop();
          return true;
        },
      }),
      app.commands.register({ id: 'agent:show-history', name: 'Agent: Show conversation history', icon: 'history', run: () => showHistory(app, host, host.current()) }),
      app.commands.register({
        id: 'agent:open-conversation-note',
        name: 'Agent: Open conversation note',
        icon: 'file-text',
        check: (checking) => {
          const id = host.current().session()?.id;
          if (!id || !hub.conversations.entries().some((e) => e.id === id && e.notePath)) return false;
          if (!checking) void hub.conversations.openNote(id);
          return true;
        },
      }),
      app.commands.register({ id: 'agent:add-selection', name: 'Agent: Add selection to the conversation', icon: 'text-select', check: (checking) => addSelection(app, host, checking) }),
    ];
    return () => {
      for (const off of offs) off();
      hub.dispose();
    };
  },
};

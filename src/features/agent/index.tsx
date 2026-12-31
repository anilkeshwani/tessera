import type { App, Feature } from '@/core/app';
import { AgentSettings } from './AgentSettings';
import { createAgentController, type AgentController } from './controller';
import { showHistory } from './history';
import { createAgentHost } from './placement';
import { PLACEMENT_COMMANDS, revealAgent } from './placementStore';
import { reviewViewDefinition, type ReviewDeps } from './review';
import type { NativeAgent } from '@/platform/agentNative';
import './agent.css';

function addSelection(app: App, controller: AgentController, checking: boolean): boolean {
  const editor = app.workspace.activeEditor();
  const selection = editor?.getSelection() ?? '';
  if (!editor || !selection.trim()) return false;
  if (checking) return true;
  const quote = selection.replace(/\n+$/, '').split('\n').map((l) => (l ? `> ${l}` : '>')).join('\n');
  const before = controller.draft().replace(/\n+$/, '');
  controller.setDraft(`${before ? `${before}\n\n` : ''}${quote}\n\n${app.metadata.generateLink(editor.path, '')}\n\n`);
  revealAgent(app);
  controller.focusComposer();
  return true;
}

export function reviewDeps(app: App, controller: AgentController, native: NativeAgent): Omit<ReviewDeps, 'checkpoints'> {
  const shown = (id: string) => {
    const session = controller.session();
    return session?.id === id ? session : null;
  };
  const slashed = (p: string) => p.replace(/\\/g, '/').normalize('NFC');
  return {
    app,
    // Any turn, because every conversation works in the same vault.
    turnRunning: () => (controller.session()?.status() ?? 'idle') !== 'idle',
    onReverted: (id, paths) => shown(id)?.noteRestored(paths),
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

/** Chat with the CLI of the provider the user chose. Desktop only: `src/features/index.ts` adds it when building for Electron. */
export const agentFeature: Feature = {
  id: 'agent',
  name: 'Agent',
  defaultOn: false,
  description: "Chat with Claude Code, Codex, Codex (API key) or Grok inside the vault. It uses the app's search and links, asks before changing notes and lets you review and restore every change.",
  setup(app) {
    const native = window.tesseraNative?.agent;
    if (!native) return;
    const controller = createAgentController(app, native);
    const host = createAgentHost(app, controller);
    const offs = [
      () => host.dispose(),
      ...(controller.checkpoints
        ? [app.workspace.registerView(reviewViewDefinition({ ...reviewDeps(app, controller, native), checkpoints: controller.checkpoints }))]
        : []),
      app.workspace.registerSettingsTab({ id: 'agent', title: 'Agent', icon: 'sparkles', section: 'features', order: 46, component: () => <AgentSettings app={app} controller={controller} host={host} /> }),
      app.commands.register({
        id: 'agent:open',
        name: 'Agent: Open agent',
        icon: 'sparkles',
        run: () => {
          revealAgent(app);
          controller.focusComposer();
        },
      }),
      ...PLACEMENT_COMMANDS.map(({ id, name, icon, placement }) =>
        app.commands.register({
          id,
          name,
          icon,
          check: (checking) => {
            if (host.placement() === placement) return false;
            if (checking) return true;
            host.moveTo(placement);
            controller.focusComposer();
            return true;
          },
        }),
      ),
      app.commands.register({ id: 'agent:new-conversation', name: 'Agent: New conversation', icon: 'square-pen', run: () => controller.newConversation() }),
      app.commands.register({
        id: 'agent:stop',
        name: 'Agent: Stop',
        icon: 'square',
        check: (checking) => {
          const session = controller.session();
          const status = session?.status();
          if (!session || (status !== 'running' && status !== 'starting')) return false;
          if (!checking) session.stop();
          return true;
        },
      }),
      app.commands.register({ id: 'agent:show-history', name: 'Agent: Show conversation history', icon: 'history', run: () => showHistory(app, controller) }),
      app.commands.register({
        id: 'agent:open-conversation-note',
        name: 'Agent: Open conversation note',
        icon: 'file-text',
        check: (checking) => {
          const id = controller.session()?.id;
          if (!id || !controller.entries().some((e) => e.id === id && e.notePath)) return false;
          if (!checking) void controller.openConversationNote(id);
          return true;
        },
      }),
      app.commands.register({ id: 'agent:add-selection', name: 'Agent: Add selection to the conversation', icon: 'text-select', check: (checking) => addSelection(app, controller, checking) }),
    ];
    return () => {
      for (const off of offs) off();
      controller.dispose();
    };
  },
};

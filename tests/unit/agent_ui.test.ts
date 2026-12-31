// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createComponent, createSignal } from 'solid-js';
import { createStore } from 'solid-js/store';
import { render } from 'solid-js/web';
import type { App } from '@/core/app';
import { DEFAULT_SETTINGS } from '@/core/settings';
import { renderAgentMarkdown } from '@/features/agent/agentMarkdown';
import { AgentPane } from '@/features/agent/AgentPane';
import { AgentSettings } from '@/features/agent/AgentSettings';
import type { AgentController } from '@/features/agent/controller';
import { parsePrefs, prefNotices } from '@/features/agent/prefs';
import type { AgentHub } from '@/features/agent/hub';
import type { AgentHost } from '@/features/agent/placement';
import type { AgentPlacement } from '@/features/agent/placementStore';
import { validateStartOptions } from '../../electron/agent/options';
import { PROVIDER_IDS, PROVIDERS } from '@/features/agent/providers';
import { describeTool } from '@/features/agent/ToolRow';
import { patchFile } from '@/features/agent/approvalFiles';
import { inputFiles, inputText } from '@/features/agent/toolInput';
import { DEFAULT_CONSENT, DEFAULT_PREFS, type AgentCliInfo, type AgentConsent, type AgentProvider, type AgentSession, type ApprovalFile, type SessionStatus, type TranscriptItem } from '@/features/agent/types';

vi.mock('@/features/agent/approvalFiles', async (original) => {
  const real = await original<typeof import('@/features/agent/approvalFiles')>();
  return { ...real, patchFile: vi.fn(real.patchFile) };
});

const NOTES: Record<string, string> = { 'Read note': 'Read note.md', 'Unseen note': 'Unseen note.md' };

function fakeApp(confirm = true) {
  return {
    settings: { store: structuredClone(DEFAULT_SETTINGS) },
    metadata: { resolve: (p: string) => NOTES[p] ?? null },
    vault: { exists: () => true },
    workspace: { openFile: vi.fn(async () => {}), openLink: vi.fn(async () => {}) },
    commands: { get: () => undefined, execute: vi.fn() },
    ui: { notice: vi.fn(), confirm: vi.fn(async () => confirm), menu: vi.fn(), openSettings: vi.fn() },
  } as unknown as App;
}

function fakeSession(initial: TranscriptItem[] = [], read: string[] = []) {
  const [items, setItems] = createStore<TranscriptItem[]>(initial);
  const [status, setStatus] = createSignal<SessionStatus>('idle');
  const session: AgentSession = {
    id: 's',
    status,
    items,
    usage: () => ({ contextTokens: 12_000, contextWindow: 100_000, costUsd: 0.031 }),
    title: () => 'A title',
    activity: () => (status() === 'idle' ? '' : 'Thinking'),
    send: vi.fn(async () => {}),
    stop: vi.fn(),
    answerApproval: vi.fn(),
    restore: vi.fn(async () => []),
    noteRestored: () => {},
    addNotice: () => {},
    wasRead: (p) => read.includes(p),
    snapshot: () => { throw new Error('unused'); },
    settled: async () => {},
    dispose: vi.fn(),
  };
  return { session, setItems, setStatus };
}

const info = (provider: AgentProvider, more: Partial<AgentCliInfo> = {}): AgentCliInfo => ({ provider, found: true, version: `${provider} 1.0`, git: true, sandbox: true, ...more });

interface FakeHub {
  consent?: Partial<AgentConsent>;
  infos?: Partial<Record<AgentProvider, AgentCliInfo>>;
  excluding?: boolean;
  /** Another agent works. */
  busy?: boolean;
}

function fakeAgent(session: AgentSession | null, { consent = {}, infos = { claude: info('claude') }, excluding = false, busy = false }: FakeHub = {}) {
  const [draft, setDraft] = createSignal('');
  const value = { ...DEFAULT_CONSENT, ...consent };
  const hub = {
    consent: { available: true, consent: () => value, update: vi.fn(), dispose: () => {} },
    prefs: () => DEFAULT_PREFS,
    setPrefs: vi.fn(),
    available: true,
    checkpoints: null,
    probes: { info: (p: AgentProvider) => infos[p], recheck: vi.fn(), findMissing: vi.fn(), dispose: () => {} },
    conversations: { entries: () => [], refresh: vi.fn(async () => []), openNote: vi.fn(async () => {}) },
    excluding: () => excluding,
    chooseDefaultProvider: vi.fn(),
    turnRunning: () => busy || (session?.status() ?? 'idle') !== 'idle',
    noteConversation: () => null,
  } as unknown as AgentHub;
  const agent: AgentController = {
    hub,
    provider: () => value.provider,
    chooseProvider: vi.fn(),
    session: () => session,
    conversation: () => session?.id ?? null,
    has: (id) => session?.id === id,
    approvals: () => (session?.items ?? []).flatMap((i) => (i.kind === 'tool' && i.approval ? [i.approval.title] : [])),
    send: vi.fn(async (text: string) => session?.send(text)),
    newConversation: vi.fn(async () => {}),
    openConversation: vi.fn(async () => {}),
    deleteConversation: vi.fn(async () => {}),
    review: vi.fn(),
    draft,
    setDraft,
    focusComposer: vi.fn(),
    scrollAnchors: new WeakMap(),
    registerComposer: () => () => {},
    dispose: vi.fn(),
  };
  return agent;
}

const fakeHost = (hub: AgentHub) => ({ hub, side: () => 'right', setSide: vi.fn(), use: vi.fn(), menu: () => [], openConversation: vi.fn() }) as unknown as AgentHost;

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
  vi.useRealTimers();
});

function mount(app: App, agent: AgentController, placement: AgentPlacement = 'right') {
  const host = document.body.appendChild(document.createElement('div'));
  dispose = render(() => createComponent(AgentPane, { app, agent, host: fakeHost(agent.hub), placement }), host);
  return host;
}

const q = <T extends Element = HTMLElement>(host: ParentNode, selector: string) => host.querySelector<T & Element>(selector) as T;
function mountSettings(app: App, agent: AgentController) {
  const agentHost = fakeHost(agent.hub);
  const host = document.body.appendChild(document.createElement('div'));
  dispose = render(() => createComponent(AgentSettings, { app, host: agentHost }), host);
  return { host, agentHost };
}

const button = (host: ParentNode, text: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === text)!;
const tick = () => new Promise((r) => setTimeout(r, 0));

const approvalItem = (canRemember: boolean): TranscriptItem => ({
  kind: 'tool', id: 't1', name: 'Bash', input: { command: 'ls' }, status: 'awaiting-approval',
  approval: { title: 'Run a command', detail: 'ls', paths: [], canRemember },
});
const changesItem: TranscriptItem = {
  kind: 'changes', id: 'c', from: 'aaa', to: 'bbb',
  files: [{ path: 'A.md', status: 'modified', binary: false, added: 2, removed: 1 }, { path: 'B.md', status: 'added', binary: false, added: 4, removed: 0 }],
};

describe('transcript', () => {
  it('renders each item kind and the status line', () => {
    const { session } = fakeSession([
      { kind: 'user', id: 'u', text: 'Hello **there**', at: 0, checkpoint: null },
      { kind: 'assistant', id: 'a', text: 'An **answer**', streaming: false },
      { kind: 'tool', id: 't', name: 'mcp__tessera__list_tags', input: {}, status: 'done', result: 'three tags' },
      changesItem,
      { kind: 'notice', id: 'n', text: 'It broke', level: 'error' },
    ]);
    const host = mount(fakeApp(), fakeAgent(session));
    expect(q(host, '.ag-user').textContent).toBe('Hello **there**');
    expect(q(host, '.ag-assistant strong').textContent).toBe('answer');
    expect(q(host, '.ag-tool-summary').textContent).toBe('list tags');
    q<HTMLButtonElement>(host, '.ag-tool-head').click();
    expect(q(host, '.ag-tool').textContent).toContain('three tags');
    expect(q(host, '.ag-changes-head').textContent).toContain('2 files changed');
    expect(q(host, '.ag-removed').textContent).toBe('\u22121');
    expect(q(host, '[role="alert"]').textContent).toBe('It broke');
    expect(q(host, '.ag-usage').textContent).toBe('Context 12% · $0.03');
  });

  it('re-renders streaming text at most every 120 ms and once more at the end', () => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
    const { session, setItems } = fakeSession([{ kind: 'assistant', id: 'a', text: 'one', streaming: true }]);
    const host = mount(fakeApp(), fakeAgent(session));
    const text = () => q(host, '.ag-assistant').textContent!.trim();
    expect(text()).toBe('one');
    setItems(0, { text: 'one two' });
    expect(text()).toBe('one');
    vi.advanceTimersByTime(120);
    expect(text()).toBe('one two');
    setItems(0, { text: 'one two three', streaming: false });
    expect(text()).toBe('one two three');
  });

  it('answers an approval with each button', () => {
    const { session } = fakeSession([approvalItem(true)]);
    const host = mount(fakeApp(), fakeAgent(session));
    expect(q(host, '[aria-live="polite"]').textContent).toBe('The agent asks: Run a command');
    for (const label of ['Allow', 'Always allow this tool', 'Deny']) button(host, label).click();
    expect(q(host, '.ag-approval').textContent).toContain('Until this conversation ends');
    expect(vi.mocked(session.answerApproval).mock.calls).toEqual([['t1', 'allow'], ['t1', 'allow-session'], ['t1', 'deny']]);
  });

  it('does not offer to remember an answer the policy cannot keep', () => {
    const host = mount(fakeApp(), fakeAgent(fakeSession([approvalItem(false)]).session));
    expect(button(host, 'Allow')).toBeDefined();
    expect(button(host, 'Always allow this tool')).toBeUndefined();
    expect(host.textContent).not.toContain('Until this conversation ends');
  });

  it('leaves Tab alone, and Escape on an approval goes to the composer without stopping', () => {
    const { session, setStatus } = fakeSession([approvalItem(true)]);
    setStatus('running');
    const controller = fakeAgent(session);
    const host = mount(fakeApp(), controller);
    const press = (el: Element, key: string) => {
      const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      el.dispatchEvent(e);
      return e.defaultPrevented;
    };
    expect(press(q(host, 'textarea'), 'Tab')).toBe(false);
    expect(press(button(host, 'Deny'), 'Escape')).toBe(true);
    expect(controller.focusComposer).toHaveBeenCalledOnce();
    expect(session.stop).not.toHaveBeenCalled();
    expect(session.answerApproval).not.toHaveBeenCalled();
  });

  it('reverts after a confirmation', async () => {
    const { session } = fakeSession([changesItem]);
    const app = fakeApp(true);
    const host = mount(app, fakeAgent(session));
    button(host, 'Revert all').click();
    await tick();
    expect(session.restore).toHaveBeenLastCalledWith('aaa', ['A.md', 'B.md']);
    q<HTMLButtonElement>(host, '[aria-label="Revert B.md"]').click();
    await tick();
    expect(session.restore).toHaveBeenLastCalledWith('aaa', ['B.md']);
    expect(vi.mocked(app.ui.confirm).mock.calls.map(([o]) => o.title)).toEqual(['Revert 2 files?', 'Revert B.md?']);
  });

  it('does not revert when the confirmation is declined', async () => {
    const { session } = fakeSession([changesItem]);
    const host = mount(fakeApp(false), fakeAgent(session));
    button(host, 'Revert all').click();
    await tick();
    expect(session.restore).not.toHaveBeenCalled();
  });

  it('marks links to notes the agent did not read', () => {
    const { session } = fakeSession([{ kind: 'assistant', id: 'a', text: '[[Read note]] [[Unseen note]] [[No note]]', streaming: false }], ['Read note.md']);
    const app = fakeApp();
    const host = mount(app, fakeAgent(session));
    const marked = [...host.querySelectorAll<HTMLElement>('a.ag-unverified')];
    expect(marked.map((a) => a.dataset.href)).toEqual(['Unseen note']);
    expect(marked[0].title).toBe('The agent did not read this note in this conversation');
    marked[0].click();
    expect(app.workspace.openLink).toHaveBeenCalledWith('Unseen note', '', { target: 'current', origin: 'link' });
  });
});

describe('a remounted transcript', () => {
  it('returns to where it was scrolled, unless it followed the end', async () => {
    const { session } = fakeSession([{ kind: 'user', id: 'a', text: 'one', at: 0, checkpoint: null }, { kind: 'user', id: 'b', text: 'two', at: 0, checkpoint: null }]);
    const controller = fakeAgent(session);
    let scrolled = 0;
    // Two items of 100 px in a view of 50 px.
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const at = this.classList.contains('ag-user') ? [...this.parentElement!.children].indexOf(this) * 100 - scrolled : 0;
      return { top: at, bottom: at + 100 } as DOMRect;
    });
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(200);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(50);
    const scroller = (host: Element) => q(host, '.ag-transcript');
    let host = mount(fakeApp(), controller);
    await tick();
    dispose!();
    expect(controller.scrollAnchors.has(session)).toBe(false);

    host = mount(fakeApp(), controller);
    scrolled = 120;
    scroller(host).scrollTop = 120;
    scroller(host).dispatchEvent(new Event('scroll'));
    expect(button(host, 'Jump to latest')).toBeDefined();
    dispose!();
    expect(controller.scrollAnchors.get(session)).toEqual({ index: 1, offset: 20 });

    scrolled = 0;
    host = mount(fakeApp(), controller);
    await tick();
    expect(scroller(host).scrollTop).toBe(120);
    vi.restoreAllMocks();
  });
});

describe('location setting', () => {
  it('moves the agent', () => {
    const { host, agentHost } = mountSettings(fakeApp(), fakeAgent(null));
    const select = q<HTMLSelectElement>(host, '[aria-label="Location"]');
    expect([...select.options].map((o) => o.textContent)).toEqual(['Right sidebar', 'Left sidebar']);
    select.value = 'left';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    expect(agentHost.setSide).toHaveBeenCalledWith('left');
  });
});

describe('answer rendering', () => {
  it('fetches nothing and runs no block from the agent text', () => {
    const host = document.createElement('div');
    const text = [
      '![a](https://evil.example/?q=secret)',
      '<img src="https://evil.example/x.png"><iframe src="https://evil.example"></iframe>',
      '<div style="background:url(https://evil.example/b)">x</div>',
      '![[Read note]]',
      '```query\nsecret\n```',
      '```mermaid\ngraph TD; a-->b\n```',
    ].join('\n\n');
    const handle = renderAgentMarkdown(fakeApp(), text, host, () => true);
    expect(host.querySelectorAll('img, iframe, .internal-embed, .md-query, .md-mermaid')).toHaveLength(0);
    expect(host.querySelectorAll('[style], [src]')).toHaveLength(0);
    handle.dispose();
  });
});

describe('composer', () => {
  const setup = () => {
    const fake = fakeSession();
    const controller = fakeAgent(fake.session);
    const app = fakeApp();
    const host = mount(app, controller);
    const input = q<HTMLTextAreaElement>(host, 'textarea');
    const type = (value: string) => {
      input.value = value;
      input.dispatchEvent(new InputEvent('input', { bubbles: true }));
    };
    const press = (key: string, init: KeyboardEventInit = {}) => input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
    return { ...fake, controller, app, host, input, type, press };
  };

  it('sends on Enter and clears', async () => {
    const t = setup();
    t.type('Question');
    t.press('Enter');
    await tick();
    expect(t.session.send).toHaveBeenCalledWith('Question');
    expect(t.input.value).toBe('');
  });

  it('does not send on Shift+Enter or while composing', () => {
    const t = setup();
    t.type('Question');
    t.press('Enter', { shiftKey: true });
    t.press('Enter', { isComposing: true });
    expect(t.controller.send).not.toHaveBeenCalled();
    expect(t.input.value).toBe('Question');
  });

  it('turns into Stop while a turn runs, and Escape stops too', () => {
    const t = setup();
    t.setStatus('running');
    expect(button(t.host, 'Send')).toBeUndefined();
    button(t.host, 'Stop').click();
    t.press('Escape');
    expect(t.session.stop).toHaveBeenCalledTimes(2);
    t.setStatus('stopping');
    expect(button(t.host, 'Stopping').disabled).toBe(true);
  });

  it('keeps the text of a rejected send', async () => {
    const t = setup();
    vi.mocked(t.session.send).mockRejectedValue(new Error('No CLI'));
    t.type('Question');
    t.press('Enter');
    await tick();
    expect(t.input.value).toBe('Question');
    expect(t.app.ui.notice).toHaveBeenCalledWith('No CLI', { kind: 'error' });
  });

  it('shows no toast for a refusal that the transcript has', async () => {
    const t = setup();
    vi.mocked(t.session.send).mockImplementation(async () => {
      t.setItems([{ kind: 'notice', id: 'n', text: 'No CLI', level: 'error', settings: true }]);
      throw new Error('No CLI');
    });
    t.type('Question');
    t.press('Enter');
    await tick();
    expect(t.app.ui.notice).not.toHaveBeenCalled();
    button(t.host, 'Open settings').click();
    expect(t.app.ui.openSettings).toHaveBeenCalledWith('agent');
  });

  it('fills the composer from an example', () => {
    const controller = fakeAgent(null);
    const host = mount(fakeApp(), controller);
    button(host, 'Summarize the note I have open').click();
    expect(controller.draft()).toBe('Summarize the note I have open');
    expect(controller.focusComposer).toHaveBeenCalled();
  });

  it('shows the setup state without a CLI', () => {
    const controller = fakeAgent(null, { infos: { claude: info('claude', { found: false, error: 'claude is not on the PATH' }) } });
    const host = mount(fakeApp(), controller);
    expect(host.textContent).toContain('Claude Code was not found');
    expect(host.textContent).toContain('claude is not on the PATH');
    button(host, 'Check again').click();
    expect(controller.hub.probes.recheck).toHaveBeenCalledWith('claude');
  });
});

describe('provider', () => {
  const settings = (consent: Partial<AgentConsent>, more: Omit<FakeHub, 'consent'> = {}) => {
    const provider = consent.provider ?? 'claude';
    const agent = fakeAgent(null, { consent, infos: { [provider]: info(provider) }, ...more });
    return { ...mountSettings(fakeApp(), agent), hub: agent.hub };
  };
  const facts = (host: Element) => [...host.querySelectorAll('.ag-facts li')].map((li) => li.textContent);
  const WARNING = 'Excluded and locked folders: enforced for file tools; shell commands ask every time';

  it('lists every provider with what was found, and looks for each once', () => {
    const { host, hub } = settings({}, { infos: { claude: info('claude'), codex: info('codex'), 'codex-api': info('codex-api', { found: false, error: 'Set up codex-api first.' }) } });
    const rows = [...host.querySelectorAll('[aria-label="Default provider"] label')].map((l) => l.textContent);
    expect(rows).toEqual(['Claude Code Installed, version claude 1.0', 'Codex Installed, version codex 1.0', 'Codex (API key)Not set up', 'GrokLooking for it...']);
    expect(vi.mocked(hub.probes.recheck).mock.calls.map(([p]) => p)).toEqual(['claude', 'codex', 'codex-api', 'grok']);
    host.querySelectorAll<HTMLInputElement>('input[name="ag-provider"]')[1].click();
    expect(hub.chooseDefaultProvider).toHaveBeenCalledWith('codex');
  });

  it('lists what to know about the selected one', () => {
    expect(facts(settings({}).host)).toEqual(['Excluded and locked folders: enforced', 'Shell commands: sandboxed', 'Web searches: run without asking, and opening a page asks first']);
    dispose!();
    expect(facts(settings({ provider: 'grok' }).host).slice(0, 2)).toEqual([WARNING, "Shell commands: run in the vault's sandbox"]);
  });

  it('warns only when something is excluded and commands are allowed', () => {
    for (const [allowShell, excluding] of [[true, true], [true, false], [false, true]]) {
      const { host } = settings({ provider: 'codex', allowShell }, { excluding });
      expect(host.querySelector('.ag-facts .is-warning')?.textContent).toBe(allowShell && excluding ? WARNING : undefined);
      dispose!();
    }
  });

  it('hides what only Claude Code has, and stores a path per provider', () => {
    const { host, hub } = settings({ provider: 'codex', allowShell: true, cliPaths: { grok: '/x/grok' } });
    expect(q(host, '[aria-label="Allow shell commands"]')).not.toBeNull();
    expect(q(host, '[aria-label="Sandbox shell commands"]')).toBeNull();
    expect(q<HTMLInputElement>(host, '[aria-label="Model"]').placeholder).toBe('Default');
    const path = q<HTMLInputElement>(host, '[aria-label="Path to codex"]');
    path.value = ' /x/codex ';
    path.dispatchEvent(new InputEvent('input', { bubbles: true }));
    path.dispatchEvent(new Event('change', { bubbles: true }));
    const patch = vi.mocked(hub.consent.update).mock.calls.at(-1)![0] as (c: AgentConsent) => Partial<AgentConsent>;
    expect(patch(hub.consent.consent())).toEqual({ cliPaths: { grok: '/x/grok', codex: '/x/codex' } });
  });

  it('is chosen in the menu beside the permission mode', () => {
    const agent = fakeAgent(null, { consent: { provider: 'codex' }, infos: { claude: info('claude'), codex: info('codex'), grok: info('grok', { found: false, error: 'Not on the PATH.' }) } });
    const app = fakeApp();
    const host = mount(app, agent);
    vi.mocked(agent.hub.probes.findMissing).mockClear();
    q<HTMLButtonElement>(host, '[aria-label="Provider: Codex"]').click();
    expect(agent.hub.probes.findMissing).toHaveBeenCalledOnce();
    const items = vi.mocked(app.ui.menu).mock.calls[0][0] as { label: string; checked: boolean; disabled: boolean; description: string; onClick(): void }[];
    expect(items.map((i) => [i.label, i.checked, i.disabled])).toEqual([['Claude Code', false, false], ['Codex', true, false], ['Codex (API key)', false, false], ['Grok', false, true]]);
    expect(items[0].description).toBe('Excluded and locked folders: enforced. Shell commands: sandboxed.');
    expect(items[3].description).toBe('Not installed. Not on the PATH.');
    // Seen instead of the name where that has no room.
    expect(q(host, '[aria-label="Provider: Codex"] .ag-pick-short').textContent).toBe('Cx');
    expect(new Set(PROVIDER_IDS.map((id) => PROVIDERS[id].mark)).size).toBe(PROVIDER_IDS.length);
    items[0].onClick();
    expect(agent.chooseProvider).toHaveBeenCalledWith('claude');
  });

  it('is named beside the title in a sidebar, and leaves both to the header of a tab', () => {
    const { session } = fakeSession();
    let host = mount(fakeApp(), fakeAgent(session));
    expect(q(host, '.ag-header').textContent).toBe('A titleClaude Code');
    dispose!();
    host = mount(fakeApp(), fakeAgent(session), 'tab');
    expect(q(host, '.ag-header')).toBeNull();
  });

  it.each([
    ['codex', 'Codex was not found', 'Install the Codex CLI and run codex login.'],
    ['grok', 'Grok was not found', 'Install the Grok CLI and run grok login.'],
  ] as const)('names %s in the setup steps', (provider, title, install) => {
    const controller = fakeAgent(null, { consent: { provider }, infos: { [provider]: info(provider, { found: false, error: 'Not on the PATH' }) } });
    const host = mount(fakeApp(), controller);
    expect(host.textContent).toContain(title);
    expect(host.textContent).toContain(install);
    expect(host.textContent).not.toContain('Claude Code');
  });
});

describe('tool rows', () => {
  it('describes patches and deletions', () => {
    const patch = (...changes: object[]) => describeTool('Patch', { changes }).summary;
    expect(patch({ path: '/v/sub/A.md', kind: 'update', diff: '' })).toBe('Edit A.md');
    expect(patch({ path: '/v/A.md', kind: 'delete' })).toBe('Delete A.md');
    expect(patch({ path: '/v/A.md', kind: 'delete' }, { path: '/v/B.md', kind: 'add', content: '' })).toBe('Change 2 files, delete 1');
    expect(describeTool('Delete', { file_path: '/v/A.md' }).summary).toBe('Delete A.md');
    expect(describeTool('Glob', { path: '/v/daily' }).summary).toBe('List daily');
  });
});

describe('a closed tool row', () => {
  it('names a patch without building its diff', () => {
    vi.mocked(patchFile).mockClear();
    const item: TranscriptItem = { kind: 'tool', id: 't', name: 'Patch', input: { changes: [{ path: 'A.md', kind: 'update', diff: '@@ -1 +1 @@\n-a\n+b\n' }] }, status: 'done' };
    const host = mount(fakeApp(), fakeAgent(fakeSession([item]).session));
    expect(q(host, '.ag-tool-summary').textContent).toBe('Edit A.md');
    expect(patchFile).not.toHaveBeenCalled();
    q<HTMLButtonElement>(host, '.ag-tool-head').click();
    expect(patchFile).toHaveBeenCalledOnce();
    expect(host.querySelectorAll('.ag-line')).toHaveLength(3);
  });
});

describe('a provider changed while a turn runs', () => {
  it('keeps the transcript and its approval until the turn ends', () => {
    const { session, setStatus } = fakeSession([approvalItem(false)]);
    setStatus('running');
    const controller = fakeAgent(session, { consent: { provider: 'codex' }, infos: { codex: info('codex', { found: false, error: 'Not on the PATH' }) } });
    const host = mount(fakeApp(), controller);
    expect(button(host, 'Deny')).toBeDefined();
    expect(host.textContent).not.toContain('was not found');
    setStatus('idle');
    expect(host.textContent).toContain('Codex was not found');
  });
});

describe('sandbox setting', () => {
  const settings = (consent: Partial<AgentConsent>, sandbox: boolean) => {
    const controller = fakeAgent(null, { consent: { allowShell: true, ...consent }, infos: { claude: info('claude', { sandbox }) } });
    const { host } = mountSettings(fakeApp(), controller);
    const toggle = q<HTMLInputElement>(host, '[aria-label="Sandbox shell commands"]');
    return { host, toggle, controller };
  };

  it('shows the stored value and can turn it off without a sandbox', () => {
    const { host, toggle, controller } = settings({}, false);
    expect(toggle.getAttribute('aria-checked') ?? String(toggle.checked)).toBe('true');
    expect(toggle.disabled).toBe(false);
    expect(host.textContent).toContain('The agent will not start with shell commands allowed until you install them or turn this off.');
    toggle.click();
    expect(controller.hub.consent.update).toHaveBeenCalledWith({ sandboxShell: false });
  });

  it('warns about unconfined commands when it is off', () => {
    const { host } = settings({ sandboxShell: false }, true);
    expect(host.textContent).toContain('Shell commands can read excluded folders and write outside the vault.');
    expect(host.textContent).not.toContain('This computer has no sandbox');
  });
});

describe('excluded list', () => {
  it('marks an entry that no longer exists', async () => {
    const app = fakeApp();
    Object.assign(app.vault, { fs: { stat: async (p: string) => (p === 'Gone' ? null : { type: 'folder' }) } });
    const { host } = mountSettings(app, fakeAgent(null, { consent: { exclude: ['Private', 'Gone'] } }));
    await tick();
    expect([...host.querySelectorAll('.ag-excluded li')].map((li) => li.textContent)).toEqual(['Private', 'Gone missing']);
  });
});

describe('removing an exclusion', () => {
  it('moves the focus to the next entry and then to Add', () => {
    const [exclude, setExclude] = createSignal(['A', 'B']);
    const app = fakeApp();
    Object.assign(app.vault, { fs: { stat: async () => ({}) } });
    const controller = fakeAgent(null);
    const consent = () => ({ ...DEFAULT_CONSENT, exclude: exclude() });
    Object.assign(controller.hub.consent, { consent, update: (fn: (c: AgentConsent) => Partial<AgentConsent>) => setExclude(fn(consent()).exclude!) });
    const { host } = mountSettings(app, controller);
    q<HTMLButtonElement>(host, '[aria-label="Remove A"]').click();
    expect(document.activeElement).toBe(q(host, '[aria-label="Remove B"]'));
    q<HTMLButtonElement>(host, '[aria-label="Remove B"]').click();
    expect(document.activeElement).toBe(button(host, 'Add'));
  });
});

describe('approval detail', () => {
  it('shows all of a long detail and the label for remembering', () => {
    const detail = `Loads from the web when the note is shown:\n${'https://example.invalid/x\n'.repeat(200)}end`;
    const item = approvalItem(true) as Extract<TranscriptItem, { kind: 'tool' }>;
    const host = mount(fakeApp(), fakeAgent(fakeSession([{ ...item, approval: { ...item.approval!, detail, rememberLabel: 'Always allow this site' } }]).session));
    expect(q(host, '.ag-approval .ag-pre').textContent).toBe(detail);
    expect(button(host, 'Show all')).toBeUndefined();
    expect(button(host, 'Always allow this site')).toBeDefined();
  });
});

describe('approval diff', () => {
  const files: ApprovalFile[] = [
    { verb: 'Edit', label: 'Projects/A.md', lines: [{ kind: 'del', text: 'old' }, { kind: 'add', text: 'new' }] },
    { verb: 'Delete', label: 'B.md', lines: [], more: 1200 },
  ];
  const show = () => {
    const item = approvalItem(false) as Extract<TranscriptItem, { kind: 'tool' }>;
    return mount(fakeApp(), fakeAgent(fakeSession([{ ...item, approval: { ...item.approval!, detail: 'plain', warning: 'Adds web addresses', files } }]).session));
  };

  it('draws files with verbs and signs in place of the text', () => {
    const host = show();
    expect(q(host, '.ag-approval').textContent).not.toContain('plain');
    expect(q(host, '.ag-warning').textContent).toBe('Adds web addresses');
    expect([...host.querySelectorAll('.ag-file-head')].map((e) => e.textContent)).toEqual(['Edit Projects/A.md', 'Delete B.md']);
    expect([...host.querySelectorAll('.ag-line')].map((e) => e.textContent)).toEqual(['-old', '+new', '1,200 more characters are not shown']);
  });

  it('offers the rest of a box that is cut', () => {
    const height = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(500);
    try {
      const host = show();
      expect(q(host, '.is-cut')).not.toBeNull();
      button(host, 'Show all').click();
      expect(q(host, '.is-cut')).toBeNull();
      expect(button(host, 'Show less')).toBeDefined();
    } finally {
      height.mockRestore();
    }
  });
});

describe('expanded tool rows', () => {
  it('shows known input as text, changes as a diff and anything else as JSON', () => {
    expect(inputText('Read', { file_path: '/v/sub/A.md', limit: 5 }, '/v')).toBe('sub/A.md\nlimit: 5');
    expect(inputText('Bash', { command: 'ls' }, '/v')).toBe('ls');
    expect(inputText('mcp__tessera__list_tags', {}, '/v')).toBe('');
    expect(inputText('Read', { file_path: '/etc/x' }, '/v')).toBe('/etc/x');
    expect(inputText('Skill', { a: 1 }, '/v')).toBe('{\n  "a": 1\n}');
    expect(inputFiles('Patch', { changes: [{ path: '/v/A.md', kind: 'delete' }] }, '/v')).toEqual([{ verb: 'Delete', label: 'A.md', lines: [] }]);
    expect(inputFiles('Read', { file_path: '/v/A.md' }, '/v')).toBeUndefined();
  });

  it('puts an error first', () => {
    const host = mount(fakeApp(), fakeAgent(fakeSession([{ kind: 'tool', id: 't', name: 'Read', input: { file_path: 'A.md' }, status: 'error', result: 'No such file' }]).session));
    q<HTMLButtonElement>(host, '.ag-tool-head').click();
    expect([...host.querySelectorAll('.ag-tool-box')].map((e) => e.textContent)).toEqual(['ResultNo such file', 'InputA.md']);
    expect(q(host, '.is-error').textContent).toContain('No such file');
  });
});

describe('changes made while several agents work', () => {
  it('says whose they may be, and are not reverted while another agent works', async () => {
    const { session } = fakeSession([{ ...changesItem, overlapped: true } as TranscriptItem]);
    const host = mount(fakeApp(), fakeAgent(session, { busy: true }));
    expect(q(host, '.ag-changes-note').textContent).toBe('Another agent was working during this turn, so some of these changes may be its.');
    expect(button(host, 'Revert all').disabled).toBe(true);
  });
});

describe('a changed file', () => {
  it('opens in the review', () => {
    const controller = fakeAgent(fakeSession([changesItem]).session);
    const host = mount(fakeApp(), controller);
    const row = q<HTMLButtonElement>(host, '.ag-change-open');
    expect(row.getAttribute('aria-label')).toBe('Review A.md, modified, 2 added, 1 removed');
    row.click();
    expect(controller.review).toHaveBeenCalledWith(expect.anything(), 'A.md');
  });
});

describe('many changed files', () => {
  it('shows the first hundred and then 500 more at a time', () => {
    const files = Array.from({ length: 750 }, (_, i) => ({ path: `${i}.md`, status: 'modified' as const, binary: false, added: 1, removed: 0 }));
    const host = mount(fakeApp(), fakeAgent(fakeSession([{ kind: 'changes', id: 'c', from: 'a', to: 'b', files }]).session));
    const rows = () => host.querySelectorAll('.ag-change').length;
    expect(rows()).toBe(100);
    expect(q(host, '.ag-changes-head').textContent).toContain('750 files changed');
    button(host, 'Show 500 more').click();
    expect(rows()).toBe(600);
    button(host, 'Show 150 more').click();
    expect(rows()).toBe(750);
    expect(host.textContent).not.toContain(' more');
  });
});

describe('preferences from the vault', () => {
  it('drops values that do not validate', () => {
    expect(parsePrefs({ models: { claude: '--dangerous x', other: 'm' }, effort: 'max', saveTranscripts: 'no', transcriptFolder: '../out' })).toEqual(DEFAULT_PREFS);
    expect(parsePrefs({ models: { claude: 'claude-fable-5-2' }, effort: 'low', saveTranscripts: false, transcriptFolder: 'Chats/' })).toEqual({ models: { claude: 'claude-fable-5-2' }, effort: 'low', saveTranscripts: false, transcriptFolder: 'Chats' });
  });

  it('accepts the model names the main process accepts, and tells about the rest', () => {
    const start = { vaultId: 'v', exclude: [], allowShell: false, allowWeb: false, readOnly: false, sandboxShell: true, systemPrompt: '' };
    for (const model of ['sonnet', 'claude-fable-5-2[1m]', '_x', '.x', 'x'.repeat(80), 'x'.repeat(81), 'a b', '-x', 'a/b', 3]) {
      const kept = parsePrefs({ models: { grok: model } }).models.grok;
      expect(() => validateStartOptions({ ...start, model: kept })).not.toThrow();
      let valid = true;
      try {
        validateStartOptions({ ...start, model });
      } catch {
        valid = false;
      }
      expect(kept, String(model)).toBe(valid ? model : undefined);
      expect(prefNotices({ models: { grok: model } }, 'claude')).toEqual([]);
      expect(prefNotices({ models: { grok: model } }, 'grok')).toEqual(valid ? [] : ["The model name in settings is not valid, so the provider's default is used."]);
    }
    expect(prefNotices({ effort: 'max' }, 'claude')).toEqual(["The effort in settings is not valid, so the provider's default is used."]);
    for (const none of [undefined, null, {}, DEFAULT_PREFS, { models: null, effort: 'high' }]) expect(prefNotices(none, 'claude')).toEqual([]);
  });
});

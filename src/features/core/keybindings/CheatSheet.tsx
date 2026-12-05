import { createMemo, createSignal, For, onCleanup, Show } from 'solid-js';
import type { App } from '@/core/app';
import { hotkeyToString } from '@/core/commands';
import { isBuiltinCommand } from '@/core/keybindings/builtin';
import { CATEGORIES, categoryOf, type Category } from '@/core/keybindings/defaults';
import { resolveRules, type ResolvedBinding } from '@/core/keybindings/engine';
import type { OS } from '@/core/keybindings/keys';
import { KeyCombo } from '@/ui/KeyCombo';
import { Button, IconButton } from '@/ui/primitives/controls';

/**
 * Every bound command with its primary key, grouped by category, for the current platform or the
 * other one (to print a card for another machine). Prints through the `.md-print` path.
 */
export function CheatSheet(props: { app: App; back: () => void }) {
  const app = props.app;
  const cmds = app.commands;
  const [os, setOs] = createSignal<OS>(cmds.os);
  const [rev, setRev] = createSignal(0);
  onCleanup(cmds.on('keymap', () => setRev((n) => n + 1)));
  let sheet!: HTMLDivElement;

  const groups = createMemo(() => {
    rev();
    const target = os();
    const bindings: readonly ResolvedBinding[] =
      target === cmds.os
        ? cmds.resolved()
        : resolveRules(
            [
              { source: 'default', rules: cmds.defaultRules() },
              { source: 'preset', rules: cmds.presetRules() },
              { source: 'extension', rules: cmds.list().filter((c) => !isBuiltinCommand(c.id)).flatMap((c) =>
                (c.hotkeys ?? []).map((h) => ({ key: hotkeyToString(h), command: c.id }))) },
              { source: 'user', rules: cmds.userRules() },
            ],
            target,
          ).bindings;
    const primary = new Map<string, ResolvedBinding>();
    for (const b of bindings) {
      if (!b.command || !cmds.get(b.command)) continue;
      const cur = primary.get(b.command);
      if (!cur || (cur.when && !b.when)) primary.set(b.command, b);
    }
    const by = new Map<Category, { name: string; key: string }[]>();
    for (const [id, b] of primary) {
      const c = categoryOf(id);
      by.set(c, [...(by.get(c) ?? []), { name: cmds.get(id)!.name, key: b.key }]);
    }
    return CATEGORIES.filter((c) => by.has(c)).map((c) => ({ category: c, items: by.get(c)!.sort((a, b) => a.name.localeCompare(b.name)) }));
  });

  const print = async () => {
    const host = document.createElement('div');
    host.className = 'md-print kb-print';
    host.appendChild(sheet.cloneNode(true));
    document.body.appendChild(host);
    document.body.classList.add('is-printing');
    const done = () => {
      host.remove();
      document.body.classList.remove('is-printing');
      window.removeEventListener('afterprint', done);
    };
    window.addEventListener('afterprint', done);
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    window.print();
    setTimeout(done, 1000);
  };

  return (
    <div class="kb-cheat-view">
      <header class="kb-head">
        <div class="kb-title-row">
          <div class="kb-title">
            <IconButton icon="arrow-left" label="Back to keyboard shortcuts" onClick={props.back} />
            <h1>Cheat sheet</h1>
          </div>
          <div class="kb-actions">
            <div class="kb-segmented" role="group" aria-label="Platform">
              <button type="button" classList={{ 'is-on': os() === 'mac' }} aria-pressed={os() === 'mac'} onClick={() => setOs('mac')}>
                macOS
              </button>
              <button type="button" classList={{ 'is-on': os() !== 'mac' }} aria-pressed={os() !== 'mac'} onClick={() => setOs(cmds.os === 'mac' ? 'windows' : cmds.os)}>
                Windows and Linux
              </button>
            </div>
            <Button variant="primary" icon="printer" onClick={() => void print()}>
              Print
            </Button>
          </div>
        </div>
      </header>
      <div class="kb-cheat-scroll">
        <div class="kb-cheat" ref={sheet}>
          <div class="kb-cheat-title">
            Tessera keyboard shortcuts <span>{os() === 'mac' ? 'macOS' : 'Windows and Linux'}</span>
          </div>
          <div class="kb-cheat-grid">
            <For each={groups()}>
              {(g) => (
                <section class="kb-cheat-group">
                  <h2>{g.category}</h2>
                  <For each={g.items}>
                    {(it) => (
                      <div class="kb-cheat-item">
                        <span class="kb-cheat-name">{it.name}</span>
                        <KeyCombo commands={cmds} sequence={it.key} os={os()} />
                      </div>
                    )}
                  </For>
                </section>
              )}
            </For>
          </div>
          <Show when={!groups().length}>
            <p class="kb-muted">No commands are bound.</p>
          </Show>
        </div>
      </div>
    </div>
  );
}

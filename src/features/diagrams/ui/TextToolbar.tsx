import { For, Show, createEffect, createSignal, onCleanup } from 'solid-js';
import { Icon } from '@/ui/Icon';
import { Button, Select } from '@/ui/primitives';
import type { TextCommand, TextState } from '../protocolAreas';
import type { DiagramSession } from '../session';
import { DgIcon } from './icons';
import './text.css';

const blocks = [
  { value: 'p', label: 'Normal' },
  { value: 'h1', label: 'Heading 1' },
  { value: 'h2', label: 'Heading 2' },
  { value: 'h3', label: 'Heading 3' },
  { value: 'pre', label: 'Code' },
  { value: 'blockquote', label: 'Quote' },
];

const buttons = [
  { cmd: 'bold', label: 'Bold', icon: 'bold', diagramIcon: true },
  { cmd: 'italic', label: 'Italic', icon: 'italic', diagramIcon: true },
  { cmd: 'underline', label: 'Underline', icon: 'underline', diagramIcon: true },
  { cmd: 'strikethrough', label: 'Strikethrough', icon: 'strikethrough' },
] as const;

const listButtons = [
  { cmd: 'unorderedList', label: 'Bulleted list', icon: 'list' },
  { cmd: 'orderedList', label: 'Numbered list', icon: 'list-ordered' },
  { cmd: 'indent', label: 'Indent', icon: 'indent' },
  { cmd: 'outdent', label: 'Outdent', icon: 'outdent' },
] as const;

type ToolbarButton = typeof buttons[number] | typeof listButtons[number];

const moreCommands = [
  { cmd: 'subscript', label: 'Subscript' },
  { cmd: 'superscript', label: 'Superscript' },
  { cmd: 'justify', label: 'Justify' },
  { cmd: 'horizontalRule', label: 'Insert horizontal rule' },
  { cmd: 'removeFormat', label: 'Remove formatting' },
] as const;

const tableCommands = [
  { cmd: 'tableInsertRowBefore', label: 'Insert row above' },
  { cmd: 'tableInsertRowAfter', label: 'Insert row below' },
  { cmd: 'tableDeleteRow', label: 'Delete row' },
  { cmd: 'tableInsertColumnBefore', label: 'Insert column left' },
  { cmd: 'tableInsertColumnAfter', label: 'Insert column right' },
  { cmd: 'tableDeleteColumn', label: 'Delete column' },
] as const;

export function TextToolbar(props: { session: DiagramSession }) {
  const { engine, app } = props.session;
  const [state, setState] = createSignal<TextState>();
  const [more, setMore] = createSignal(false);
  const [prompting, setPrompting] = createSignal(false);
  const formatted = () => state()?.html === true && state()?.source === false && !prompting();
  const block = () => {
    const value = state()?.block;
    return typeof value === 'string' && /^(p|h[1-6]|pre|blockquote)$/.test(value) ? value : 'p';
  };
  const blockOptions = () => /^h[4-6]$/.test(block())
    ? [...blocks, { value: block(), label: `Heading ${block().slice(1)}` }]
    : blocks;
  let toolbar!: HTMLDivElement;
  let moreButton!: HTMLButtonElement;
  let closed = false;
  let revision = 0;
  let reading = false;
  let commandsPending = 0;

  function refresh(): void {
    if (reading || commandsPending || !props.session.editing()) return;
    const request = revision;
    reading = true;
    void engine.call('textState').then((next) => {
      if (!closed && request === revision) setState(next);
    }).catch(() => {}).finally(() => { reading = false; });
  }

  createEffect(() => {
    const editing = props.session.editing();
    props.session.selection();
    if (editing) refresh();
    else {
      revision++;
      setState(undefined);
      setMore(false);
    }
  });

  // The graph's selection event tracks cells, so caret moves need a separate state read.
  const poll = window.setInterval(refresh, 250);
  function outside(event: PointerEvent): void {
    if (!toolbar.contains(event.target as Node)) setMore(false);
  }
  document.addEventListener('pointerdown', outside);
  onCleanup(() => {
    closed = true;
    window.clearInterval(poll);
    document.removeEventListener('pointerdown', outside);
  });

  async function run(cmd: TextCommand, value?: string): Promise<void> {
    if (closed || !props.session.editing()) return;
    const request = ++revision;
    commandsPending++;
    try {
      engine.element.focus();
      const next = value === undefined ? await engine.call('textCommand', cmd) : await engine.call('textCommand', cmd, value);
      if (!closed && request === revision) setState(next);
    } catch (error) {
      if (!closed) app.ui.notice(error instanceof Error ? error.message : 'Text formatting failed.', { kind: 'error' });
    } finally {
      commandsPending--;
      refresh();
    }
  }

  async function prompt(cmd: 'link' | 'table' | 'lineHeight', options: Parameters<typeof app.ui.prompt>[0]): Promise<void> {
    setMore(false);
    setPrompting(true);
    try {
      const value = await app.ui.prompt(options);
      if (closed || !props.session.editing()) return;
      if (value === null) engine.element.focus();
      else await run(cmd, value);
    } finally {
      setPrompting(false);
    }
  }

  function pressed(cmd: TextCommand): boolean {
    return state()?.[cmd as keyof TextState] === true;
  }

  function ToolButton(button: ToolbarButton) {
    return (
      <button
        type="button"
        class="dg-icon-btn"
        classList={{ 'is-active': pressed(button.cmd) }}
        aria-label={button.label}
        aria-pressed={pressed(button.cmd)}
        data-tip={button.label}
        disabled={!formatted()}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => void run(button.cmd)}
      >
        {'diagramIcon' in button ? <DgIcon name={button.icon} /> : <Icon name={button.icon} />}
      </button>
    );
  }

  function MenuButton(item: { cmd: TextCommand; label: string; enabled?: boolean; active?: boolean }) {
    return (
      <Button
        variant="ghost"
        aria-label={item.label}
        aria-pressed={item.active ?? pressed(item.cmd)}
        disabled={!(item.enabled ?? formatted())}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => {
          setMore(false);
          void run(item.cmd);
        }}
      >
        {item.label}
      </Button>
    );
  }

  return (
    <div
      ref={toolbar}
      class="dg-text-toolbar dg-float"
      role="toolbar"
      aria-label="Label formatting"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && more()) {
          e.stopPropagation();
          setMore(false);
          moreButton.focus();
        }
      }}
    >
      <For each={buttons}>{(button) => <ToolButton {...button} />}</For>
      <fieldset class="dg-text-block" disabled={!formatted()}>
        <Select value={block()} options={blockOptions()} aria-label="Text style" onChange={(value) => void run('block', value)} />
      </fieldset>
      <For each={listButtons}>{(button) => <ToolButton {...button} />}</For>
      <button
        type="button"
        class="dg-icon-btn"
        aria-label="Insert link"
        aria-pressed={false}
        data-tip="Insert link"
        disabled={!formatted()}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => void prompt('link', { title: 'Insert link', placeholder: 'URL or [[Note]]', confirmLabel: 'Insert' })}
      >
        <DgIcon name="link" />
      </button>
      <button
        type="button"
        class="dg-icon-btn"
        aria-label="Insert table"
        aria-pressed={false}
        data-tip="Insert table"
        disabled={!formatted()}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => void prompt('table', { title: 'Table rows and columns', value: '2,2', confirmLabel: 'Insert' })}
      >
        <DgIcon name="grid" />
      </button>
      <button
        ref={moreButton}
        type="button"
        class="dg-icon-btn"
        classList={{ 'is-active': more() }}
        aria-label="More text formatting"
        aria-pressed={more()}
        aria-expanded={more()}
        data-tip="More text formatting"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => setMore(!more())}
      >
        <DgIcon name="more" />
      </button>
      <Show when={more()}>
        <div class="dg-text-more dg-float" role="group" aria-label="More text formatting">
          <Show when={state()?.html === true && state()?.source === false}>
            <For each={moreCommands}>{(item) => <MenuButton {...item} />}</For>
            <Button
              variant="ghost"
              aria-label="Line height"
              aria-pressed={false}
              disabled={!formatted()}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => void prompt('lineHeight', { title: 'Line height percent', value: '120', confirmLabel: 'Apply' })}
            >
              Line height
            </Button>
            <Show when={state()?.inTable === true}>
              <For each={tableCommands}>{(item) => <MenuButton {...item} />}</For>
            </Show>
          </Show>
          <MenuButton
            cmd="toggleSource"
            label="Show HTML source"
            active={state()?.source === true}
            enabled={state()?.editing === true && !prompting()}
          />
        </div>
      </Show>
    </div>
  );
}

import { createMemo, createSignal, Match, Show, Switch } from 'solid-js';
import type { App } from '@/core/app';
import { basename } from '@/core/path';
import { Icon } from '@/ui/Icon';
import { ApprovalCard } from './ApprovalCard';
import { patchTitle, patchVerb } from './approvalFiles';
import { Clip } from './Clip';
import { FileDiffs } from './FileDiffs';
import { patchChanges } from './policy';
import { inputFiles, inputText } from './toolInput';
import { MCP_SERVER, type ApprovalAnswer, type TranscriptItem } from './types';

type ToolItem = Extract<TranscriptItem, { kind: 'tool' }>;

const str = (v: unknown) => (typeof v === 'string' ? v : '');

export function describeTool(name: string, input: Record<string, unknown>): { icon: string; summary: string } {
  const short = name.replace(`mcp__${MCP_SERVER}__`, '');
  const path = str(input.file_path) || str(input.path) || str(input.notebook_path);
  const query = str(input.query) || str(input.pattern);
  const label = short.replace(/_/g, ' ');
  if (short === 'Bash') {
    const command = str(input.command).replace(/\s+/g, ' ');
    return { icon: 'terminal', summary: `Run: ${command.length > 80 ? command.slice(0, 80) + '…' : command}` };
  }
  if ((short === 'Read' || short === 'read_note') && path) return { icon: 'file-text', summary: `Read ${basename(path)}` };
  if ((short === 'Edit' || short === 'MultiEdit' || short === 'NotebookEdit') && path) return { icon: 'pencil', summary: `Edit ${basename(path)}` };
  if (short === 'Write' && path) return { icon: 'pencil', summary: `Write ${basename(path)}` };
  if (short === 'Delete' && path) return { icon: 'trash-2', summary: `Delete ${basename(path)}` };
  if (short === 'Patch') {
    const changes = patchChanges(input) ?? [];
    const verbs = changes.map((c) => patchVerb(c));
    return { icon: 'pencil', summary: changes.length === 1 ? `${verbs[0]} ${basename(changes[0].path)}` : changes.length ? patchTitle(verbs) : 'Change some files' };
  }
  if (short === 'get_backlinks' && path) return { icon: 'link', summary: `Backlinks: ${path}` };
  if (short === 'Glob' && path && !query) return { icon: 'folder', summary: `List ${basename(path)}` };
  if (query) return { icon: 'search', summary: `Search: ${query}` };
  return { icon: 'wrench', summary: label };
}

const STATUS_LABEL: Record<ToolItem['status'], string> = { running: 'Running', 'awaiting-approval': 'Waiting for your answer', done: 'Done', error: 'Failed', denied: 'Denied' };

export function ToolRow(props: { app: App; item: ToolItem; onAnswer: (answer: ApprovalAnswer) => void; onFocusLost: () => void }) {
  const [open, setOpen] = createSignal(false);
  const info = createMemo(() => describeTool(props.item.name, props.item.input));
  const root = () => props.app.fs?.absolutePath?.('') ?? '';
  const failed = () => props.item.status === 'error' || props.item.status === 'denied';
  const result = () => (
    <Show when={props.item.result}>
      <div class="ag-tool-box" classList={{ 'is-error': failed() }}>
        <div class="ag-tool-label">Result</div>
        <Clip><pre class="ag-pre">{props.item.result}</pre></Clip>
      </div>
    </Show>
  );
  const input = () => (
    <Show when={inputFiles(props.item.name, props.item.input, root())} fallback={
      <Show when={inputText(props.item.name, props.item.input, root())}>
        {(text) => <div class="ag-tool-box"><div class="ag-tool-label">Input</div><Clip><pre class="ag-pre">{text()}</pre></Clip></div>}
      </Show>
    }>
      {(files) => <div class="ag-tool-box"><div class="ag-tool-label">Input</div><Clip><FileDiffs files={files()} /></Clip></div>}
    </Show>
  );
  return (
    <div class="ag-tool" data-status={props.item.status}>
      <button type="button" class="ag-tool-head" aria-expanded={open()} onClick={() => setOpen(!open())}>
        <Icon name="chevron-right" size={14} class={`ps-chevron${open() ? ' is-open' : ''}`} />
        <Icon name={info().icon} size={14} />
        <span class="ag-tool-summary">{info().summary}</span>
        <span class="ag-tool-status" role="img" aria-label={STATUS_LABEL[props.item.status]}>
          <Switch>
            <Match when={props.item.status === 'running'}><span class="ag-spinner" /></Match>
            <Match when={props.item.status === 'done'}><Icon name="check" size={14} /></Match>
            <Match when={props.item.status === 'error'}><Icon name="x" size={14} /></Match>
            <Match when={props.item.status === 'denied'}>Denied</Match>
            <Match when={props.item.status === 'awaiting-approval'}>Waiting</Match>
          </Switch>
        </span>
      </button>
      <Show when={open()}>
        <Show when={failed()} fallback={<>{input()}{result()}</>}>
          {result()}
          {input()}
        </Show>
      </Show>
      <Show when={props.item.status === 'awaiting-approval' && props.item.approval}>
        {(approval) => <ApprovalCard approval={approval()} onAnswer={props.onAnswer} onFocusLost={props.onFocusLost} />}
      </Show>
    </div>
  );
}

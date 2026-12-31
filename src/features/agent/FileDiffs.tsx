import { For, Show } from 'solid-js';
import type { ApprovalFile, ApprovalLine } from './types';

const SIGN: Record<ApprovalLine['kind'], string> = { add: '+', del: '-', context: '', note: '' };

/** The files of one write. Names wrap and are never cut, because the user decides by them. */
export function FileDiffs(props: { files: ApprovalFile[] }) {
  return (
    <div class="ag-diff">
      <For each={props.files}>
        {(file) => (
          <div class="ag-file" data-verb={file.verb}>
            <Show when={file.label}>
              <div class="ag-file-head"><Show when={file.verb}><span class="ag-file-verb">{file.verb}</span>{' '}</Show>{file.label}</div>
            </Show>
            <For each={file.lines}>
              {(line) => (
                <div class="ag-line" data-kind={line.kind}>
                  <span class="ag-line-sign">{SIGN[line.kind]}</span>
                  <span class="ag-line-text">{line.text}</span>
                </div>
              )}
            </For>
            <Show when={file.more}>
              <div class="ag-line" data-kind="note">
                <span class="ag-line-sign" />
                <span class="ag-line-text">{`${file.more!.toLocaleString('en-US')} more characters are not shown`}</span>
              </div>
            </Show>
          </div>
        )}
      </For>
    </div>
  );
}

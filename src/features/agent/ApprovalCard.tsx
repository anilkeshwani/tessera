import { createUniqueId, Show } from 'solid-js';
import { Icon } from '@/ui/Icon';
import { Button } from '@/ui/primitives/controls';
import { Clip } from './Clip';
import { FileDiffs } from './FileDiffs';
import type { ApprovalAnswer, PendingApproval } from './types';

export function ApprovalCard(props: { approval: PendingApproval; onAnswer: (answer: ApprovalAnswer) => void; /** Called when the card gives up the keyboard focus. */ onFocusLost: () => void }) {
  let card!: HTMLDivElement;
  const scope = createUniqueId();
  const answer = (a: ApprovalAnswer) => {
    const hadFocus = card.contains(document.activeElement);
    props.onAnswer(a);
    if (hadFocus) props.onFocusLost();
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || e.isComposing) return;
    e.preventDefault();
    e.stopPropagation();
    props.onFocusLost();
  };
  return (
    <div ref={card} class="ag-approval" role="group" aria-label={props.approval.title} onKeyDown={onKeyDown}>
      <div class="ag-approval-title">{props.approval.title}</div>
      <Show when={props.approval.warning}>
        <div class="ag-warning"><Icon name="triangle-alert" size={14} /><span>{props.approval.warning}</span></div>
      </Show>
      <Show when={props.approval.files} fallback={<Show when={props.approval.detail}><Clip><pre class="ag-pre">{props.approval.detail}</pre></Clip></Show>}>
        {(files) => <Clip><FileDiffs files={files()} /></Clip>}
      </Show>
      <div class="ag-approval-buttons">
        <Button variant="primary" onClick={() => answer('allow')}>Allow</Button>
        <Show when={props.approval.canRemember}>
          <Button aria-describedby={scope} onClick={() => answer('allow-session')}>{props.approval.rememberLabel ?? 'Always allow this tool'}</Button>
        </Show>
        <Button onClick={() => answer('deny')}>Deny</Button>
      </div>
      <Show when={props.approval.canRemember}>
        <div id={scope} class="ag-approval-scope">Until this conversation ends</div>
      </Show>
    </div>
  );
}

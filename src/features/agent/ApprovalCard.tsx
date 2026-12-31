import { Show } from 'solid-js';
import { Button } from '@/ui/primitives/controls';
import type { ApprovalAnswer, PendingApproval } from './types';

export function ApprovalCard(props: { approval: PendingApproval; onAnswer: (answer: ApprovalAnswer) => void; /** Called when answering takes away the focused button. */ onFocusLost: () => void }) {
  let card!: HTMLDivElement;
  const answer = (a: ApprovalAnswer) => {
    const hadFocus = card.contains(document.activeElement);
    props.onAnswer(a);
    if (hadFocus) props.onFocusLost();
  };
  return (
    <div ref={card} class="ag-approval" role="group" aria-label={props.approval.title}>
      <div class="ag-approval-title">{props.approval.title}</div>
      <Show when={props.approval.detail}>
        <pre class="ag-pre">{props.approval.detail}</pre>
      </Show>
      <div class="ag-approval-buttons">
        <Button variant="primary" onClick={() => answer('allow')}>Allow</Button>
        <Show when={props.approval.canRemember}>
          <Button onClick={() => answer('allow-session')}>{(props.approval as PendingApproval & { rememberLabel?: string }).rememberLabel ?? 'Allow for this conversation'}</Button>
        </Show>
        <Button onClick={() => answer('deny')}>Deny</Button>
      </div>
    </div>
  );
}

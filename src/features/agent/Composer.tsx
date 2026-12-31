import { createEffect, onCleanup, onMount, Show } from 'solid-js';
import type { App } from '@/core/app';
import { Button } from '@/ui/primitives/controls';
import type { AgentController } from './controller';

export function Composer(props: { app: App; agent: AgentController }) {
  let input!: HTMLTextAreaElement;
  const status = () => props.agent.session()?.status() ?? 'idle';
  /** Nothing can be sent. A running turn keeps the field, because Escape in it stops the turn. */
  const blocked = () => status() === 'idle' && props.agent.hub.probes.info(props.agent.provider())?.found === false;
  const canSend = () => status() === 'idle' && !blocked() && !!props.agent.draft().trim();
  const stop = () => props.agent.session()?.stop();

  const submit = async () => {
    if (!canSend()) return;
    const text = props.agent.draft();
    props.agent.setDraft('');
    const before = props.agent.session()?.items.length ?? 0;
    try {
      await props.agent.send(text.trim());
    } catch (err) {
      const typed = props.agent.draft();
      props.agent.setDraft(typed ? `${text}\n${typed}` : text);
      // The transcript mostly says it already, right above.
      const said = props.agent.session()?.items.slice(before).some((i) => i.kind === 'notice' && i.level === 'error');
      if (!said) props.app.ui.notice((err as Error).message, { kind: 'error' });
    }
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void submit();
    } else if (e.key === 'Escape' && (status() === 'running' || status() === 'starting')) {
      e.preventDefault();
      e.stopPropagation();
      stop();
    }
  };

  onMount(() => onCleanup(props.agent.registerComposer(input)));
  createEffect(() => {
    void props.agent.draft();
    queueMicrotask(() => {
      input.style.height = 'auto';
      if (input.scrollHeight) input.style.height = `${input.scrollHeight}px`;
    });
  });

  return (
    <div class="ag-composer">
      <textarea
        ref={input}
        class="ag-input"
        rows={1}
        placeholder="Ask about your notes"
        aria-label="Ask about your notes"
        disabled={blocked()}
        value={props.agent.draft()}
        onInput={(e) => props.agent.setDraft(e.currentTarget.value)}
        onKeyDown={onKeyDown}
      />
      <Show
        when={status() !== 'idle'}
        fallback={<Button variant="primary" class="ag-send" disabled={!canSend()} onClick={() => void submit()}>Send</Button>}
      >
        <Button class="ag-send" disabled={status() === 'stopping'} onClick={stop}>{status() === 'stopping' ? 'Stopping' : 'Stop'}</Button>
      </Show>
    </div>
  );
}

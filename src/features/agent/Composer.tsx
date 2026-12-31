import { createEffect, onCleanup, onMount, Show } from 'solid-js';
import type { App } from '@/core/app';
import { Button } from '@/ui/primitives/controls';
import type { AgentController } from './controller';

export function Composer(props: { app: App; controller: AgentController }) {
  let input!: HTMLTextAreaElement;
  const status = () => props.controller.session()?.status() ?? 'idle';
  const found = () => props.controller.cli()?.found !== false;
  /** Nothing can be sent. A running turn keeps the field, because Escape in it stops the turn. */
  const blocked = () => status() === 'idle' && (!found() || props.controller.refusal() !== null);
  const canSend = () => status() === 'idle' && !blocked() && !!props.controller.draft().trim();
  const stop = () => props.controller.session()?.stop();

  const submit = async () => {
    if (!canSend()) return;
    const text = props.controller.draft();
    props.controller.setDraft('');
    const before = props.controller.session()?.items.length ?? 0;
    try {
      await props.controller.send(text.trim());
    } catch (err) {
      const typed = props.controller.draft();
      props.controller.setDraft(typed ? `${text}\n${typed}` : text);
      // The transcript mostly says it already, right above.
      const said = props.controller.session()?.items.slice(before).some((i) => i.kind === 'notice' && i.level === 'error');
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

  onMount(() => onCleanup(props.controller.registerComposer(input)));
  createEffect(() => {
    void props.controller.draft();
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
        value={props.controller.draft()}
        onInput={(e) => props.controller.setDraft(e.currentTarget.value)}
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

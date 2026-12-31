import { createEffect, createSignal, For, on, onCleanup, onMount, Show, untrack } from 'solid-js';
import type { App } from '@/core/app';
import { installHoverPreview } from '@/editor/render/hover';
import type { RenderHandle } from '@/editor/render/types';
import { Button } from '@/ui/primitives/controls';
import { followLink, renderAgentMarkdown } from './agentMarkdown';
import { ChangesCard } from './ChangesCard';
import type { AgentController } from './controller';
import { ToolRow } from './ToolRow';
import type { AgentSession, TranscriptItem } from './types';

const RENDER_EVERY_MS = 120;
const BOTTOM_SLACK_PX = 24;

function AssistantText(props: { app: App; session: AgentSession; item: Extract<TranscriptItem, { kind: 'assistant' }> }) {
  let host!: HTMLDivElement;
  let handle: RenderHandle | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last = 0;
  const draw = () => untrack(() => {
    clearTimeout(timer);
    timer = undefined;
    last = Date.now();
    handle?.dispose();
    handle = null;
    try {
      handle = renderAgentMarkdown(props.app, props.item.text, host, (p) => props.session.wasRead(p));
    } catch (err) {
      console.error('could not render the answer', err);
      host.textContent = props.item.text;
    }
  });
  createEffect(() => {
    void props.item.text;
    if (!props.item.streaming) return draw();
    if (timer !== undefined) return;
    const wait = last + RENDER_EVERY_MS - Date.now();
    if (wait <= 0) draw();
    else timer = setTimeout(draw, wait);
  });
  onCleanup(() => {
    clearTimeout(timer);
    handle?.dispose();
  });
  return <div ref={host} class="ag-assistant" />;
}

export function Transcript(props: { app: App; controller: AgentController; session: AgentSession }) {
  let scroller!: HTMLDivElement;
  let content!: HTMLDivElement;
  const [stuck, setStuck] = createSignal(true);
  const toBottom = () => {
    scroller.scrollTop = scroller.scrollHeight;
  };
  const jump = () => {
    setStuck(true);
    toBottom();
  };

  onMount(() => {
    // Rendering finishes after the item arrives, so follow the DOM and not the item list.
    const observer = new MutationObserver(() => stuck() && toBottom());
    observer.observe(content, { childList: true, subtree: true, characterData: true });
    const offHover = installHoverPreview(props.app, content, () => '');
    toBottom();
    onCleanup(() => {
      observer.disconnect();
      offHover();
    });
  });
  createEffect(on(() => props.session.items.length, (n) => {
    if (n && props.session.items[n - 1].kind === 'user') jump();
  }));

  const row = (item: TranscriptItem) => {
    switch (item.kind) {
      case 'user':
        return <div class="ag-user">{item.text}</div>;
      case 'assistant':
        return <AssistantText app={props.app} session={props.session} item={item} />;
      case 'tool':
        return <ToolRow item={item} onAnswer={(a) => props.session.answerApproval(item.id, a)} onFocusLost={() => props.controller.focusComposer()} />;
      case 'changes':
        return <ChangesCard app={props.app} controller={props.controller} session={props.session} item={item} />;
      case 'notice':
        return <div class="ag-notice" classList={{ 'is-error': item.level === 'error' }} role={item.level === 'error' ? 'alert' : undefined}>{item.text}</div>;
    }
  };

  return (
    <div class="ag-transcript-wrap">
      <div ref={scroller} class="ag-transcript" onScroll={() => setStuck(scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= BOTTOM_SLACK_PX)}>
        <div ref={content} class="ag-items" onClick={(e) => followLink(props.app, e)} onAuxClick={(e) => followLink(props.app, e)}>
          <For each={props.session.items}>{row}</For>
        </div>
      </div>
      <Show when={!stuck()}>
        <Button class="ag-jump" icon="arrow-down" onClick={jump}>Jump to latest</Button>
      </Show>
    </div>
  );
}

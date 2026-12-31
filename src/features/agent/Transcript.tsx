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
  const atBottom = () => scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= BOTTOM_SLACK_PX;
  /** Text the user unfolds is read from its start, so the view stays where it is. */
  const holdOnToggle = (e: MouseEvent) => {
    if (!(e.target as Element).closest('[aria-expanded]')) return;
    setStuck(false);
    queueMicrotask(() => setStuck(atBottom()));
  };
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
    // A narrower pane wraps the text to more lines without any change to the DOM.
    const resized = new ResizeObserver(() => stuck() && toBottom());
    resized.observe(content);
    const offHover = installHoverPreview(props.app, content, () => '');
    const { scrollAnchors } = props.controller;
    const session = props.session;
    const anchor = scrollAnchors.get(session);
    if (anchor) {
      setStuck(false);
      // The answers are drawn by effects that run after this one.
      queueMicrotask(() => {
        const item = content.children[anchor.index];
        if (item) scroller.scrollTop += item.getBoundingClientRect().top - scroller.getBoundingClientRect().top + anchor.offset;
      });
    } else toBottom();
    onCleanup(() => {
      const top = scroller.getBoundingClientRect().top;
      const index = stuck() ? -1 : [...content.children].findIndex((el) => el.getBoundingClientRect().bottom > top);
      if (index < 0) scrollAnchors.delete(session);
      else scrollAnchors.set(session, { index, offset: top - content.children[index].getBoundingClientRect().top });
      observer.disconnect();
      resized.disconnect();
      offHover();
    });
  });
  createEffect(on(() => props.session.items.length, (n) => {
    if (n && props.session.items[n - 1].kind === 'user') jump();
  }, { defer: true }));

  const row = (item: TranscriptItem) => {
    switch (item.kind) {
      case 'user':
        return <div class="ag-user">{item.text}</div>;
      case 'assistant':
        return <AssistantText app={props.app} session={props.session} item={item} />;
      case 'tool':
        return <ToolRow app={props.app} item={item} onAnswer={(a) => props.session.answerApproval(item.id, a)} onFocusLost={() => props.controller.focusComposer()} />;
      case 'changes':
        return <ChangesCard app={props.app} controller={props.controller} session={props.session} item={item} />;
      case 'notice':
        return (
          <div class="ag-notice" classList={{ 'is-error': item.level === 'error' }} role={item.level === 'error' ? 'alert' : undefined}>
            {item.text}
            <Show when={item.settings}>
              <Button onClick={() => props.app.ui.openSettings('agent')}>Open settings</Button>
            </Show>
          </div>
        );
    }
  };

  return (
    <div class="ag-transcript-wrap">
      <div ref={scroller} class="ag-transcript" classList={{ 'is-following': stuck() }} onScroll={() => setStuck(atBottom())}>
        <div ref={content} class="ag-items" onClick={(e) => { holdOnToggle(e); followLink(props.app, e); }} onAuxClick={(e) => followLink(props.app, e)}>
          <For each={props.session.items}>{row}</For>
        </div>
      </div>
      <Show when={!stuck()}>
        <Button class="ag-jump" icon="arrow-down" onClick={jump}>Jump to latest</Button>
      </Show>
    </div>
  );
}
